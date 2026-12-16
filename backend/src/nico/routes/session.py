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
from nico.text import check_text

router = APIRouter(prefix="/api")

MAX_FAILURES = 5
WINDOW_SECONDS = 15 * 60
MAX_TRACKED_USERNAMES = 10_000
# Folgados: o cadastro limita bem menos; aqui só evita guardar texto enorme na memória.
MAX_USERNAME = 100
MAX_PASSWORD = 1024

# Limite em memória: vale por instância (na hospedagem serverless cada uma tem o seu).
_failures: dict[str, list[float]] = {}


def _now() -> float:
    return time.monotonic()


def reset_limiter() -> None:
    _failures.clear()


def _recent_failures(username: str) -> list[float]:
    limit = _now() - WINDOW_SECONDS
    recent = [t for t in _failures.get(username, []) if t > limit]
    if recent:
        _failures[username] = recent
    else:
        _failures.pop(username, None)
    return recent


def _record_failure(username: str) -> None:
    if username not in _failures and len(_failures) >= MAX_TRACKED_USERNAMES:
        for key in list(_failures):  # primeiro tira os vencidos; se ainda cheio, os mais antigos
            _recent_failures(key)
        while len(_failures) >= MAX_TRACKED_USERNAMES:
            _failures.pop(next(iter(_failures)))
    _failures.setdefault(username, []).append(_now())


class LoginBody(BaseModel):
    username: Annotated[str, Field(max_length=MAX_USERNAME), AfterValidator(check_text)]
    password: Annotated[str, Field(max_length=MAX_PASSWORD), AfterValidator(check_text)]


def _cookie_args() -> dict:
    return {"httponly": True, "secure": True, "samesite": "lax", "path": "/"}


@router.post("/login")
def login(body: LoginBody, response: Response, conn: Conn) -> dict[str, str]:
    if len(_recent_failures(body.username)) >= MAX_FAILURES:
        raise HTTPException(
            status_code=429, detail="Muitas tentativas. Tente de novo em alguns minutos."
        )
    row = conn.execute(
        "select id::text, password_hash, session_version from app_user where username = %s",
        (body.username,),
    ).fetchone()
    # Verifica mesmo sem usuário (hash de fachada) para não revelar quem existe pelo tempo.
    stored = row[1] if row else _DUMMY_HASH
    if not verify_password(body.password, stored) or row is None:
        _record_failure(body.username)
        raise HTTPException(status_code=401, detail="Usuário ou senha incorretos")
    _failures.pop(body.username, None)
    response.set_cookie(
        SESSION_COOKIE, sign_session(row[0], row[2]), max_age=SESSION_SECONDS, **_cookie_args()
    )
    return {"username": body.username}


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
    return {"username": user.username, "person_id": user.person_id}
