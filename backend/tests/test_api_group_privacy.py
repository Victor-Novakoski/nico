"""Privacidade por grupo: show_expenses e show_income por membro (decisão 013). Dados inventados."""

import uuid
from types import SimpleNamespace

import psycopg
import pytest
from fastapi.testclient import TestClient

from nico.auth import hash_password

PASSWORD = "senha-inventada-9"
DAY = "2026-03-05"


def _make_person(db_url, name: str) -> str:
    with psycopg.connect(db_url) as conn:
        person_id = conn.execute(
            "insert into person (name) values (%s) returning id", (name,)
        ).fetchone()[0]
        conn.execute(
            "insert into app_user (person_id, email, password_hash) values (%s, %s, %s)",
            (person_id, f"{name.lower()}@example.com", hash_password(PASSWORD)),
        )
    return str(person_id)


def _make_group(db_url, name: str, owner: str, members: list[str]) -> str:
    with psycopg.connect(db_url) as conn:
        group_id = conn.execute(
            "insert into expense_group (name, created_by_person_id) values (%s, %s) returning id",
            (name, owner),
        ).fetchone()[0]
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'dono')",
            (group_id, owner),
        )
        for person_id in members:
            conn.execute(
                "insert into group_member (group_id, person_id, role) values (%s, %s, 'membro')",
                (group_id, person_id),
            )
    return str(group_id)


def _login(app, name: str) -> TestClient:
    c = TestClient(app, base_url="https://testserver")
    response = c.post(
        "/api/login", json={"email": f"{name.lower()}@example.com", "password": PASSWORD}
    )
    assert response.status_code == 200
    return c


def _pix(client) -> str:
    owner = client.get("/api/me").json()["person_id"]
    response = client.post(
        "/api/payment-methods", json={"name": "Pix", "owner_id": owner, "kind": "pix"}
    )
    assert response.status_code == 201
    return response.json()["id"]


def _buy(client, method_id, **fields) -> dict:
    body = {
        "id": str(uuid.uuid4()),
        "payment_method_id": method_id,
        "description": "Mercado",
        "total_cents": 9000,
        "purchase_date": DAY,
    }
    body.update(fields)
    response = client.post("/api/purchases", json=body)
    assert response.status_code == 201, response.text
    return response.json()


@pytest.fixture
def world(client, db_url):
    """Ana e Caio no grupo A; Ana e Duda no grupo B; Bia fora de tudo."""
    from nico.app import app

    ids = {n: _make_person(db_url, n) for n in ("Ana", "Bia", "Caio", "Duda")}
    group_a = _make_group(db_url, "A", ids["Ana"], [ids["Caio"]])
    group_b = _make_group(db_url, "B", ids["Ana"], [ids["Duda"]])
    c = {n: _login(app, n) for n in ids}
    return SimpleNamespace(db=db_url, ids=ids, c=c, a=group_a, b=group_b, pix=_pix(c["Ana"]))


def _set(w, name: str, group: str, **body):
    return w.c[name].patch(f"/api/groups/{group}/members/me", json=body)


def _ids(client, query="") -> list[str]:
    return [p["id"] for p in client.get(f"/api/purchases{query}").json()]


def test_patch_returns_choices_and_persists(world):
    response = _set(world, "Ana", world.a, show_expenses="todos", show_income=True)
    assert response.status_code == 200
    assert response.json() == {"show_expenses": "todos", "show_income": True}
    assert world.c["Ana"].get(f"/api/groups/{world.a}").json()["my_privacy"] == {
        "show_expenses": "todos",
        "show_income": True,
    }


def test_patch_is_partial(world):
    _set(world, "Ana", world.a, show_income=True)
    response = _set(world, "Ana", world.a, show_expenses="todos")
    assert response.json() == {"show_expenses": "todos", "show_income": True}


def test_default_my_privacy(world):
    body = world.c["Caio"].get(f"/api/groups/{world.a}").json()
    assert body["my_privacy"] == {"show_expenses": "grupo", "show_income": False}


def test_ana_shows_all_in_a_not_in_b(world):
    personal = _buy(world.c["Ana"], world.pix)
    _set(world, "Ana", world.a, show_expenses="todos")
    assert personal["id"] in _ids(world.c["Caio"])
    assert world.c["Caio"].get(f"/api/purchases/{personal['id']}").status_code == 200
    # Duda só divide o grupo B com ela, onde a escolha continua 'grupo'.
    assert _ids(world.c["Duda"]) == []
    assert world.c["Duda"].get(f"/api/purchases/{personal['id']}").status_code == 404
    assert world.c["Bia"].get(f"/api/purchases/{personal['id']}").status_code == 404


def test_nobody_else_edits_confirms_or_deletes_shown_purchase(world):
    personal = _buy(world.c["Ana"], world.pix)
    _set(world, "Ana", world.a, show_expenses="todos")
    caio = world.c["Caio"]
    url = f"/api/purchases/{personal['id']}"
    assert caio.patch(url, json={"status": "conferido"}).status_code == 404
    assert caio.patch(url, json={"description": "Outra"}).status_code == 404
    assert caio.delete(url).status_code == 404
    got = world.c["Ana"].get(url).json()
    assert (got["status"], got["description"]) == ("pendente", "Mercado")
    # A dona continua conferindo.
    assert world.c["Ana"].patch(url, json={"status": "conferido"}).status_code == 200


def test_back_to_grupo_hides_immediately(world):
    personal = _buy(world.c["Ana"], world.pix)
    _set(world, "Ana", world.a, show_expenses="todos")
    assert personal["id"] in _ids(world.c["Caio"])
    _set(world, "Ana", world.a, show_expenses="grupo")
    assert _ids(world.c["Caio"]) == []
    assert world.c["Caio"].get(f"/api/purchases/{personal['id']}").status_code == 404


def test_leaving_group_cuts_reading(world):
    personal = _buy(world.c["Ana"], world.pix)
    _set(world, "Ana", world.a, show_expenses="todos")
    assert world.c["Caio"].delete(f"/api/groups/{world.a}/members/me").status_code == 204
    assert world.c["Caio"].get(f"/api/purchases/{personal['id']}").status_code == 404
    assert _ids(world.c["Caio"]) == []


def test_change_in_one_group_does_not_change_other(world):
    _set(world, "Ana", world.a, show_expenses="todos", show_income=True)
    assert world.c["Ana"].get(f"/api/groups/{world.b}").json()["my_privacy"] == {
        "show_expenses": "grupo",
        "show_income": False,
    }


def test_patch_does_not_change_other_member(world):
    _set(world, "Ana", world.a, show_expenses="todos", show_income=True)
    with psycopg.connect(world.db) as conn:
        row = conn.execute(
            "select show_expenses, show_income from group_member where person_id = %s"
            " and group_id = %s",
            (world.ids["Caio"], world.a),
        ).fetchone()
    assert row == ("grupo", False)


def test_non_member_gets_404(world):
    assert _set(world, "Bia", world.a, show_income=True).status_code == 404
    assert _set(world, "Caio", world.b, show_income=True).status_code == 404
    assert _set(world, "Bia", str(uuid.uuid4()), show_income=True).status_code == 404


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"show_expenses": None},
        {"show_income": None},
        {"show_expenses": "amigos"},
        {"show_income": "true"},
        {"show_income": 1},
        {"show_income": True, "role": "dono"},
    ],
)
def test_invalid_input_422(world, body):
    assert _set(world, "Ana", world.a, **body).status_code == 422
    assert world.c["Ana"].get(f"/api/groups/{world.a}").json()["my_privacy"] == {
        "show_expenses": "grupo",
        "show_income": False,
    }


def test_others_choices_never_exposed(world):
    _set(world, "Ana", world.a, show_expenses="todos", show_income=True)
    body = world.c["Caio"].get(f"/api/groups/{world.a}").json()
    assert body["my_privacy"] == {"show_expenses": "grupo", "show_income": False}
    assert all(set(m) == {"id", "name", "role", "has_login"} for m in body["members"])
    assert "todos" not in world.c["Caio"].get(f"/api/groups/{world.a}").text
    for response in (
        world.c["Caio"].get("/api/groups"),
        world.c["Caio"].get("/api/people"),
    ):
        assert "show_" not in response.text


def test_pending_list_skips_others_personal_but_unfiltered_has_it(world):
    personal = _buy(world.c["Ana"], world.pix)
    shared = _buy(world.c["Ana"], world.pix, group_id=world.a)
    mine = _buy(world.c["Caio"], _pix(world.c["Caio"]))
    _set(world, "Ana", world.a, show_expenses="todos")
    caio = world.c["Caio"]
    pending = _ids(caio, "?status=pendente")
    assert personal["id"] not in pending
    assert set(pending) == {shared["id"], mine["id"]}
    assert personal["id"] in _ids(caio)
    # Conferido continua aparecendo para leitura.
    world.c["Ana"].patch(f"/api/purchases/{personal['id']}", json={"status": "conferido"})
    assert personal["id"] in _ids(caio, "?status=conferido")
    # Para a dona, o pendente dela aparece normalmente.
    other = _buy(world.c["Ana"], world.pix)
    assert other["id"] in _ids(world.c["Ana"], "?status=pendente")


def test_shown_personal_expense_stays_out_of_my_cash_month(world):
    personal = _buy(world.c["Ana"], world.pix)
    shared = _buy(world.c["Ana"], world.pix, group_id=world.a, total_cents=4000)
    mine = _buy(world.c["Caio"], _pix(world.c["Caio"]), total_cents=1000)
    _set(world, "Ana", world.a, show_expenses="todos")
    month = world.c["Caio"].get("/api/months/2026/3/cash").json()
    assert {i["purchase_id"] for i in month["items"]} == {shared["id"], mine["id"]}
    assert month["total_cents"] == 5000
    # Para a Ana, o gasto pessoal dela continua no total.
    month = world.c["Ana"].get("/api/months/2026/3/cash").json()
    assert personal["id"] in {i["purchase_id"] for i in month["items"]}
