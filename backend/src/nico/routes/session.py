"""Login, logout e usuário atual (cookie de sessão HttpOnly)."""

import threading
import time
from collections.abc import Hashable
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import AfterValidator, BaseModel, Field

from nico.auth import (
    SESSION_COOKIE,
    SESSION_SECONDS,
    CurrentUser,
    current_user,
    sign_session,
    verify_password,
)
from nico.client_ip import client_ip
from nico.db import Conn
from nico.emails import INVALID_EMAIL, normalize_email
from nico.text import check_text

router = APIRouter(prefix="/api")

# Em 15 minutos. O bloqueio é sempre por IP, para os erros de um terceiro não trancarem a dona.
MAX_FAILURES = 5  # do mesmo IP no mesmo e-mail
MAX_IP_FAILURES = 20  # do mesmo IP somando todos os e-mails
# Do e-mail somando os IPs: a partir daqui, cada IP só tem uma tentativa nele. Cada IP entra com
# no máximo MAX_FAILURES nessa soma, então um IP só não chega lá.
MAX_EMAIL_FAILURES = 30
WINDOW_SECONDS = 15 * 60
MAX_TRACKED = 10_000  # chaves em cada contador
# Folgados: o cadastro limita bem menos; aqui só evita guardar texto enorme na memória.
MAX_EMAIL_INPUT = 1024
MAX_PASSWORD = 1024

# Limites em memória: valem por instância (na hospedagem serverless cada uma tem os seus).
_pair_failures: dict[tuple[str, str], list[float]] = {}  # (e-mail, IP)
_ip_failures: dict[str, list[float]] = {}
_email_failures: dict[str, list[tuple[float, str]]] = {}  # (hora, IP)
# As rotas rodam em várias threads.
_lock = threading.Lock()


def _now() -> float:
    return time.monotonic()


def reset_limiter() -> None:
    _pair_failures.clear()
    _ip_failures.clear()
    _email_failures.clear()


def _recent(book: dict, key: Hashable) -> list:
    """Erros da chave ainda na janela; cada item é a hora ou (hora, IP)."""
    limit = _now() - WINDOW_SECONDS
    recent = [e for e in book.get(key, []) if (e[0] if isinstance(e, tuple) else e) > limit]
    if recent:
        book[key] = recent
    else:
        book.pop(key, None)
    return recent


def _make_room(book: dict, key: Hashable) -> None:
    if key not in book and len(book) >= MAX_TRACKED:
        for old in list(book):  # primeiro tira os vencidos; se ainda cheio, os mais antigos
            _recent(book, old)
        while len(book) >= MAX_TRACKED:
            book.pop(next(iter(book)))


def _record(book: dict, key: Hashable, entry: float | tuple[float, str], keep: int) -> None:
    """Anota um erro, guardando só os `keep` mais novos (o que basta para decidir)."""
    _make_room(book, key)
    book[key] = [*_recent(book, key), entry][-keep:]


def _blocked(email: str, ip: str) -> bool:
    with _lock:
        if len(_recent(_ip_failures, ip)) >= MAX_IP_FAILURES:
            return True
        under_attack = len(_recent(_email_failures, email)) >= MAX_EMAIL_FAILURES
        return len(_recent(_pair_failures, (email, ip))) >= (1 if under_attack else MAX_FAILURES)


def _record_failure(email: str, ip: str) -> None:
    now = _now()
    with _lock:
        _record(_pair_failures, (email, ip), now, MAX_FAILURES)
        _record(_ip_failures, ip, now, MAX_IP_FAILURES)
        # Pedidos simultâneos passam do limite do par; na soma do e-mail o excesso não entra.
        if sum(other == ip for _, other in _recent(_email_failures, email)) < MAX_FAILURES:
            _record(_email_failures, email, (now, ip), MAX_EMAIL_FAILURES)


class LoginBody(BaseModel):
    email: Annotated[str, Field(max_length=MAX_EMAIL_INPUT), AfterValidator(check_text)]
    password: Annotated[str, Field(max_length=MAX_PASSWORD), AfterValidator(check_text)]


def _cookie_args() -> dict:
    return {"httponly": True, "secure": True, "samesite": "lax", "path": "/"}


@router.post("/login")
def login(body: LoginBody, request: Request, response: Response, conn: Conn) -> dict[str, str]:
    # Nenhuma mensagem de erro daqui leva o e-mail recebido.
    email = normalize_email(body.email)
    if email is None:
        raise HTTPException(status_code=422, detail=INVALID_EMAIL)
    ip = client_ip(request)
    if _blocked(email, ip):
        raise HTTPException(
            status_code=429, detail="Muitas tentativas. Tente de novo em alguns minutos."
        )
    row = conn.execute(
        "select id::text, password_hash, session_version from app_user where lower(email) = %s",
        (email,),
    ).fetchone()
    # Verifica mesmo sem usuário (hash de fachada) para não revelar quem existe pelo tempo.
    stored = row[1] if row else _DUMMY_HASH
    if not verify_password(body.password, stored) or row is None:
        _record_failure(email, ip)
        raise HTTPException(status_code=401, detail="E-mail ou senha incorretos")
    # Só o par zera: zerar o do IP deixaria quem tem uma conta renovar as próprias tentativas.
    _pair_failures.pop((email, ip), None)
    response.set_cookie(
        SESSION_COOKIE, sign_session(row[0], row[2]), max_age=SESSION_SECONDS, **_cookie_args()
    )
    return {"email": email}


_DUMMY_HASH = "scrypt$16384$8$1$" + "00" * 16 + "$" + "00" * 32


@router.post("/logout", status_code=204)
def logout(
    response: Response, user: Annotated[CurrentUser, Depends(current_user)], conn: Conn
) -> None:
    """Sai de todos os aparelhos: incrementa a versão, e os tokens antigos deixam de valer."""
    conn.execute(
        "update app_user set session_version = session_version + 1 where id = %s", (user.id,)
    )
    response.delete_cookie(SESSION_COOKIE, **_cookie_args())


@router.get("/me")
def me(user: CurrentUser = Depends(current_user)) -> dict[str, str]:
    return {"email": user.email, "person_id": user.person_id}
