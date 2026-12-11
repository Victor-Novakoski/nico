"""Saldo do grupo e acertos pela API (decisão 013). Dados inventados."""

import threading
import uuid
from datetime import timedelta
from types import SimpleNamespace

import psycopg
import pytest
from test_api_groups import _create, _join, _login, _make_user

from nico.dates import today_sp


@pytest.fixture
def world(client, db_url):
    """Ana (dona) e Bia no grupo; Lia sem login no grupo; Caio de fora."""
    from nico.app import app

    ids = {n: _make_user(db_url, n) for n in ("Ana", "Bia", "Caio")}
    c = {n: _login(app, n) for n in ids}
    group = _create(c["Ana"])
    _join(db_url, group, ids["Bia"])
    lia = c["Ana"].post(f"/api/groups/{group}/people", json={"name": "Lia"}).json()["id"]
    ids["Lia"] = lia
    return SimpleNamespace(db=db_url, ids=ids, c=c, group=group, app=app)


def _spend(w, payer, total, shares):
    """Compra do grupo paga pelo meio de `payer`, direto no banco."""
    with psycopg.connect(w.db) as conn:
        method = conn.execute(
            "insert into payment_method (name, owner_person_id, kind) values ('Pix', %s, 'pix')"
            " returning id",
            (w.ids[payer],),
        ).fetchone()[0]
        purchase = uuid.uuid4()
        conn.execute(
            "insert into purchase (id, description, total_cents, purchase_date, payment_method_id,"
            " created_by_person_id, group_id) values (%s, 'Mercado', %s, '2026-03-05', %s, %s, %s)",
            (purchase, total, method, w.ids[payer], w.group),
        )
        for name, weight in shares.items():
            conn.execute(
                "insert into purchase_share (purchase_id, person_id, weight) values (%s, %s, %s)",
                (purchase, w.ids[name], weight),
            )


def _balance(w, who="Ana"):
    r = w.c[who].get(f"/api/groups/{w.group}/balance")
    assert r.status_code == 200, r.text
    return r.json()


def _pay(w, who, to, cents, **extra):
    body = {"to_person_id": w.ids[to], "amount_cents": cents, **extra}
    return w.c[who].post(f"/api/groups/{w.group}/settlements", json=body)


def _by_name(data):
    return {m["name"]: m["balance_cents"] for m in data["members"]}


@pytest.fixture
def owed(world):
    """Bia deve 5000 à Ana."""
    _spend(world, "Ana", 10000, {"Ana": 1, "Bia": 1})
    return world


def test_balance_shows_balances_and_transfer(owed):
    data = _balance(owed, "Bia")
    assert _by_name(data) == {"Ana": 5000, "Bia": -5000, "Lia": 0}
    assert data["transfers"] == [
        {
            "from_person_id": owed.ids["Bia"],
            "from_name": "Bia",
            "to_person_id": owed.ids["Ana"],
            "to_name": "Ana",
            "amount_cents": 5000,
        }
    ]
    assert data["settlements"] == []


def test_partial_then_total_settlement_zeroes(owed):
    first = _pay(owed, "Bia", "Ana", 2000, paid_on="2026-03-06")
    assert first.status_code == 201, first.text
    assert first.json()["amount_cents"] == 2000
    assert first.json()["can_delete"] is True
    assert _by_name(_balance(owed))["Bia"] == -3000
    assert _pay(owed, "Bia", "Ana", 3000).status_code == 201
    data = _balance(owed)
    assert set(_by_name(data).values()) == {0}
    assert data["transfers"] == []
    assert [s["amount_cents"] for s in data["settlements"]] == [3000, 2000]


def test_amount_above_debt_or_credit_is_422(owed):
    r = _pay(owed, "Bia", "Ana", 5001)
    assert r.status_code == 422
    assert "R$ " in r.json()["detail"]
    assert _pay(owed, "Ana", "Bia", 100).status_code == 422  # Ana não deve nada


def test_settle_without_debt_is_422(world):
    assert _pay(world, "Bia", "Ana", 100).status_code == 422


def test_non_member_and_same_person_are_422(owed):
    assert _pay(owed, "Bia", "Caio", 100).status_code == 422
    assert _pay(owed, "Bia", "Bia", 100).status_code == 422


@pytest.mark.parametrize("cents", [0, -5, 1.5, "100", 2**63])
def test_invalid_amount_is_422(owed, cents):
    assert _pay(owed, "Bia", "Ana", cents).status_code == 422


def test_extra_field_is_422(owed):
    assert _pay(owed, "Bia", "Ana", 100, created_by_person_id=owed.ids["Ana"]).status_code == 422


def test_future_date_is_422_and_default_is_today(owed):
    future = (today_sp() + timedelta(days=1)).isoformat()
    assert _pay(owed, "Bia", "Ana", 100, paid_on=future).status_code == 422
    r = _pay(owed, "Bia", "Ana", 100)
    assert r.json()["paid_on"] == today_sp().isoformat()


def test_foreign_group_is_404_on_all_routes(owed):
    base = f"/api/groups/{owed.group}"
    assert owed.c["Caio"].get(f"{base}/balance").status_code == 404
    body = {"to_person_id": owed.ids["Ana"], "amount_cents": 100}
    assert owed.c["Caio"].post(f"{base}/settlements", json=body).status_code == 404
    assert owed.c["Caio"].delete(f"{base}/settlements/{uuid.uuid4()}").status_code == 404


def test_receiver_records_payment_of_member_without_login(world):
    _spend(world, "Ana", 9000, {"Ana": 1, "Lia": 1})
    r = _pay(world, "Ana", "Ana", 1000, from_person_id=world.ids["Lia"])
    assert r.status_code == 201, r.text
    assert r.json()["from_name"] == "Lia"
    assert _by_name(_balance(world))["Lia"] == -3500


def test_cannot_record_for_person_with_login_or_third_party(owed):
    _spend(owed, "Ana", 9000, {"Ana": 1, "Lia": 1})
    # Bia tem login: Ana não registra em nome dela.
    r = _pay(owed, "Ana", "Ana", 100, from_person_id=owed.ids["Bia"])
    assert r.status_code == 403
    # Lia não tem login, mas quem recebe seria Bia, não o usuário.
    r = _pay(owed, "Ana", "Bia", 100, from_person_id=owed.ids["Lia"])
    assert r.status_code == 403
    # Pessoa de fora do grupo.
    r = _pay(owed, "Ana", "Ana", 100, from_person_id=owed.ids["Caio"])
    assert r.status_code == 403


def test_undo_only_by_who_recorded(owed):
    sid = _pay(owed, "Bia", "Ana", 2000).json()["id"]
    url = f"/api/groups/{owed.group}/settlements/{sid}"
    assert owed.c["Ana"].delete(url).status_code == 403
    me_view = [s for s in _balance(owed, "Ana")["settlements"] if s["id"] == sid]
    assert me_view[0]["can_delete"] is False
    assert owed.c["Bia"].delete(url).status_code == 204
    assert _by_name(_balance(owed))["Bia"] == -5000
    assert owed.c["Bia"].delete(url).status_code == 404


def test_settlement_of_another_group_by_id_is_404(owed):
    sid = _pay(owed, "Bia", "Ana", 2000).json()["id"]
    other = _create(owed.c["Bia"], "Outro")
    assert owed.c["Bia"].delete(f"/api/groups/{other}/settlements/{sid}").status_code == 404
    assert _by_name(_balance(owed))["Bia"] == -3000


def test_left_member_gets_404_and_can_delete_false(owed):
    sid = _pay(owed, "Bia", "Ana", 5000).json()["id"]
    assert owed.c["Bia"].delete(f"/api/groups/{owed.group}/members/me").status_code == 204
    assert owed.c["Bia"].delete(f"/api/groups/{owed.group}/settlements/{sid}").status_code == 404
    r = owed.c["Ana"].get(f"/api/groups/{owed.group}/balance").json()
    assert [s["can_delete"] for s in r["settlements"]] == [False]


def test_undo_409_when_other_person_left(owed):
    sid = _pay(owed, "Bia", "Ana", 5000).json()["id"]
    with psycopg.connect(owed.db) as conn:
        conn.execute(
            "delete from group_member where group_id = %s and person_id = %s",
            (owed.group, owed.ids["Ana"]),
        )
    r = owed.c["Bia"].delete(f"/api/groups/{owed.group}/settlements/{sid}")
    assert r.status_code == 409


def test_concurrent_total_settlements_only_one_wins(owed):
    results: list[int] = []

    def go():
        results.append(_pay(owed, "Bia", "Ana", 5000).status_code)

    threads = [threading.Thread(target=go) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [201, 422]
    assert _by_name(_balance(owed))["Bia"] == 0


def test_leave_group_after_settling(owed):
    url = f"/api/groups/{owed.group}/members/me"
    assert owed.c["Bia"].delete(url).status_code == 409
    assert _pay(owed, "Bia", "Ana", 5000).status_code == 201
    assert owed.c["Bia"].delete(url).status_code == 204


def test_ex_member_with_balance_still_listed(owed):
    with psycopg.connect(owed.db) as conn:
        conn.execute(
            "delete from group_member where group_id = %s and person_id = %s",
            (owed.group, owed.ids["Bia"]),
        )
    data = _balance(owed)
    assert _by_name(data) == {"Ana": 5000, "Bia": -5000, "Lia": 0}
    assert set(data["members"][0]) == {"person_id", "name", "balance_cents"}
