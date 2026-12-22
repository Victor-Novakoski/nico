"""Convite e cadastro pelo app (decisão 013). Dados inventados."""

import hashlib
import json
import logging
import threading
from types import SimpleNamespace

import psycopg
import pytest
from fastapi.testclient import TestClient

from nico.auth import hash_password
from nico.routes import invites

PASSWORD = "senha-inventada-9"


@pytest.fixture(autouse=True)
def _reset_invite_limiter():
    invites.reset_limiter()
    yield
    invites.reset_limiter()


def _make_user(db_url, name: str) -> str:
    with psycopg.connect(db_url) as conn:
        person_id = conn.execute(
            "insert into person (name) values (%s) returning id", (name,)
        ).fetchone()[0]
        conn.execute(
            "insert into app_user (person_id, email, password_hash) values (%s, %s, %s)",
            (person_id, f"{name.lower()}@example.com", hash_password(PASSWORD)),
        )
    return str(person_id)


def _login(app, name: str) -> TestClient:
    c = TestClient(app, base_url="https://testserver")
    r = c.post("/api/login", json={"email": f"{name.lower()}@example.com", "password": PASSWORD})
    assert r.status_code == 200
    return c


@pytest.fixture
def world(client, db_url):
    from nico.app import app

    ids = {n: _make_user(db_url, n) for n in ("Ana", "Bia", "Caio")}
    c = {n: _login(app, n) for n in ids}
    anon = TestClient(app, base_url="https://testserver")
    group = c["Ana"].post("/api/groups", json={"name": "Casa"}).json()["id"]
    return SimpleNamespace(db=db_url, ids=ids, c=c, anon=anon, group=group, app=app)


def _invite(w, who="Ana") -> str:
    r = w.c[who].post(f"/api/groups/{w.group}/invites")
    assert r.status_code == 201, r.text
    return r.json()["token"]


def _signup_body(token, email="novato@example.com", name="Davi Novato", password="outra-senha-77"):
    return {"token": token, "email": email, "name": name, "password": password}


def _rows(w, sql, args=()):
    with psycopg.connect(w.db) as conn:
        return conn.execute(sql, args).fetchall()


def _used(w) -> bool:
    return _rows(w, "select used_at is not null from group_invite")[0][0]


def test_create_returns_token_once_and_stores_only_hash(world):
    r = world.c["Ana"].post(f"/api/groups/{world.group}/invites")
    assert r.status_code == 201
    token = r.json()["token"]
    assert len(token) >= 40 and r.json()["expires_at"]
    stored = _rows(world, "select token_hash from group_invite")[0][0]
    assert stored == hashlib.sha256(token.encode()).hexdigest()
    assert token not in stored
    days = _rows(world, "select extract(day from expires_at - now()) from group_invite")[0][0]
    assert days in (6, 7)


def test_only_owner_invites(world):
    with psycopg.connect(world.db) as conn:
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'membro')",
            (world.group, world.ids["Bia"]),
        )
    assert world.c["Bia"].post(f"/api/groups/{world.group}/invites").status_code == 403
    assert world.c["Caio"].post(f"/api/groups/{world.group}/invites").status_code == 404


def test_lookup_shows_only_group_and_inviter(world):
    token = _invite(world)
    r = world.anon.post("/api/invites/lookup", json={"token": token})
    assert r.status_code == 200
    assert r.json() == {"group_name": "Casa", "invited_by": "Ana", "person_name": None}


def test_unknown_token_404_and_bad_body_422(world):
    assert world.anon.post("/api/invites/lookup", json={"token": "nao-existe"}).status_code == 404
    assert world.anon.post("/api/invites/accept", json={"token": "x" * 500}).status_code == 422
    assert world.anon.post("/api/invites/accept", json=[1]).status_code == 422


def test_accept_logged_in_joins_as_member(world):
    token = _invite(world)
    r = world.c["Bia"].post("/api/invites/accept", json={"token": token})
    assert r.status_code == 200
    assert r.json() == {"group_id": world.group, "group_name": "Casa", "email": "bia@example.com"}
    role = _rows(world, "select role from group_member where person_id = %s", (world.ids["Bia"],))
    assert role == [("membro",)]
    row = _rows(world, "select used_by_person_id::text from group_invite")[0][0]
    assert row == world.ids["Bia"]


def test_logged_in_ignores_signup_fields(world):
    token = _invite(world)
    body = _signup_body(token, email="outro@example.com")
    r = world.c["Bia"].post("/api/invites/accept", json=body)
    assert r.status_code == 200 and r.json()["email"] == "bia@example.com"
    assert (
        _rows(world, "select count(*) from app_user where email = 'outro@example.com'")[0][0] == 0
    )


def test_accept_creating_account_logs_in(world):
    token = _invite(world)
    r = world.anon.post("/api/invites/accept", json=_signup_body(token))
    assert r.status_code == 200, r.text
    assert r.json() == {
        "group_id": world.group,
        "group_name": "Casa",
        "email": "novato@example.com",
    }
    assert "token" not in r.json()
    me = world.anon.get("/api/me")
    assert me.status_code == 200 and me.json()["email"] == "novato@example.com"
    groups = world.anon.get("/api/groups").json()
    assert [g["name"] for g in groups] == ["Casa"]
    assert _rows(world, "select count(*) from person where name = 'Davi Novato'")[0][0] == 1
    assert _used(world)


def test_used_token_is_410(world):
    token = _invite(world)
    assert world.c["Bia"].post("/api/invites/accept", json={"token": token}).status_code == 200
    assert world.anon.post("/api/invites/lookup", json={"token": token}).status_code == 410
    r = world.c["Caio"].post("/api/invites/accept", json={"token": token})
    assert r.status_code == 410


def test_expired_token_is_410(world):
    token = _invite(world)
    with psycopg.connect(world.db) as conn:
        conn.execute("update group_invite set expires_at = now() - interval '1 minute'")
    assert world.anon.post("/api/invites/lookup", json={"token": token}).status_code == 410
    r = world.anon.post("/api/invites/accept", json=_signup_body(token))
    assert r.status_code == 410
    assert _rows(world, "select count(*) from app_user")[0][0] == 4


@pytest.mark.parametrize(
    "changes",
    [
        {"password": "curta"},
        {"password": "x" * 129},
        {"email": "sem-arroba"},
        {"email": "com espaco@example.com"},
        {"email": "tab\tulado@example.com"},
        {"name": "   "},
        {"password": 12345678},
        {"email": None},
    ],
)
def test_invalid_signup_is_422_and_keeps_invite(world, changes):
    token = _invite(world)
    body = {**_signup_body(token), **changes}
    r = world.anon.post("/api/invites/accept", json=body)
    assert r.status_code == 422
    assert not _used(world)
    assert _rows(world, "select count(*) from app_user")[0][0] == 4


def test_missing_signup_fields_is_422(world):
    token = _invite(world)
    assert world.anon.post("/api/invites/accept", json={"token": token}).status_code == 422


def test_422_does_not_echo_password_or_token(world):
    token = _invite(world)
    secret = "segredo-que-nao-deve-voltar"
    for body in (
        {**_signup_body(token), "password": secret[:3]},
        {**_signup_body(token), "email": "a", "password": secret},
        {"token": token, "password": secret, "email": 5},
        {"token": 123, "password": secret},
    ):
        r = world.anon.post("/api/invites/accept", json=body)
        assert r.status_code == 422
        assert secret not in r.text and token not in r.text and secret[:3] not in r.text


def test_invalid_email_message(world):
    token = _invite(world)
    r = world.anon.post("/api/invites/accept", json=_signup_body(token, email="ana@localhost"))
    assert r.status_code == 422
    assert r.json() == {"detail": "E-mail inválido"}
    assert not _used(world)


def test_signup_stores_normalized_email(world):
    token = _invite(world)
    body = _signup_body(token, email="  Novato@Example.COM ")
    r = world.anon.post("/api/invites/accept", json=body)
    assert r.status_code == 200 and r.json()["email"] == "novato@example.com"
    stored = "select count(*) from app_user where email = 'novato@example.com'"
    assert _rows(world, stored)[0][0] == 1


def test_repeated_email_is_409_and_keeps_invite(world):
    token = _invite(world)
    for email in ("bia@example.com", "BIA@Example.com"):
        r = world.anon.post("/api/invites/accept", json=_signup_body(token, email=email))
        assert r.status_code == 409
        assert r.json() == {
            "detail": "Este e-mail já tem conta. Entre com ele e abra o convite de novo."
        }
    assert not _used(world)
    assert _rows(world, "select count(*) from person")[0][0] == 4
    ok = world.anon.post("/api/invites/accept", json=_signup_body(token))
    assert ok.status_code == 200


def test_already_member_does_not_spend_invite(world):
    token = _invite(world)
    r = world.c["Ana"].post("/api/invites/accept", json={"token": token})
    assert r.status_code == 200
    assert not _used(world)


def test_invalid_cookie_falls_back_to_signup(world):
    token = _invite(world)
    world.anon.cookies.set("nico_session", "lixo.lixo", domain="testserver.local")
    r = world.anon.post("/api/invites/accept", json=_signup_body(token))
    assert r.status_code == 200 and r.json()["email"] == "novato@example.com"


def test_rate_limit_on_failures(world):
    for _ in range(invites.MAX_FAILURES):
        assert world.anon.post("/api/invites/lookup", json={"token": "nada"}).status_code == 404
    assert world.anon.post("/api/invites/lookup", json={"token": "nada"}).status_code == 429
    token = _invite(world)
    assert world.anon.post("/api/invites/accept", json=_signup_body(token)).status_code == 429


def test_rate_limit_on_signups(world):
    for i in range(invites.MAX_SIGNUPS):
        token = _invite(world)
        r = world.anon.post(
            "/api/invites/accept", json=_signup_body(token, email=f"user{i}@example.com")
        )
        assert r.status_code == 200, r.text
        world.anon.cookies.clear()
    token = _invite(world)
    r = world.anon.post("/api/invites/accept", json=_signup_body(token, email="outro@example.com"))
    assert r.status_code == 429
    unused = "select count(*) from group_invite where used_at is null"
    assert _rows(world, unused)[0][0] == 1


def test_limiter_does_not_grow_without_bound(monkeypatch):
    monkeypatch.setattr(invites, "MAX_TRACKED_IPS", 5)
    for i in range(50):
        invites._record(invites._failures, f"10.0.0.{i}")
    assert len(invites._failures) <= 5


def test_token_never_in_logs_response_or_database(world, caplog):
    caplog.set_level(logging.DEBUG)
    token = _invite(world)
    r1 = world.anon.post("/api/invites/lookup", json={"token": token})
    r2 = world.anon.post("/api/invites/accept", json=_signup_body(token))
    r3 = world.anon.post("/api/invites/accept", json=_signup_body(token))
    for r in (r1, r2, r3):
        assert token not in r.text
    assert token not in caplog.text
    with psycopg.connect(world.db) as conn:
        for table in ("group_invite", "app_user", "person", "group_member"):
            dump = conn.execute(f"select t::text from {table} t").fetchall()  # noqa: S608
            assert token not in str(dump)


def test_concurrent_accepts_only_one_wins(world):
    token = _invite(world)
    results: list[int] = []

    def go(email):
        c = TestClient(world.app, base_url="https://testserver")
        results.append(
            c.post("/api/invites/accept", json=_signup_body(token, email=email)).status_code
        )

    threads = [threading.Thread(target=go, args=(f"corrida{i}@example.com",)) for i in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [200, 410]
    assert _rows(world, "select count(*) from group_member where role = 'membro'")[0][0] == 1
    assert _rows(world, "select count(*) from app_user where email like 'corrida%%'")[0][0] == 1


def test_concurrent_emails_differing_only_in_case_only_one_wins(world):
    tokens = [_invite(world), _invite(world)]
    results: list[int] = []

    def go(token, email):
        c = TestClient(world.app, base_url="https://testserver")
        body = _signup_body(token, email=email)
        results.append(c.post("/api/invites/accept", json=body).status_code)

    pairs = zip(tokens, ("Davi@example.com", "davi@example.com"), strict=True)
    threads = [threading.Thread(target=go, args=pair) for pair in pairs]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [200, 409]


@pytest.mark.parametrize("field", ["token", "email", "name", "password"])
def test_nul_is_422_not_500(world, field):
    body = _signup_body(_invite(world)) | {field: "inventado\u0000x"}
    r = world.anon.post("/api/invites/accept", json=body)
    assert r.status_code == 422
    assert "inventado" not in r.text
    assert not _used(world)


@pytest.mark.parametrize("field", ["token", "email", "name", "password"])
def test_lone_surrogate_is_422_not_500(world, field):
    body = _signup_body(_invite(world)) | {field: "inventado\ud800"}
    raw = json.dumps(body)  # vira \ud800 no JSON, como um cliente malicioso mandaria
    r = world.anon.post(
        "/api/invites/accept", content=raw, headers={"Content-Type": "application/json"}
    )
    assert r.status_code == 422
    assert not _used(world)


def test_broken_json_does_not_echo_password_or_token(world):
    token = _invite(world)
    raw = json.dumps(_signup_body(token))[:-1]
    for content_type in ("application/json", "text/plain"):
        r = world.anon.post(
            "/api/invites/accept", content=raw, headers={"Content-Type": content_type}
        )
        assert r.status_code == 422
        assert token not in r.text and "outra-senha-77" not in r.text


def test_invite_dies_when_owner_leaves(world):
    token = _invite(world)
    assert world.c["Ana"].delete(f"/api/groups/{world.group}/members/me").status_code == 204
    assert world.anon.post("/api/invites/lookup", json={"token": token}).status_code == 410
    r = world.c["Bia"].post("/api/invites/accept", json={"token": token})
    assert r.status_code == 410


def _invite_id(w, token) -> str:
    digest = hashlib.sha256(token.encode()).hexdigest()
    return _rows(w, "select id::text from group_invite where token_hash = %s", (digest,))[0][0]


def _make_member(w, who, role="membro"):
    with psycopg.connect(w.db) as conn:
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, %s)",
            (w.group, w.ids[who], role),
        )


def test_list_shows_only_open_invites_without_token_or_hash(world):
    open_token = _invite(world)
    used_token = _invite(world)
    expired_token = _invite(world)
    assert world.c["Bia"].post("/api/invites/accept", json={"token": used_token}).status_code == 200
    with psycopg.connect(world.db) as conn:
        conn.execute(
            "update group_invite set expires_at = now() - interval '1 minute' where id = %s",
            (_invite_id(world, expired_token),),
        )
    r = world.c["Ana"].get(f"/api/groups/{world.group}/invites")
    assert r.status_code == 200
    assert [i["id"] for i in r.json()] == [_invite_id(world, open_token)]
    assert set(r.json()[0]) == {"id", "created_by", "expires_at", "person_name"}
    assert r.json()[0]["person_name"] is None
    assert r.json()[0]["created_by"] == "Ana"
    stored = _rows(world, "select token_hash from group_invite where used_at is null")[0][0]
    assert open_token not in r.text and stored not in r.text


def test_list_orders_by_expiry(world):
    first = _invite(world)
    second = _invite(world)
    with psycopg.connect(world.db) as conn:
        conn.execute(
            "update group_invite set expires_at = now() + interval '5 days' where id = %s",
            (_invite_id(world, first),),
        )
        conn.execute(
            "update group_invite set expires_at = now() + interval '2 days' where id = %s",
            (_invite_id(world, second),),
        )
    ids = [i["id"] for i in world.c["Ana"].get(f"/api/groups/{world.group}/invites").json()]
    assert ids == [_invite_id(world, second), _invite_id(world, first)]


def test_list_excludes_invite_from_creator_who_is_no_longer_owner(world):
    _invite(world)
    _make_member(world, "Bia", role="membro")
    with psycopg.connect(world.db) as conn:
        conn.execute(
            "update group_member set role = 'membro' where group_id = %s and person_id = %s",
            (world.group, world.ids["Ana"]),
        )
        conn.execute(
            "update group_member set role = 'dono' where group_id = %s and person_id = %s",
            (world.group, world.ids["Bia"]),
        )
    r = world.c["Bia"].get(f"/api/groups/{world.group}/invites")
    assert r.status_code == 200 and r.json() == []


def test_cancel_then_lookup_and_accept_are_404(world):
    token = _invite(world)
    invite_id = _invite_id(world, token)
    r = world.c["Ana"].delete(f"/api/groups/{world.group}/invites/{invite_id}")
    assert r.status_code == 204
    assert world.anon.post("/api/invites/lookup", json={"token": token}).status_code == 404
    assert world.anon.post("/api/invites/accept", json=_signup_body(token)).status_code == 404
    assert world.c["Bia"].post("/api/invites/accept", json={"token": token}).status_code == 404
    assert _rows(world, "select count(*) from app_user")[0][0] == 4
    assert _rows(world, "select count(*) from group_member where role = 'membro'")[0][0] == 0
    listed = world.c["Ana"].get(f"/api/groups/{world.group}/invites")
    assert listed.json() == []


def test_member_is_403_and_non_member_is_404_on_both_routes(world):
    token = _invite(world)
    url = f"/api/groups/{world.group}/invites"
    invite_id = _invite_id(world, token)
    _make_member(world, "Bia")
    assert world.c["Bia"].get(url).status_code == 403
    assert world.c["Bia"].delete(f"{url}/{invite_id}").status_code == 403
    assert world.c["Caio"].get(url).status_code == 404
    assert world.c["Caio"].delete(f"{url}/{invite_id}").status_code == 404
    assert world.anon.get(url).status_code == 401
    assert world.anon.delete(f"{url}/{invite_id}").status_code == 401
    assert _rows(world, "select count(*) from group_invite where used_at is null")[0][0] == 1


def test_no_login_is_401(world):
    token = _invite(world)
    url = f"/api/groups/{world.group}/invites"
    assert world.anon.get(url).status_code == 401
    assert world.anon.delete(f"{url}/{_invite_id(world, token)}").status_code == 401


def test_cancel_invite_from_other_group_is_404_and_stays_valid(world):
    token = _invite(world)
    other = world.c["Ana"].post("/api/groups", json={"name": "Outra"}).json()["id"]
    r = world.c["Ana"].delete(f"/api/groups/{other}/invites/{_invite_id(world, token)}")
    assert r.status_code == 404
    assert world.anon.post("/api/invites/lookup", json={"token": token}).status_code == 200
    assert world.c["Ana"].get(f"/api/groups/{world.group}/invites").json() != []


def test_cancel_used_invite_is_404_and_keeps_membership(world):
    token = _invite(world)
    invite_id = _invite_id(world, token)
    assert world.c["Bia"].post("/api/invites/accept", json={"token": token}).status_code == 200
    r = world.c["Ana"].delete(f"/api/groups/{world.group}/invites/{invite_id}")
    assert r.status_code == 404
    assert _used(world)
    assert _rows(world, "select count(*) from group_member where role = 'membro'")[0][0] == 1


def test_cancel_twice_is_404_on_second(world):
    token = _invite(world)
    url = f"/api/groups/{world.group}/invites/{_invite_id(world, token)}"
    assert world.c["Ana"].delete(url).status_code == 204
    assert world.c["Ana"].delete(url).status_code == 404


# --- Convite ligado a um membro sem login (#202) ---


def _add_person(w, name="Eva Semlogin", group=None) -> str:
    with psycopg.connect(w.db) as conn:
        pid = conn.execute("insert into person (name) values (%s) returning id", (name,)).fetchone()
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'membro')",
            (group or w.group, pid[0]),
        )
    return str(pid[0])


def _linked(w, person_id) -> str:
    r = w.c["Ana"].post(f"/api/groups/{w.group}/invites", json={"person_id": person_id})
    assert r.status_code == 201, r.text
    return r.json()["token"]


def _login_body(token, email="eva@example.com", password="outra-senha-77"):
    return {"token": token, "email": email, "password": password}


def _give_login(w, person_id, email="eva-antiga@example.com"):
    with psycopg.connect(w.db) as conn:
        conn.execute(
            "insert into app_user (person_id, email, password_hash) values (%s, %s, 'x')",
            (person_id, email),
        )


def test_linked_happy_path_gives_login_to_same_person(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    members_before = _rows(world, "select group_id, person_id, role from group_member order by 2")
    people_before = _rows(world, "select count(*) from person")[0][0]
    r = world.anon.post("/api/invites/accept", json=_login_body(token))
    assert r.status_code == 200, r.text
    assert r.json() == {"group_id": world.group, "group_name": "Casa", "email": "eva@example.com"}
    assert _rows(world, "select person_id::text from app_user where email = 'eva@example.com'") == [
        (eva,)
    ]
    assert _rows(world, "select name from person where id = %s", (eva,)) == [("Eva Semlogin",)]
    assert _rows(world, "select count(*) from person")[0][0] == people_before
    after = _rows(world, "select group_id, person_id, role from group_member order by 2")
    assert after == members_before
    assert _rows(world, "select ai_enabled from app_user where email = 'eva@example.com'") == [
        (False,)
    ]
    assert _used(world)
    me = world.anon.get("/api/me")
    assert me.status_code == 200 and me.json()["email"] == "eva@example.com"
    assert [g["name"] for g in world.anon.get("/api/groups").json()] == ["Casa"]


def test_linked_ignores_name_sent(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    r = world.anon.post("/api/invites/accept", json={**_login_body(token), "name": "Outro Nome"})
    assert r.status_code == 200
    assert _rows(world, "select name from person where id = %s", (eva,)) == [("Eva Semlogin",)]
    assert _rows(world, "select count(*) from person where name = 'Outro Nome'")[0][0] == 0


def test_linked_lookup_and_list_show_person_name(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    r = world.anon.post("/api/invites/lookup", json={"token": token})
    assert r.json() == {"group_name": "Casa", "invited_by": "Ana", "person_name": "Eva Semlogin"}
    listed = world.c["Ana"].get(f"/api/groups/{world.group}/invites").json()
    assert [i["person_name"] for i in listed] == ["Eva Semlogin"]


def test_linked_person_gained_login_after_invite_is_410(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    _give_login(world, eva)
    assert world.anon.post("/api/invites/lookup", json={"token": token}).status_code == 410
    r = world.anon.post("/api/invites/accept", json=_login_body(token))
    assert r.status_code == 410
    assert world.c["Ana"].get(f"/api/groups/{world.group}/invites").json() == []
    assert _rows(world, "select count(*) from app_user where email = 'eva@example.com'")[0][0] == 0


def test_linked_person_left_group_is_410(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    with psycopg.connect(world.db) as conn:
        conn.execute("delete from group_member where person_id = %s", (eva,))
    assert world.anon.post("/api/invites/lookup", json={"token": token}).status_code == 410
    assert world.anon.post("/api/invites/accept", json=_login_body(token)).status_code == 410
    assert world.c["Ana"].get(f"/api/groups/{world.group}/invites").json() == []


def test_linked_person_joined_other_group_after_invite_is_410(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    other = world.c["Bia"].post("/api/groups", json={"name": "Outra"}).json()["id"]
    with psycopg.connect(world.db) as conn:
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'membro')",
            (other, eva),
        )
    assert world.anon.post("/api/invites/lookup", json={"token": token}).status_code == 410
    assert world.anon.post("/api/invites/accept", json=_login_body(token)).status_code == 410
    assert world.c["Ana"].get(f"/api/groups/{world.group}/invites").json() == []
    assert _rows(world, "select count(*) from app_user where email = 'eva@example.com'")[0][0] == 0


def test_create_for_person_of_other_group_is_404(world):
    other = world.c["Bia"].post("/api/groups", json={"name": "Outra"}).json()["id"]
    zeca = _add_person(world, "Zeca Alheio", group=other)
    r = world.c["Ana"].post(f"/api/groups/{world.group}/invites", json={"person_id": zeca})
    assert r.status_code == 404
    unknown = "00000000-0000-4000-8000-000000000001"
    r = world.c["Ana"].post(f"/api/groups/{world.group}/invites", json={"person_id": unknown})
    assert r.status_code == 404
    assert _rows(world, "select count(*) from group_invite")[0][0] == 0


def test_create_for_person_in_two_groups_is_409(world):
    eva = _add_person(world)
    other = world.c["Bia"].post("/api/groups", json={"name": "Outra"}).json()["id"]
    with psycopg.connect(world.db) as conn:
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'membro')",
            (other, eva),
        )
    r = world.c["Ana"].post(f"/api/groups/{world.group}/invites", json={"person_id": eva})
    assert r.status_code == 409
    assert _rows(world, "select count(*) from group_invite")[0][0] == 0


def test_create_for_person_with_login_is_409(world):
    _make_member(world, "Bia")
    r = world.c["Ana"].post(
        f"/api/groups/{world.group}/invites", json={"person_id": world.ids["Bia"]}
    )
    assert r.status_code == 409
    assert _rows(world, "select count(*) from group_invite")[0][0] == 0


def test_create_linked_as_plain_member_is_403_and_extra_field_is_422(world):
    eva = _add_person(world)
    _make_member(world, "Bia")
    url = f"/api/groups/{world.group}/invites"
    assert world.c["Bia"].post(url, json={"person_id": eva}).status_code == 403
    assert world.c["Ana"].post(url, json={"person_id": eva, "extra": 1}).status_code == 422
    assert world.c["Ana"].post(url, json={"person_id": "nao-e-uuid"}).status_code == 422
    assert _rows(world, "select count(*) from group_invite")[0][0] == 0


def test_create_with_empty_object_is_a_plain_invite(world):
    r = world.c["Ana"].post(f"/api/groups/{world.group}/invites", json={})
    assert r.status_code == 201
    assert _rows(world, "select person_id from group_invite") == [(None,)]


def test_linked_accept_while_logged_in_is_409_and_keeps_invite(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    r = world.c["Bia"].post("/api/invites/accept", json={"token": token})
    assert r.status_code == 409
    assert "conta nova" in r.json()["detail"]
    assert not _used(world)
    assert (
        _rows(world, "select count(*) from group_member where person_id = %s", (world.ids["Bia"],))[
            0
        ][0]
        == 0
    )
    assert world.anon.post("/api/invites/accept", json=_login_body(token)).status_code == 200


def test_owner_accepting_own_linked_invite_is_409_and_keeps_invite(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    r = world.c["Ana"].post("/api/invites/accept", json={"token": token})
    assert r.status_code == 409
    assert not _used(world)
    assert _rows(world, "select count(*) from app_user where person_id = %s", (eva,))[0][0] == 0


def test_linked_repeated_email_is_409_and_keeps_invite(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    r = world.anon.post("/api/invites/accept", json=_login_body(token, email="BIA@example.com"))
    assert r.status_code == 409
    assert not _used(world)
    assert world.anon.post("/api/invites/accept", json=_login_body(token)).status_code == 200


@pytest.mark.parametrize("changes", [{"password": "curta"}, {"email": "ab"}, {"email": None}])
def test_linked_invalid_fields_422_without_echo(world, changes):
    eva = _add_person(world)
    token = _linked(world, eva)
    r = world.anon.post("/api/invites/accept", json={**_login_body(token), **changes})
    assert r.status_code == 422
    assert token not in r.text and "outra-senha-77" not in r.text and "curta" not in r.text
    assert not _used(world)


def test_linked_concurrent_invites_for_same_person_only_one_wins(world):
    eva = _add_person(world)
    tokens = [_linked(world, eva), _linked(world, eva)]
    results: list[int] = []

    def go(token, email):
        c = TestClient(world.app, base_url="https://testserver")
        results.append(
            c.post("/api/invites/accept", json=_login_body(token, email=email)).status_code
        )

    threads = [
        threading.Thread(target=go, args=pair)
        for pair in zip(tokens, ("eva1@example.com", "eva2@example.com"), strict=True)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [200, 410]
    assert _rows(world, "select count(*) from app_user where person_id = %s", (eva,))[0][0] == 1


def test_cancel_linked_invite(world):
    eva = _add_person(world)
    token = _linked(world, eva)
    r = world.c["Ana"].delete(f"/api/groups/{world.group}/invites/{_invite_id(world, token)}")
    assert r.status_code == 204
    assert world.anon.post("/api/invites/accept", json=_login_body(token)).status_code == 404
    assert world.c["Ana"].get(f"/api/groups/{world.group}/invites").json() == []


def test_expired_token_is_410_even_when_logged_in(world):
    token = _invite(world)
    with psycopg.connect(world.db) as conn:
        conn.execute("update group_invite set expires_at = now() - interval '1 minute'")
    r = world.c["Bia"].post("/api/invites/accept", json={"token": token})
    assert r.status_code == 410
    assert _rows(
        world, "select count(*) from group_member where person_id = %s", (world.ids["Bia"],)
    ) == [(0,)]
    assert not _used(world)
