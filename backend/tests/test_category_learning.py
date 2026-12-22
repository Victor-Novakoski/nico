"""Sugerir categoria no rascunho e aprender ao conferir (#99). Tudo inventado."""

from test_api_bill_payments import add_member, second_client
from test_api_bills import make_group, make_method
from test_api_income_month import buy
from test_api_month_categories import category

URL = "/api/drafts/parse"


def draft(client, text="40 posto") -> dict:
    response = client.post(URL, json={"text": text})
    assert response.status_code == 200, response.text
    return response.json()["drafts"][0]


def test_checked_purchase_teaches_next_draft(logged_client):
    pix = make_method(logged_client, "pix")
    fuel = category(logged_client, "Combustível")
    assert draft(logged_client)["category_id"] is None
    buy(logged_client, pix, description="posto", status="conferido", category_id=fuel)
    suggested = draft(logged_client)
    assert suggested["category_id"] == fuel
    assert suggested["sources"]["category_id"] == "historico"


def test_pending_purchase_does_not_learn(logged_client):
    pix = make_method(logged_client, "pix")
    fuel = category(logged_client, "Combustível")
    buy(logged_client, pix, description="posto", status="pendente", category_id=fuel)
    assert draft(logged_client)["category_id"] is None


def test_checking_later_by_patch_learns(logged_client):
    pix = make_method(logged_client, "pix")
    fuel = category(logged_client, "Combustível")
    created = buy(logged_client, pix, description="posto", category_id=fuel)
    assert draft(logged_client)["category_id"] is None
    done = logged_client.patch(f"/api/purchases/{created['id']}", json={"status": "conferido"})
    assert done.status_code == 200, done.text
    assert draft(logged_client)["category_id"] == fuel


def test_latest_choice_wins(logged_client):
    pix = make_method(logged_client, "pix")
    fuel = category(logged_client, "Combustível")
    car = category(logged_client, "Carro")
    buy(logged_client, pix, description="posto", status="conferido", category_id=fuel)
    buy(logged_client, pix, description="posto", status="conferido", category_id=car)
    assert draft(logged_client)["category_id"] == car


def test_no_category_means_no_learning(logged_client):
    pix = make_method(logged_client, "pix")
    buy(logged_client, pix, description="posto", status="conferido")
    assert draft(logged_client)["category_id"] is None


def test_personal_rule_is_private(logged_client, db_url):
    pix = make_method(logged_client, "pix")
    fuel = category(logged_client, "Combustível")
    buy(logged_client, pix, description="posto", status="conferido", category_id=fuel)
    other = second_client(logged_client, db_url, "ana")
    assert draft(other)["category_id"] is None


def test_group_rule_reaches_members_only(logged_client, db_url):
    group = make_group(db_url, logged_client)
    ana = second_client(logged_client, db_url, "ana")
    outsider = second_client(logged_client, db_url, "beto")
    add_member(db_url, group, ana.person)
    pix = make_method(logged_client, "pix")
    fuel = category(logged_client, "Combustível", group=group)
    buy(
        logged_client,
        pix,
        description="posto",
        status="conferido",
        category_id=fuel,
        group_id=group,
    )
    assert draft(ana)["category_id"] == fuel
    assert draft(logged_client)["category_id"] == fuel
    assert draft(outsider)["category_id"] is None
