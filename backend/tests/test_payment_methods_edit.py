"""Editar um meio já cadastrado e o que acontece com as faturas dele."""

from uuid import uuid4

import psycopg
import pytest

URL = "/api/payment-methods"


def owner_id(client) -> str:
    return client.get("/api/me").json()["person_id"]


@pytest.fixture
def card(logged_client):
    body = {"name": "Cartão Azul", "kind": "credito", "closing_day": 12, "due_day": 6}
    response = logged_client.post(URL, json={**body, "owner_id": owner_id(logged_client)})
    return response.json()


def buy(client, card, **fields):
    body = {
        "id": str(uuid4()),
        "payment_method_id": card["id"],
        "description": "livro",
        "total_cents": 20001,
        "purchase_date": "2026-12-23",
        "installments": 2,
        **fields,
    }
    response = client.post("/api/purchases", json=body)
    assert response.status_code == 201, response.text
    return body["id"]


def invoice(client, card, year, month):
    return client.get(f"{URL}/{card['id']}/invoices/{year}/{month}").json()


def edit(client, card, **body):
    return client.patch(f"{URL}/{card['id']}", json=body)


def test_requires_login(client):
    assert client.patch(f"{URL}/{uuid4()}", json={"name": "X"}).status_code == 401


def test_rename_keeps_the_rest(logged_client, card):
    response = edit(logged_client, card, name="  Cartão Verde ")
    assert response.status_code == 200
    assert response.json() == {**card, "name": "Cartão Verde"}
    assert logged_client.get(URL).json() == [response.json()]


def test_fixing_swapped_days_rebuilds_the_invoices(logged_client, card):
    purchase = buy(logged_client, card)
    assert invoice(logged_client, card, 2027, 2)["total_cents"] == 10001
    assert edit(logged_client, card, closing_day=6, due_day=12, invoices="refazer").is_success

    january = invoice(logged_client, card, 2027, 1)
    assert (january["closing_date"], january["due_date"]) == ("2027-01-06", "2027-01-12")
    assert [(i["purchase_id"], i["amount_cents"]) for i in january["items"]] == [(purchase, 10001)]
    february = invoice(logged_client, card, 2027, 2)
    assert (february["due_date"], february["total_cents"]) == ("2027-02-12", 10000)
    assert not invoice(logged_client, card, 2027, 3)["exists"]


def test_purchase_already_in_progress_keeps_its_installment_number(logged_client, card):
    buy(logged_client, card, installments=5, first_installment=4, total_cents=10000)
    edit(logged_client, card, closing_day=6, due_day=12, invoices="refazer")
    numbers = [
        i["installment_number"]
        for month in (1, 2)
        for i in invoice(logged_client, card, 2027, month)["items"]
    ]
    assert numbers == [4, 5]


def test_by_default_saved_invoices_stay(logged_client, card):
    buy(logged_client, card)
    before = invoice(logged_client, card, 2027, 2)
    assert edit(logged_client, card, closing_day=6, due_day=12).is_success
    after = invoice(logged_client, card, 2027, 2)
    for key in ("closing_date", "due_date", "items"):
        assert after[key] == before[key]
    buy(logged_client, card, installments=1, total_cents=500)
    assert invoice(logged_client, card, 2027, 1)["total_cents"] == 500  # compra nova, dias novos


def test_other_cards_are_not_touched(logged_client, card):
    other = logged_client.post(
        URL,
        json={
            "name": "Cartão Verde",
            "owner_id": owner_id(logged_client),
            "kind": "credito",
            "closing_day": 12,
            "due_day": 6,
        },
    ).json()
    buy(logged_client, other)
    before = invoice(logged_client, other, 2027, 2)
    edit(logged_client, card, closing_day=6, due_day=12, invoices="refazer")
    assert invoice(logged_client, other, 2027, 2) == before


def test_cash_has_no_days(logged_client):
    pix = logged_client.post(
        URL, json={"name": "Pix", "owner_id": owner_id(logged_client), "kind": "pix"}
    ).json()
    assert edit(logged_client, pix, closing_day=5).status_code == 422
    assert edit(logged_client, pix, name="Pix da casa").json()["name"] == "Pix da casa"


@pytest.mark.parametrize("body", [{"name": " "}, {"closing_day": 0}, {"due_day": 32}])
def test_invalid_values(logged_client, card, body):
    assert edit(logged_client, card, **body).status_code == 422


def test_someone_elses_card_is_not_found(logged_client, db_url):
    with psycopg.connect(db_url) as conn:
        method = conn.execute(
            "with p as (insert into person (name) values ('Beltrano') returning id)"
            " insert into payment_method (owner_person_id, name, kind)"
            " select id, 'Pix', 'pix' from p returning id"
        ).fetchone()[0]
    response = logged_client.patch(f"{URL}/{method}", json={"name": "Meu"})
    assert response.status_code == 404
