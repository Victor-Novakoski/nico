"""Gastos do grupo no mês com quem pagou (decisão 013). Dados inventados."""

import uuid
from types import SimpleNamespace

import psycopg
import pytest
from fastapi.testclient import TestClient
from test_api_groups import _create, _join, _login, _make_user

from nico.routes.groups import group_balances


@pytest.fixture
def world(client, db_url):
    """Ana (dona) e Bia no grupo; Caio de fora."""
    from nico.app import app

    ids = {n: _make_user(db_url, n) for n in ("Ana", "Bia", "Caio")}
    c = {n: _login(app, n) for n in ids}
    group = _create(c["Ana"])
    _join(db_url, group, ids["Bia"])
    return SimpleNamespace(db=db_url, ids=ids, c=c, group=group, app=app)


def _method(w, owner, name="Pix da Ana"):
    with psycopg.connect(w.db) as conn:
        return conn.execute(
            "insert into payment_method (name, owner_person_id, kind) values (%s, %s, 'pix')"
            " returning id",
            (name, w.ids[owner]),
        ).fetchone()[0]


def _buy(w, payer, day, shares, *, group="own", desc="Mercado", created_at=None, method=None):
    group_id = w.group if group == "own" else group
    with psycopg.connect(w.db) as conn:
        method = method or _method(w, payer)
        pid = uuid.uuid4()
        conn.execute(
            "insert into purchase (id, description, total_cents, purchase_date, payment_method_id,"
            " created_by_person_id, group_id, created_at)"
            " values (%s, %s, 10000, %s, %s, %s, %s, coalesce(%s, now()))",
            (pid, desc, day, method, w.ids[payer], group_id, created_at),
        )
        for name, weight in shares.items():
            conn.execute(
                "insert into purchase_share (purchase_id, person_id, weight) values (%s, %s, %s)",
                (pid, w.ids[name], weight),
            )
    return str(pid)


def _get(w, who="Ana", year=2026, month=3, group=None):
    return w.c[who].get(f"/api/groups/{group or w.group}/purchases/{year}/{month}")


def test_item_has_exact_keys_and_payer(world):
    pid = _buy(world, "Ana", "2026-03-05", {"Bia": 2, "Ana": 1})
    r = _get(world, "Bia")
    assert r.status_code == 200, r.text
    (item,) = r.json()
    assert set(item) == {
        "id",
        "description",
        "purchase_date",
        "total_cents",
        "installments",
        "first_installment",
        "status",
        "paid_by",
        "shares",
    }
    assert item["id"] == pid
    assert item["paid_by"] == {"person_id": world.ids["Ana"], "name": "Ana"}
    assert item["shares"] == [
        {"person_id": world.ids["Ana"], "name": "Ana", "weight": 1},
        {"person_id": world.ids["Bia"], "name": "Bia", "weight": 2},
    ]
    assert (item["total_cents"], item["installments"], item["status"]) == (10000, 1, "pendente")
    assert item["first_installment"] == 1


def test_payment_method_never_leaves(world):
    method = _method(world, "Ana", "Cartão secreto")
    _buy(world, "Ana", "2026-03-05", {"Ana": 1}, method=method)
    text = _get(world).text
    assert str(method) not in text
    assert "Cartão secreto" not in text
    assert "payment_method" not in text


def test_order_newest_first_and_month_boundaries(world):
    _buy(world, "Ana", "2026-02-28", {"Ana": 1}, desc="fev")
    _buy(world, "Ana", "2026-03-01", {"Ana": 1}, desc="primeiro")
    _buy(world, "Ana", "2026-03-31", {"Ana": 1}, desc="ultimo")
    _buy(world, "Ana", "2026-04-01", {"Ana": 1}, desc="abr")
    _buy(world, "Ana", "2026-03-31", {"Ana": 1}, desc="ultimo-antes", created_at="2026-01-01")
    got = [i["description"] for i in _get(world).json()]
    assert got == ["ultimo", "ultimo-antes", "primeiro"]


def test_december_and_empty_month(world):
    _buy(world, "Ana", "2026-12-31", {"Ana": 1}, desc="dez")
    _buy(world, "Ana", "2027-01-01", {"Ana": 1}, desc="jan")
    assert [i["description"] for i in _get(world, month=12).json()] == ["dez"]
    assert _get(world, month=5).json() == []


def test_personal_and_other_group_not_listed(world):
    with psycopg.connect(world.db) as conn:
        other = conn.execute(
            "insert into expense_group (name, created_by_person_id) values ('Outro', %s)"
            " returning id",
            (world.ids["Ana"],),
        ).fetchone()[0]
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'dono')",
            (other, world.ids["Ana"]),
        )
    _buy(world, "Ana", "2026-03-05", {"Ana": 1}, desc="pessoal", group=None)
    _buy(world, "Ana", "2026-03-05", {"Ana": 1}, desc="outro", group=other)
    _buy(world, "Ana", "2026-03-05", {"Ana": 1}, desc="do grupo")
    assert [i["description"] for i in _get(world).json()] == ["do grupo"]


def test_member_personal_with_show_expenses_todos_not_listed(world):
    with psycopg.connect(world.db) as conn:
        conn.execute(
            "update group_member set show_expenses = 'todos'"
            " where group_id = %s and person_id = %s",
            (world.group, world.ids["Bia"]),
        )
    _buy(world, "Bia", "2026-03-05", {"Bia": 1}, desc="pessoal da Bia", group=None)
    assert _get(world, "Ana").json() == []


def test_non_member_and_unknown_group_404(world):
    _buy(world, "Ana", "2026-03-05", {"Ana": 1})
    assert _get(world, "Caio").status_code == 404
    assert _get(world, group=uuid.uuid4()).status_code == 404


@pytest.mark.parametrize("year,month", [(2026, 0), (2026, 13), (1999, 3), (2101, 3)])
def test_invalid_month_or_year_422(world, year, month):
    assert _get(world, year=year, month=month).status_code == 422


def test_no_login_401(world):
    anon = TestClient(world.app, base_url="https://testserver")
    assert anon.get(f"/api/groups/{world.group}/purchases/2026/3").status_code == 401


def test_former_member_still_appears_by_name(world):
    _buy(world, "Bia", "2026-03-05", {"Ana": 1, "Bia": 1})
    with psycopg.connect(world.db) as conn:
        conn.execute(
            "delete from group_member where group_id = %s and person_id = %s",
            (world.group, world.ids["Bia"]),
        )
    (item,) = _get(world, "Ana").json()
    assert item["paid_by"]["name"] == "Bia"
    assert [s["name"] for s in item["shares"]] == ["Ana", "Bia"]


def test_purchase_in_progress_counts_only_what_is_left(world):
    with psycopg.connect(world.db) as conn:
        method = conn.execute(
            "insert into payment_method (name, owner_person_id, kind, closing_day, due_day)"
            " values ('Cartão Azul', %s, 'credito', 10, 17) returning id",
            (world.ids["Ana"],),
        ).fetchone()[0]
    response = world.c["Ana"].post(
        "/api/purchases",
        json={
            "id": str(uuid.uuid4()),
            "payment_method_id": str(method),
            "group_id": str(world.group),
            "description": "Sofá",
            "total_cents": 5000,
            "amount_is": "parcela",
            "installments": 10,
            "first_installment": 3,
            "purchase_date": "2026-03-05",
        },
    )
    assert response.status_code == 201, response.text
    (item,) = _get(world, "Bia").json()
    assert (item["total_cents"], item["installments"], item["first_installment"]) == (40000, 10, 3)
    with psycopg.connect(world.db) as conn:
        balances = group_balances(conn, world.group)
    assert balances == {world.ids["Ana"]: 20000, world.ids["Bia"]: -20000}
