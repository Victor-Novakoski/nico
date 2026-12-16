import importlib
import pkgutil

import psycopg
import pytest
from conftest import SESSION_TEST_SECRET
from fastapi import FastAPI
from fastapi.testclient import TestClient

import nico.routes
from nico.db import Conn, get_conn, lifespan


@pytest.fixture(autouse=True)
def _secret_key(monkeypatch):
    """Com DATABASE_URL, a subida do app confere a chave de sessão."""
    monkeypatch.setenv("NICO_SECRET_KEY", SESSION_TEST_SECRET)


def _app() -> FastAPI:
    app = FastAPI(lifespan=lifespan)

    @app.get("/one")
    def one(conn: Conn) -> dict[str, int]:
        return {"value": conn.execute("select 1").fetchone()[0]}

    @app.post("/person/{name}")
    def add(name: str, conn: Conn, fail: bool = False) -> dict[str, bool]:
        conn.execute("insert into person (name) values (%s)", (name,))
        if fail:
            raise RuntimeError("falhou")
        return {"ok": True}

    return app


def test_get_conn_runs_select_1(db_url, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", db_url)
    with TestClient(_app()) as client:
        assert client.get("/one").json() == {"value": 1}


def test_transaction_commits_and_rolls_back(db_url, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", db_url)
    with TestClient(_app(), raise_server_exceptions=False) as client:
        assert client.post("/person/Ana").status_code == 200
        assert client.post("/person/Bia?fail=true").status_code == 500
    with psycopg.connect(db_url) as check:
        assert check.execute("select name from person").fetchall() == [("Ana",)]


def test_commit_failure_is_not_a_success(db_url, monkeypatch):
    """O commit vem antes da resposta: se ele falha, quem chamou recebe 500, nunca 200."""
    monkeypatch.setenv("DATABASE_URL", db_url)
    with psycopg.connect(db_url) as setup:
        # Só é conferida no commit, então o insert passa e o commit falha.
        setup.execute(
            "create table late_check (person_id uuid"
            " references person (id) deferrable initially deferred)"
        )
    app = _app()

    @app.post("/late")
    def late(conn: Conn) -> dict[str, bool]:
        conn.execute("insert into late_check values (gen_random_uuid())")
        return {"ok": True}

    with TestClient(app, raise_server_exceptions=False) as client:
        assert client.post("/late").status_code == 500


def _dependants(dependant):
    for child in dependant.dependencies:
        yield child
        yield from _dependants(child)


def test_every_route_commits_before_answering():
    """Um `Depends(get_conn)` solto voltaria a gravar depois da resposta (e abriria 2 conexões)."""
    modules = [
        importlib.import_module(f"nico.routes.{m.name}")
        for m in pkgutil.iter_modules(nico.routes.__path__)
    ]
    uses = [
        (route.path, dep.scope)
        for module in modules
        for route in module.router.routes
        for dep in _dependants(route.dependant)
        if dep.call is get_conn
    ]
    assert len(uses) > 20
    assert [u for u in uses if u[1] != "function"] == []


def test_without_database_url_app_starts_and_conn_is_503(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with TestClient(_app()) as client:
        assert client.get("/one").status_code == 503


def test_real_app_health_without_database(monkeypatch):
    from nico.app import app

    monkeypatch.delenv("DATABASE_URL", raising=False)
    with TestClient(app) as client:
        assert client.get("/api/health").json() == {"ok": True}


@pytest.mark.parametrize("value", ["", None])
def test_create_pool_requires_url(monkeypatch, value):
    from nico.db import create_pool

    if value is None:
        monkeypatch.delenv("DATABASE_URL", raising=False)
    else:
        monkeypatch.setenv("DATABASE_URL", value)
    with pytest.raises(RuntimeError):
        create_pool()
