"""Login, logout e usuário atual (cookie de sessão HttpOnly)."""

import time
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import AfterValidator, BaseModel, Field

from nico.auth import (
    SESSION_COOKIE,
    SESSION_SECONDS,
    CurrentUser,
    current_user,
    sign_session,
    verify_password,
)
from nico.db import Conn
from nico.emails import INVALID_EMAIL, normalize_email
from nico.text import check_text

router = APIRouter(prefix="/api")

MAX_FAILURES = 5
WINDOW_SECONDS = 15 * 60
MAX_TRACKED_EMAILS = 10_000
# Folgados: o cadastro limita bem menos; aqui só evita guardar texto enorme na memória.
MAX_EMAIL_INPUT = 1024
MAX_PASSWORD = 1024

# Limite em memória: vale por instância (na hospedagem serverless cada uma tem o seu).
_failures: dict[str, list[float]] = {}


def _now() -> float:
    return time.monotonic()


def reset_limiter() -> None:
    _failures.clear()


def _recent_failures(email: str) -> list[float]:
    limit = _now() - WINDOW_SECONDS
    recent = [t for t in _failures.get(email, []) if t > limit]
    if recent:
        _failures[email] = recent
    else:
        _failures.pop(email, None)
    return recent


def _record_failure(email: str) -> None:
    if email not in _failures and len(_failures) >= MAX_TRACKED_EMAILS:
        for key in list(_failures):  # primeiro tira os vencidos; se ainda cheio, os mais antigos
            _recent_failures(key)
        while len(_failures) >= MAX_TRACKED_EMAILS:
            _failures.pop(next(iter(_failures)))
    _failures.setdefault(email, []).append(_now())


class LoginBody(BaseModel):
    email: Annotated[str, Field(max_length=MAX_EMAIL_INPUT), AfterValidator(check_text)]
    password: Annotated[str, Field(max_length=MAX_PASSWORD), AfterValidator(check_text)]


def _cookie_args() -> dict:
    return {"httponly": True, "secure": True, "samesite": "lax", "path": "/"}


@router.post("/login")
def login(body: LoginBody, response: Response, conn: Conn) -> dict[str, str]:
    # Nenhuma mensagem de erro daqui leva o e-mail recebido.
    email = normalize_email(body.email)
    if email is None:
        raise HTTPException(status_code=422, detail=INVALID_EMAIL)
    if len(_recent_failures(email)) >= MAX_FAILURES:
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
        _record_failure(email)
        raise HTTPException(status_code=401, detail="E-mail ou senha incorretos")
    _failures.pop(email, None)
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
