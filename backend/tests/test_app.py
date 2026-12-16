import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from nico import config
from nico.app import _docs_kwargs, app

client = TestClient(app)


def test_health_returns_ok():
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"ok": True}


def test_require_reads_environment(monkeypatch):
    monkeypatch.setenv("NICO_TEST_SECRET", "x")
    assert config.require("NICO_TEST_SECRET") == "x"


def test_require_fails_without_default(monkeypatch):
    monkeypatch.delenv("NICO_TEST_SECRET", raising=False)
    with pytest.raises(RuntimeError):
        config.require("NICO_TEST_SECRET")


def test_docs_are_off_without_flag(monkeypatch):
    monkeypatch.delenv("NICO_API_DOCS", raising=False)
    assert _docs_kwargs() == {"docs_url": None, "redoc_url": None, "openapi_url": None}


@pytest.mark.parametrize("value", ["0", "", "true"])
def test_docs_stay_off_unless_flag_is_exactly_one(monkeypatch, value):
    monkeypatch.setenv("NICO_API_DOCS", value)
    assert _docs_kwargs() == {"docs_url": None, "redoc_url": None, "openapi_url": None}


def test_docs_on_with_flag(monkeypatch):
    monkeypatch.setenv("NICO_API_DOCS", "1")
    assert _docs_kwargs() == {}


def test_openapi_json_is_404_by_default(monkeypatch):
    monkeypatch.delenv("NICO_API_DOCS", raising=False)
    fresh = FastAPI(**_docs_kwargs())
    with TestClient(fresh) as c:
        for path in ("/openapi.json", "/docs", "/redoc"):
            assert c.get(path).status_code == 404, path


@pytest.mark.skipif(os.environ.get("NICO_API_DOCS") == "1", reason="NICO_API_DOCS ligada")
def test_app_hides_openapi_by_default():
    assert app.openapi_url is None
    assert TestClient(app).get("/openapi.json").status_code == 404
