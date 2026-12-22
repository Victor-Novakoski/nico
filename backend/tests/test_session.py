import re
import time

import pytest
from conftest import SESSION_TEST_SECRET, TEST_EMAIL, TEST_PASSWORD
from fastapi.testclient import TestClient

from nico import auth
from nico.app import app
from nico.routes import session

USER_ID = "00000000-0000-0000-0000-000000000001"


@pytest.fixture
def secret(monkeypatch):
    monkeypatch.setenv("NICO_SECRET_KEY", SESSION_TEST_SECRET)


def login(client, password=TEST_PASSWORD, email=TEST_EMAIL):
    return client.post("/api/login", json={"email": email, "password": password})


def _cookie(client):
    """Valor do cookie sem as aspas que o http.cookies põe quando o token termina em `=`."""
    return client.cookies.get("nico_session").strip('"')


# Token (sem banco)


def test_token_roundtrip(secret):
    assert auth.verify_session(auth.sign_session(USER_ID, 3)) == (USER_ID, 3)


def test_token_tampered_is_invalid(secret):
    token = auth.sign_session(USER_ID, 0)
    assert auth.verify_session(token[:-1] + ("0" if token[-1] != "0" else "1")) is None
    other = auth.sign_session("00000000-0000-0000-0000-000000000002", 0)
    assert auth.verify_session(other.split(".")[0] + "." + token.split(".")[1]) is None


def test_token_expired_is_invalid(secret):
    token = auth.sign_session(USER_ID, 0, now=time.time() - auth.SESSION_SECONDS - 10)
    assert auth.verify_session(token) is None


@pytest.mark.parametrize("token", ["", "x", "a.b", "a.b.c", "!!!.zzz", "é.é"])
def test_token_malformed_is_invalid(secret, token):
    assert auth.verify_session(token) is None


def test_token_needs_secret(monkeypatch):
    monkeypatch.delenv("NICO_SECRET_KEY", raising=False)
    with pytest.raises(RuntimeError):
        auth.sign_session(USER_ID, 0)


# Rotas sem cookie (sem banco)


def test_every_api_route_except_open_ones_requires_login(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("NICO_SECRET_KEY", SESSION_TEST_SECRET)
    open_paths = {"/api/health", "/api/login", "/api/invites/lookup", "/api/invites/accept"}
    seen = 0
    with TestClient(app, base_url="https://testserver") as client:
        # O OpenAPI lista as rotas de routers incluídos (app.routes os esconde).
        for path, methods in app.openapi()["paths"].items():
            if not path.startswith("/api") or path in open_paths:
                continue
            url = re.sub(r"\{[^}]+\}", "x", path)
            for method in methods:
                response = client.request(method.upper(), url)
                assert response.status_code == 401, f"{method.upper()} {path} sem login"
                seen += 1
    assert seen >= 2


def test_forged_cookie_is_401_without_touching_database(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("NICO_SECRET_KEY", SESSION_TEST_SECRET)
    with TestClient(app, base_url="https://testserver") as client:
        client.cookies.set("nico_session", "lixo.lixo")
        assert client.get("/api/me").status_code == 401


# Login (com banco)


def test_login_ok_sets_secure_cookie(client):
    response = login(client)
    assert response.status_code == 200
    assert response.json() == {"email": TEST_EMAIL}
    header = response.headers["set-cookie"].lower()
    assert "nico_session=" in header
    for part in ("httponly", "secure", "samesite=lax", "path=/", "max-age=2592000"):
        assert part in header
    me = client.get("/api/me")
    assert me.status_code == 200
    assert me.json()["email"] == TEST_EMAIL
    assert me.json()["person_id"]


def test_login_wrong_password_and_unknown_user_look_the_same(client):
    wrong = login(client, password="errada-123")
    unknown = login(client, email="ninguem@example.com")
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json() == {"detail": "E-mail ou senha incorretos"}
    assert "set-cookie" not in wrong.headers


def test_tampered_cookie_is_401(logged_client):
    token = logged_client.cookies.get("nico_session")
    logged_client.cookies.set("nico_session", token[:-1] + ("0" if token[-1] != "0" else "1"))
    assert logged_client.get("/api/me").status_code == 401


def test_expired_cookie_is_401(client):
    login(client)
    user_id, version = auth.verify_session(_cookie(client))
    old = auth.sign_session(user_id, version, now=time.time() - auth.SESSION_SECONDS - 5)
    client.cookies.set("nico_session", old)
    assert client.get("/api/me").status_code == 401


def test_cookie_for_deleted_user_is_401(logged_client, auth_env):
    import psycopg

    with psycopg.connect(auth_env) as conn:
        conn.execute("delete from app_user")
    assert logged_client.get("/api/me").status_code == 401


def test_logout_clears_cookie(logged_client):
    response = logged_client.post("/api/logout")
    assert response.status_code == 204
    assert logged_client.get("/api/me").status_code == 401


def test_logout_requires_login(client):
    assert client.post("/api/logout").status_code == 401


OWNER_IP, OTHER_IP = "198.51.100.1", "203.0.113.9"


@pytest.fixture
def behind_proxy(monkeypatch):
    """Como na hospedagem: o IP vem do cabeçalho."""
    monkeypatch.setenv("VERCEL", "1")


def login_from(client, ip, password=TEST_PASSWORD, email=TEST_EMAIL):
    return client.post(
        "/api/login",
        json={"email": email, "password": password},
        headers={"X-Forwarded-For": ip},
    )


def fail_from(client, ip, email=TEST_EMAIL):
    return login_from(client, ip, password="errada-123", email=email)


def test_rate_limit_blocks_after_five_failures(client, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(session, "_now", lambda: clock[0])
    for _ in range(5):
        assert login(client, password="errada-123").status_code == 401
    blocked = login(client)  # do mesmo IP, até a senha certa fica bloqueada
    assert blocked.status_code == 429
    clock[0] += session.WINDOW_SECONDS + 1
    assert login(client).status_code == 200


def test_third_party_errors_do_not_block_the_owner(client, behind_proxy):
    for _ in range(5):
        assert fail_from(client, OTHER_IP).status_code == 401
    assert login_from(client, OTHER_IP).status_code == 429
    assert login_from(client, OWNER_IP).status_code == 200


def test_forwarded_header_does_not_escape_the_limit_outside_hosting(client, monkeypatch):
    monkeypatch.delenv("VERCEL", raising=False)
    for i in range(5):
        assert fail_from(client, f"203.0.113.{i}").status_code == 401
    assert login_from(client, OWNER_IP).status_code == 429


def test_ip_limit_covers_many_emails(client, behind_proxy):
    for i in range(session.MAX_IP_FAILURES):
        assert fail_from(client, OTHER_IP, f"ninguem-{i}@example.com").status_code == 401
    assert fail_from(client, OTHER_IP, "outro@example.com").status_code == 429
    assert login_from(client, OTHER_IP).status_code == 429
    assert login_from(client, OWNER_IP).status_code == 200


def test_attack_from_many_ips_gives_one_try_per_ip(client, behind_proxy):
    for i in range(session.MAX_EMAIL_FAILURES):
        assert fail_from(client, f"192.0.2.{i // 5}").status_code == 401
    assert fail_from(client, OTHER_IP).status_code == 401
    assert fail_from(client, OTHER_IP).status_code == 429
    assert login_from(client, OWNER_IP).status_code == 200  # a dona ainda entra


def test_one_ip_alone_never_triggers_the_account_limit():
    # Como em pedidos simultâneos, que passam da checagem antes de qualquer erro ser anotado.
    for _ in range(session.MAX_EMAIL_FAILURES * 2):
        session._record_failure(TEST_EMAIL, OTHER_IP)
    assert len(session._email_failures[TEST_EMAIL]) == session.MAX_FAILURES
    assert not session._blocked(TEST_EMAIL, OWNER_IP)


def test_successful_login_keeps_the_ip_counter(client, behind_proxy):
    for i in range(session.MAX_IP_FAILURES - 1):
        assert fail_from(client, OTHER_IP, f"ninguem-{i}@example.com").status_code == 401
    assert login_from(client, OTHER_IP).status_code == 200
    assert fail_from(client, OTHER_IP, "outro@example.com").status_code == 401
    assert fail_from(client, OTHER_IP, "mais-um@example.com").status_code == 429


def test_successful_login_resets_counter(client):
    for _ in range(4):
        assert login(client, password="errada-123").status_code == 401
    assert login(client).status_code == 200
    for _ in range(4):
        assert login(client, password="errada-123").status_code == 401
    assert login(client).status_code == 200


@pytest.mark.parametrize(
    "field,size", [("email", session.MAX_EMAIL_INPUT + 1), ("password", session.MAX_PASSWORD + 1)]
)
def test_login_rejects_huge_fields_without_counting(client, field, size):
    response = client.post(
        "/api/login", json={"email": "ana@example.com", "password": "x", field: "a" * size}
    )
    assert response.status_code == 422
    assert session._ip_failures == {}


def test_failure_counters_have_a_ceiling(client, monkeypatch):
    monkeypatch.setattr(session, "MAX_TRACKED", 3)
    for i in range(6):
        assert (
            login(client, email=f"ninguem-{i}@example.com", password="errada-123").status_code
            == 401
        )
    assert len(session._email_failures) == len(session._pair_failures) == 3
    assert "ninguem-5@example.com" in session._email_failures


def test_signed_cookie_with_non_uuid_id_is_401(client):
    client.cookies.set(auth.SESSION_COOKIE, auth.sign_session("nao-e-uuid", 0))
    assert client.get("/api/me").status_code == 401


@pytest.mark.parametrize("field", ["email", "password"])
def test_login_nul_is_422_and_not_counted(client, field):
    kwargs = {field: "abc\u0000def"}
    r = login(client, **kwargs)
    assert r.status_code == 422
    assert "abc" not in r.text
    assert not session._ip_failures


def test_login_lone_surrogate_is_422(client):
    raw = '{"email": "a\\ud800", "password": "x"}'
    r = client.post("/api/login", content=raw, headers={"Content-Type": "application/json"})
    assert r.status_code == 422
    assert not session._ip_failures


def test_login_normalizes_email(client):
    response = login(client, email=f"  {TEST_EMAIL.upper()} ")
    assert response.status_code == 200
    assert response.json() == {"email": TEST_EMAIL}


def test_rate_limit_counts_the_normalized_email(client):
    for email in (TEST_EMAIL, TEST_EMAIL.upper(), f" {TEST_EMAIL}", "Fulana@Example.com"):
        assert login(client, password="errada-123", email=email).status_code == 401
    assert login(client, password="errada-123").status_code == 401
    assert login(client, email=TEST_EMAIL.title()).status_code == 429


def test_login_invalid_email_is_422_without_echo_or_count(client):
    r = login(client, email="sem-arroba-nenhuma")
    assert r.status_code == 422
    assert r.json() == {"detail": "E-mail inválido"}
    assert not session._ip_failures


def test_login_never_logs_the_email(client, caplog):
    caplog.set_level("DEBUG")
    login(client)
    login(client, password="errada-123")
    assert TEST_EMAIL not in caplog.text


# Sessão revogável


def _legacy_token(user_id):
    import base64
    import hashlib
    import hmac

    payload = f"{user_id}.{int(time.time()) + 1000}".encode()
    sig = hmac.new(SESSION_TEST_SECRET.encode(), payload, hashlib.sha256).hexdigest()
    return f"{base64.urlsafe_b64encode(payload).decode()}.{sig}"


def test_old_format_token_is_invalid(secret):
    assert auth.verify_session(_legacy_token(USER_ID)) is None


def test_old_format_cookie_is_401(client):
    login(client)
    user_id, _ = auth.verify_session(_cookie(client))
    client.cookies.set("nico_session", _legacy_token(user_id))
    assert client.get("/api/me").status_code == 401


def test_logout_revokes_old_cookie(client):
    login(client)
    old = _cookie(client)
    assert client.post("/api/logout").status_code == 204
    client.cookies.set("nico_session", old)
    assert client.get("/api/me").status_code == 401


def test_token_with_other_version_is_401(client):
    login(client)
    user_id, version = auth.verify_session(_cookie(client))
    client.cookies.set("nico_session", auth.sign_session(user_id, version + 1))
    assert client.get("/api/me").status_code == 401


def test_logout_on_one_device_drops_the_other(client, auth_env):
    login(client)
    with TestClient(app, base_url="https://testserver") as other:
        assert login(other).status_code == 200
        assert other.get("/api/me").status_code == 200
        assert client.post("/api/logout").status_code == 204
        assert other.get("/api/me").status_code == 401
