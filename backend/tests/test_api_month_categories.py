"""Resumo do mês por categoria (#103). Pessoas, nomes e valores inventados."""

import uuid

from test_api_bill_payments import add_member, second_client
from test_api_bills import make_group, make_method, person_id
from test_api_income_month import buy


def url(year=2026, month=3, extra="") -> str:
    return f"/api/months/{year}/{month}/categories{extra}"


def get(client, **kw) -> dict:
    response = client.get(url(**kw))
    assert response.status_code == 200, response.text
    return response.json()


def category(client, name, parent=None, group=None) -> str:
    body = {"name": name, "parent_id": parent, "group_id": group}
    response = client.post("/api/categories", json=body)
    assert response.status_code == 201, response.text
    return response.json()["id"]


def check_sum(body) -> None:
    assert (
        sum(c["total_cents"] for c in body["categories"]) + body["uncategorized_cents"]
        == body["total_cents"]
    )
    for c in body["categories"]:
        assert sum(s["total_cents"] for s in c["subcategories"]) <= c["total_cents"]


def test_requires_login(client):
    assert client.get(url()).status_code == 401


def test_empty_month(logged_client):
    assert get(logged_client) == {"total_cents": 0, "categories": [], "uncategorized_cents": 0}


def test_cash_in_month_and_uncategorized(logged_client):
    pix = make_method(logged_client, "pix")
    food = category(logged_client, "Alimentação")
    buy(logged_client, pix, total_cents=4000, category_id=food)
    buy(logged_client, pix, total_cents=1500)
    buy(logged_client, pix, total_cents=9000, purchase_date="2026-04-02", category_id=food)
    body = get(logged_client)
    assert body["total_cents"] == 5500
    assert body["uncategorized_cents"] == 1500
    assert body["categories"] == [
        {"id": food, "name": "Alimentação", "total_cents": 4000, "subcategories": []}
    ]
    check_sum(body)


def test_installments_each_month_has_its_part(logged_client):
    card = make_method(logged_client)  # fecha dia 10
    home = category(logged_client, "Casa")
    buy(logged_client, card, total_cents=30001, installments=3, category_id=home)
    # compra em 5/03 (antes do fechamento): parcelas nas faturas de março, abril e maio
    parts = []
    for month in (3, 4, 5):
        body = get(logged_client, month=month)
        assert len(body["categories"]) == 1
        parts.append(body["total_cents"])
        assert body["categories"][0]["total_cents"] == body["total_cents"]
        check_sum(body)
    assert sorted(parts) == [10000, 10000, 10001]
    assert get(logged_client, month=6)["categories"] == []


def test_subcategory_adds_to_parent(logged_client):
    pix = make_method(logged_client, "pix")
    transport = category(logged_client, "Transporte")
    fuel = category(logged_client, "Combustível", parent=transport)
    bus = category(logged_client, "Ônibus", parent=transport)
    buy(logged_client, pix, total_cents=1000, category_id=transport)
    buy(logged_client, pix, total_cents=7000, category_id=fuel)
    buy(logged_client, pix, total_cents=2000, category_id=bus)
    body = get(logged_client)
    (root,) = body["categories"]
    assert root["total_cents"] == 10000
    assert [(s["name"], s["total_cents"]) for s in root["subcategories"]] == [
        ("Combustível", 7000),
        ("Ônibus", 2000),
    ]
    assert body["total_cents"] == 10000
    check_sum(body)


def test_ordered_by_total_then_name(logged_client):
    pix = make_method(logged_client, "pix")
    for name, cents in (("Lazer", 500), ("Casa", 500), ("Saúde", 900)):
        buy(logged_client, pix, total_cents=cents, category_id=category(logged_client, name))
    names = [c["name"] for c in get(logged_client)["categories"]]
    assert names == ["Saúde", "Casa", "Lazer"]


def test_person_id_splits_by_shares(logged_client, db_url):
    group = make_group(db_url, logged_client)
    ana = second_client(logged_client, db_url, "ana")
    add_member(db_url, group, ana.person)
    pix = make_method(logged_client, "pix")
    home = category(logged_client, "Casa", group=group)
    me = person_id(logged_client)
    buy(
        logged_client,
        pix,
        total_cents=10001,
        group_id=group,
        category_id=home,
        shares=[{"person_id": me, "weight": 1}, {"person_id": ana.person, "weight": 1}],
    )
    full = get(logged_client)
    assert full["total_cents"] == 10001
    mine = logged_client.get(url(extra=f"?person_id={me}")).json()
    hers = logged_client.get(url(extra=f"?person_id={ana.person}")).json()
    assert mine["total_cents"] + hers["total_cents"] == 10001
    assert {mine["total_cents"], hers["total_cents"]} == {5000, 5001}
    assert hers["categories"][0]["total_cents"] == hers["total_cents"]
    check_sum(mine)
    check_sum(hers)


def test_person_id_not_visible_is_404(logged_client, db_url):
    stranger = second_client(logged_client, db_url, "beto")
    response = logged_client.get(url(extra=f"?person_id={stranger.person}"))
    assert response.status_code == 404
    assert logged_client.get(url(extra=f"?person_id={uuid.uuid4()}")).status_code == 404


def test_other_person_spending_is_isolated(logged_client, db_url):
    other = second_client(logged_client, db_url, "ciclano")
    other_pix = make_method(other, "pix")
    buy(other, other_pix, total_cents=7777, category_id=category(other, "Lazer"))
    mine = make_method(logged_client, "pix")
    buy(logged_client, mine, total_cents=1200)
    body = get(logged_client)
    assert body["total_cents"] == 1200
    assert body["categories"] == []
    assert body["uncategorized_cents"] == 1200


def test_total_matches_month_summary(logged_client):
    card = make_method(logged_client)
    pix = make_method(logged_client, "pix")
    food = category(logged_client, "Alimentação")
    sub = category(logged_client, "Padaria", parent=food)
    buy(logged_client, card, total_cents=30001, installments=3, category_id=sub)
    buy(logged_client, pix, total_cents=4000, category_id=food)
    buy(logged_client, pix, total_cents=1500)
    for month in (3, 4, 5):
        body = get(logged_client, month=month)
        summary = logged_client.get(f"/api/months/2026/{month}/summary").json()
        assert body["total_cents"] == summary["total_cents"]
        check_sum(body)
