"""Convite para entrar num grupo e cadastro pelo app (decisão 013).

O token nunca vai no endereço (o servidor registra os endereços): fica no corpo. Só o hash
SHA-256 dele é gravado. Os erros de validação são feitos aqui dentro, com `HTTPException`, porque
o 422 padrão do FastAPI devolve o `input` recebido, e ali estariam a senha e o token.
"""

import hashlib
import secrets
import time
import unicodedata
from datetime import datetime
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict

from nico.auth import (
    SESSION_COOKIE,
    SESSION_SECONDS,
    CurrentUser,
    current_user,
    hash_password,
    sign_session,
    verify_session,
)
from nico.client_ip import client_ip
from nico.create_user import MIN_PASSWORD
from nico.db import Conn
from nico.routes.session import _cookie_args
from nico.text import is_safe_text

# Protegido (exige login): criar convite. Aberto: consultar e aceitar (quem aceita pode não
# ter conta ainda).
router = APIRouter(prefix="/api/groups")
open_router = APIRouter(prefix="/api/invites")

User = Annotated[CurrentUser, Depends(current_user)]

VALID_DAYS = 7
MAX_TOKEN = 100
MAX_PASSWORD = 128
MAX_FAILURES = 10
MAX_SIGNUPS = 5
WINDOW_SECONDS = 15 * 60
MAX_TRACKED_IPS = 10_000

# Limites em memória, por instância (como o do login). `request.client.host` é o IP direto da
# conexão; não confiamos em X-Forwarded-For. Na hospedagem com proxy isso precisa ser ajustado,
# senão todos aparecem com o IP do proxy (issue #42).
_failures: dict[str, list[float]] = {}
_signups: dict[str, list[float]] = {}


def _now() -> float:
    return time.monotonic()


def reset_limiter() -> None:
    _failures.clear()
    _signups.clear()


def _recent(book: dict[str, list[float]], ip: str) -> list[float]:
    limit = _now() - WINDOW_SECONDS
    recent = [t for t in book.get(ip, []) if t > limit]
    if recent:
        book[ip] = recent
    else:
        book.pop(ip, None)
    return recent


def _record(book: dict[str, list[float]], ip: str) -> None:
    if ip not in book and len(book) >= MAX_TRACKED_IPS:
        for key in list(book):  # primeiro tira os vencidos; se ainda cheio, os mais antigos
            _recent(book, key)
        while len(book) >= MAX_TRACKED_IPS:
            book.pop(next(iter(book)))
    book.setdefault(ip, []).append(_now())


def _ip(request: Request) -> str:
    """Chave dos limites: ver `nico.client_ip` (vale no lugar do comentário acima)."""
    return client_ip(request)


def _check_failures(ip: str) -> None:
    if len(_recent(_failures, ip)) >= MAX_FAILURES:
        raise HTTPException(
            status_code=429, detail="Muitas tentativas. Tente de novo em alguns minutos."
        )


def _fail(ip: str, status: int, detail: str) -> HTTPException:
    _record(_failures, ip)
    return HTTPException(status_code=status, detail=detail)


def _encodable(text: str) -> bool:
    """Falso para NUL ou surrogate solto ("\\ud800" no JSON), que quebrariam o banco com 500."""
    return is_safe_text(text)


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


# Condições de convite vivo, compartilhadas por consulta, aceite e listagem (`i` = group_invite).
# O dono que convidou ainda é dono do grupo.
_OWNER_STILL = (
    "exists (select 1 from group_member gm where gm.group_id = i.group_id"
    " and gm.person_id = i.created_by_person_id and gm.role = 'dono')"
)
# Convite ligado a uma pessoa: ela ainda não tem login, está neste grupo e em nenhum outro.
_PERSON_STILL = (
    "(i.person_id is null or (not exists (select 1 from app_user u where u.person_id = i.person_id)"
    " and exists (select 1 from group_member pm where pm.group_id = i.group_id"
    " and pm.person_id = i.person_id)"
    " and not exists (select 1 from group_member po where po.group_id <> i.group_id"
    " and po.person_id = i.person_id)))"
)
_ALIVE = f"(i.expires_at > now() and {_OWNER_STILL} and {_PERSON_STILL})"


class InviteBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_id: UUID | None = None


class InviteCreated(BaseModel):
    token: str
    expires_at: datetime


class OpenInvite(BaseModel):
    id: UUID
    created_by: str
    expires_at: datetime
    person_name: str | None


def _require_owner(conn: psycopg.Connection, group_id: UUID, person_id: str) -> None:
    """Não membro: 404 (igual ao resto da API). Membro comum: 403. Dono: segue."""
    row = conn.execute(
        "select role from group_member where group_id = %s and person_id = %s",
        (group_id, person_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Grupo não encontrado")
    if row[0] != "dono":
        raise HTTPException(status_code=403, detail="Só o dono do grupo pode gerenciar convites")


def _check_invitable(conn: psycopg.Connection, group_id: UUID, person_id: UUID) -> None:
    """Pessoa fora do grupo: 404. Já tem login ou está em outro grupo também: 409."""
    row = conn.execute(
        "select exists (select 1 from group_member where group_id = %s and person_id = %s),"
        " exists (select 1 from app_user where person_id = %s),"
        " (select count(*) from group_member where person_id = %s)",
        (group_id, person_id, person_id, person_id),
    ).fetchone()
    in_group, has_login, groups = row
    if not in_group:
        raise HTTPException(status_code=404, detail="Pessoa não encontrada neste grupo")
    if has_login:
        raise HTTPException(status_code=409, detail="Esta pessoa já tem login")
    if groups > 1:
        raise HTTPException(
            status_code=409,
            detail="Esta pessoa participa de mais de um grupo e não pode ser convidada assim",
        )


@router.post("/{group_id}/invites", status_code=201)
def create_invite(
    group_id: UUID, conn: Conn, user: User, body: InviteBody | None = None
) -> InviteCreated:
    """Só o dono convida; o token aparece só nesta resposta (no banco fica o hash).

    Com `person_id`, o convite é para um membro sem login: quem aceitar ganha o login dele.
    """
    _require_owner(conn, group_id, user.person_id)
    person_id = body.person_id if body else None
    if person_id is not None:
        _check_invitable(conn, group_id, person_id)
    token = secrets.token_urlsafe(32)
    expires_at = conn.execute(
        "insert into group_invite (group_id, token_hash, expires_at, created_by_person_id,"
        " person_id) values (%s, %s, now() + make_interval(days => %s), %s, %s)"
        " returning expires_at",
        (group_id, _hash_token(token), VALID_DAYS, user.person_id, person_id),
    ).fetchone()[0]
    return InviteCreated(token=token, expires_at=expires_at)


@router.get("/{group_id}/invites")
def list_open_invites(group_id: UUID, conn: Conn, user: User) -> list[OpenInvite]:
    """Convites abertos (mesma regra `_ALIVE` do `_LOOKUP_SQL`), dos que vencem antes aos depois."""
    _require_owner(conn, group_id, user.person_id)
    rows = conn.execute(
        "select i.id, p.name, i.expires_at, ip.name from group_invite i"
        " join person p on p.id = i.created_by_person_id"
        " left join person ip on ip.id = i.person_id"
        f" where i.group_id = %s and i.used_at is null and {_ALIVE} order by i.expires_at",
        (group_id,),
    ).fetchall()
    return [OpenInvite(id=r[0], created_by=r[1], expires_at=r[2], person_name=r[3]) for r in rows]


@router.delete("/{group_id}/invites/{invite_id}", status_code=204)
def cancel_invite(group_id: UUID, invite_id: UUID, conn: Conn, user: User) -> Response:
    """Apaga o convite se ainda não foi usado. Inexistente, de outro grupo ou usado: 404."""
    _require_owner(conn, group_id, user.person_id)
    row = conn.execute(
        "delete from group_invite where id = %s and group_id = %s and used_at is null returning id",
        (invite_id, group_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Convite não encontrado")
    return Response(status_code=204)


def _token_from(body: Any, ip: str) -> str:
    token = body.get("token") if isinstance(body, dict) else None
    if not isinstance(token, str) or not 1 <= len(token) <= MAX_TOKEN or not _encodable(token):
        raise _fail(ip, 422, "Convite inválido")
    return token


_DEAD_DETAIL = "Este convite já foi usado ou venceu"


def _invite_state(row: tuple, ip: str) -> None:
    if row is None:
        raise _fail(ip, 404, "Convite não encontrado")
    used_at, dead = row[2], row[3]
    if used_at is not None or dead:
        raise _fail(ip, 410, _DEAD_DETAIL)


# Morto: não passa em `_ALIVE` (vencido, dono saiu ou, se ligado, a pessoa não serve mais).
_LOOKUP_SQL = (
    f"select i.id, i.group_id, i.used_at, not {_ALIVE}, g.name, p.name, ip.name, i.person_id"
    " from group_invite i join expense_group g on g.id = i.group_id"
    " join person p on p.id = i.created_by_person_id"
    " left join person ip on ip.id = i.person_id where i.token_hash = %s"
)


@open_router.post("/lookup")
def lookup(
    request: Request, conn: Conn, body: Annotated[Any, Body()] = None
) -> dict[str, str | None]:
    """Nome do grupo, de quem convidou e do membro convidado (ou nulo), nada mais."""
    ip = _ip(request)
    _check_failures(ip)
    token = _token_from(body, ip)
    row = conn.execute(_LOOKUP_SQL, (_hash_token(token),)).fetchone()
    _invite_state(row, ip)
    return {"group_name": row[4], "invited_by": row[5], "person_name": row[6]}


def _signup_fields(body: dict, ip: str, linked: bool = False) -> tuple[str, str, str]:
    """Convite ligado a um membro não pede nome (o cadastrado fica): `name` volta vazio."""
    username, name, password = body.get("username"), body.get("name"), body.get("password")
    if linked:
        if not all(isinstance(v, str) for v in (username, password)):
            raise _fail(ip, 422, "Informe usuário e senha")
        name = ""
    elif not all(isinstance(v, str) for v in (username, name, password)):
        raise _fail(ip, 422, "Informe usuário, nome e senha")
    username, name = username.strip(), name.strip()
    if not 3 <= len(username) <= 40 or any(
        ch.isspace() or unicodedata.category(ch).startswith("C") for ch in username
    ):
        raise _fail(ip, 422, "O usuário precisa ter de 3 a 40 caracteres, sem espaços.")
    if not linked and (
        not 1 <= len(name) <= 80 or any(unicodedata.category(ch) in ("Cc", "Cs") for ch in name)
    ):
        raise _fail(ip, 422, "O nome precisa ter de 1 a 80 caracteres.")
    if not MIN_PASSWORD <= len(password) <= MAX_PASSWORD:
        raise _fail(ip, 422, f"A senha precisa ter de {MIN_PASSWORD} a {MAX_PASSWORD} caracteres.")
    if not _encodable(password):
        raise _fail(ip, 422, "A senha tem um caractere inválido.")
    return username, name, password


def _logged_person(request: Request, conn: psycopg.Connection) -> tuple[str, str] | None:
    """(pessoa, usuário) do cookie de sessão, se válido, o usuário existe e a versão bate."""
    token = request.cookies.get(SESSION_COOKIE)
    session = verify_session(token) if token else None
    if session is None:
        return None
    user_id, version = session
    try:
        row = conn.execute(
            "select person_id::text, username, session_version from app_user where id = %s::uuid",
            (user_id,),
        ).fetchone()
    except psycopg.errors.InvalidTextRepresentation:
        return None
    if row is None or row[2] != version:
        return None
    return row[0], row[1]


@open_router.post("/accept")
def accept(
    request: Request, response: Response, conn: Conn, body: Annotated[Any, Body()] = None
) -> dict[str, str]:
    """Logado: entra como ele. Sem login: cria usuário e pessoa novos e já entra logado.

    Convite ligado a um membro: só cria a conta dele (logado: 409, sem gastar o convite).
    """
    ip = _ip(request)
    _check_failures(ip)
    token = _token_from(body, ip)
    row = conn.execute(_LOOKUP_SQL + " for update of i", (_hash_token(token),)).fetchone()
    _invite_state(row, ip)
    invite_id, group_id, group_name, linked_person = row[0], row[1], row[4], row[7]

    logged = _logged_person(request, conn)
    if logged is not None and linked_person is not None:
        raise HTTPException(
            status_code=409,
            detail="Este convite é para criar uma conta nova. Saia da sua conta para aceitar.",
        )
    if logged is not None:
        person_id, username = logged
        member = conn.execute(
            "select 1 from group_member where group_id = %s and person_id = %s",
            (group_id, person_id),
        ).fetchone()
        if member is None:
            conn.execute(
                "insert into group_member (group_id, person_id, role) values (%s, %s, 'membro')",
                (group_id, person_id),
            )
            _use(conn, invite_id, person_id)
        return {"group_id": str(group_id), "group_name": group_name, "username": username}

    username, name, password = _signup_fields(
        body if isinstance(body, dict) else {}, ip, linked=linked_person is not None
    )
    if len(_recent(_signups, ip)) >= MAX_SIGNUPS:
        raise HTTPException(
            status_code=429, detail="Muitos cadastros por aqui. Tente de novo mais tarde."
        )
    # O login compara o usuário exato; recusar também o que só muda em maiúsculas e minúsculas.
    # O índice do banco é exato: a trava impede que "Fulano" e "fulano" entrem ao mesmo tempo.
    conn.execute("select pg_advisory_xact_lock(hashtext(lower(%s)))", (username,))
    if conn.execute(
        "select 1 from app_user where lower(username) = lower(%s)", (username,)
    ).fetchone():
        raise _fail(ip, 409, "Este usuário já existe. Escolha outro.")
    password_hash = hash_password(password)
    if linked_person is not None:
        person_id = linked_person
        _lock_and_recheck_person(conn, ip, group_id, person_id)
    try:
        if linked_person is None:
            person_id = conn.execute(
                "insert into person (name) values (%s) returning id", (name,)
            ).fetchone()[0]
        user_id = conn.execute(
            "insert into app_user (person_id, username, password_hash) values (%s, %s, %s)"
            " returning id::text",
            (person_id, username, password_hash),
        ).fetchone()[0]
    except psycopg.errors.UniqueViolation as exc:
        if exc.diag.constraint_name == "app_user_person_id_key":
            raise _fail(ip, 410, _DEAD_DETAIL) from None
        raise _fail(ip, 409, "Este usuário já existe. Escolha outro.") from None
    if linked_person is None:
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'membro')",
            (group_id, person_id),
        )
    _use(conn, invite_id, person_id)
    _record(_signups, ip)
    response.set_cookie(
        SESSION_COOKIE, sign_session(user_id, 0), max_age=SESSION_SECONDS, **_cookie_args()
    )
    return {"group_id": str(group_id), "group_name": group_name, "username": username}


def _lock_and_recheck_person(
    conn: psycopg.Connection, ip: str, group_id: UUID, person_id: UUID
) -> None:
    """Trava a pessoa e confere de novo, numa consulta nova: sem login e só neste grupo."""
    conn.execute("select 1 from person where id = %s for update", (person_id,))
    ok = conn.execute(
        "select not exists (select 1 from app_user where person_id = %s)"
        " and exists (select 1 from group_member where group_id = %s and person_id = %s)"
        " and not exists (select 1 from group_member where group_id <> %s and person_id = %s)",
        (person_id, group_id, person_id, group_id, person_id),
    ).fetchone()[0]
    if not ok:
        raise _fail(ip, 410, _DEAD_DETAIL)


def _use(conn: psycopg.Connection, invite_id: UUID, person_id: str | UUID) -> None:
    conn.execute(
        "update group_invite set used_at = now(), used_by_person_id = %s where id = %s",
        (person_id, invite_id),
    )
