"""Resumo do mês inteiro (#129). Pessoas, nomes e valores inventados."""

from datetime import date

from test_api_bill_payments import add_member, second_client
from test_api_bills import make_group, make_method, person_id
from test_api_bills import post as post_bill
from test_api_income_month import add_income, buy, month, show_income

URL = "/api/months/2026/3/summary"


def summary(client, url=URL) -> dict:
    response = client.get(url)
    assert response.status_code == 200, response.text
    return response.json()


def named_card(client, name, closing=10, due=17) -> str:
    response = client.post(
        "/api/payment-methods",
        json={
            "name": name,
            "owner_id": person_id(client),
            "kind": "credito",
            "closing_day": closing,
            "due_day": due,
        },
    )
    assert response.status_code == 201
    return response.json()["id"]


def pay(client, bill, cents, mon=3) -> None:
    response = client.put(
        f"/api/bills/{bill}/payments/2026/{mon}",
        json={"amount_cents": cents, "paid_on": "2026-03-09"},
    )
    assert response.status_code == 201, response.text


def freeze(monkeypatch, today) -> None:
    monkeypatch.setattr("nico.routes.month.dates.today_sp", lambda: today)


def test_requires_login(client):
    assert client.get(URL).status_code == 401


def test_invalid_path_is_422(logged_client):
    assert logged_client.get("/api/months/1999/3/summary").status_code == 422
    assert logged_client.get("/api/months/2026/13/summary").status_code == 422
    assert logged_client.get("/api/months/2026/0/summary").status_code == 422


def test_empty_month(logged_client, monkeypatch):
    freeze(monkeypatch, date(2026, 3, 20))
    body = summary(logged_client)
    assert body["year"] == 2026
    assert body["month"] == 3
    assert body["total_cents"] == 0
    assert body["estimated"] is False
    assert body["by_source"] == {"cards": 0, "bills": 0, "cash": 0}
    assert body["cards"] == []
    assert body["bills"] == {"paid_count": 0, "count": 0, "total_cents": 0}
    assert body["income"]["received_cents"] == 0
    assert body["income"]["expected_cents"] == 0
    assert body["income"]["leftover_cents"] == 0
    assert body["income"]["people"] == []
    assert body["income"]["groups"] == []


def test_full_scenario_exact_totals(logged_client, monkeypatch):
    client = logged_client
    freeze(monkeypatch, date(2026, 3, 20))
    blue = named_card(client, "Cartão Azul", closing=10, due=17)
    green = named_card(client, "Cartão Verde", closing=20, due=28)
    pix = make_method(client, "pix")
    buy(client, blue, total_cents=30000)
    buy(client, green, total_cents=20000)
    buy(client, pix, total_cents=4000, description="Feira")
    luz = post_bill(client, pix, name="Luz", amount_cents=6000).json()["id"]
    pay(client, luz, 6500)
    post_bill(client, blue, name="Streaming", amount_cents=9990)
    post_bill(client, pix, name="Água", amount_cents=None)
    body = summary(client)
    assert body["by_source"] == {"cards": 30000 + 20000 + 9990, "bills": 6500, "cash": 4000}
    assert body["total_cents"] == 59990 + 6500 + 4000
    assert sum(body["by_source"].values()) == body["total_cents"]
    assert body["estimated"] is True
    # Valor cheio das contas do mês: Luz paga (6500), Streaming (9990), Água sem histórico (0).
    assert body["bills"] == {"paid_count": 1, "count": 3, "total_cents": 6500 + 9990}
    assert body["total_cents"] == month(client)["spending_cents"]
    assert body["income"]["leftover_cents"] == -body["total_cents"]
    by_name = {c["name"]: c for c in body["cards"]}
    assert list(by_name) == ["Cartão Azul", "Cartão Verde"]
    assert by_name["Cartão Azul"]["total_cents"] == 30000
    assert by_name["Cartão Verde"]["total_cents"] == 20000
    assert by_name["Cartão Verde"]["due_date"] == "2026-03-28"
    assert by_name["Cartão Azul"]["closing_date"] == "2026-03-10"
    assert by_name["Cartão Azul"]["due_date"] == "2026-03-17"


def test_bill_on_credit_stays_in_cards_before_and_after_paid(logged_client, monkeypatch):
    client = logged_client
    freeze(monkeypatch, date(2026, 3, 20))
    card = named_card(client, "Cartão Azul")
    bill = post_bill(client, card, name="Streaming", amount_cents=9990).json()["id"]
    before = summary(client)
    assert before["by_source"] == {"cards": 9990, "bills": 0, "cash": 0}
    pay(client, bill, 9990)
    after = summary(client)
    assert after["by_source"] == {"cards": 9990, "bills": 0, "cash": 0}
    assert after["bills"]["paid_count"] == 1
    assert after["total_cents"] == month(client)["spending_cents"] == 9990


def test_bill_on_pix_to_pay_and_paid_never_cash(logged_client, monkeypatch):
    client = logged_client
    freeze(monkeypatch, date(2026, 3, 20))
    pix = make_method(client, "pix")
    bill = post_bill(client, pix, name="Luz", amount_cents=6000).json()["id"]
    assert summary(client)["by_source"] == {"cards": 0, "bills": 6000, "cash": 0}
    pay(client, bill, 6500)
    assert summary(client)["by_source"] == {"cards": 0, "bills": 6500, "cash": 0}


def test_group_split_counts_my_part_but_invoice_is_full(logged_client, db_url, monkeypatch):
    client = logged_client
    freeze(monkeypatch, date(2026, 3, 20))
    group = make_group(db_url, client)
    ana = second_client(client, db_url, "ana")
    add_member(db_url, group, ana.person)
    card = named_card(client, "Cartão Azul")
    pix = make_method(client, "pix")
    buy(client, card, group_id=group, total_cents=10000)
    buy(client, pix, group_id=group, total_cents=9000)
    body = summary(client)
    assert body["by_source"] == {"cards": 5000, "bills": 0, "cash": 4500}
    assert body["total_cents"] == 9500
    assert body["cards"][0]["total_cents"] == 10000


def test_other_person_does_not_see_my_cards_or_hidden_income(logged_client, db_url, monkeypatch):
    client = logged_client
    freeze(monkeypatch, date(2026, 3, 20))
    group = make_group(db_url, client)
    ana = second_client(client, db_url, "ana")
    add_member(db_url, group, ana.person)
    named_card(client, "Cartão Azul")
    add_income(db_url, person_id(client), 400000)
    show_income(db_url, group, person_id(client), False)
    body = summary(ana)
    assert body["cards"] == []
    assert body["by_source"] == {"cards": 0, "bills": 0, "cash": 0}
    mine = next(p for p in body["income"]["people"] if p["person_id"] == person_id(client))
    assert mine["shared"] is False
    assert mine["total_cents"] is None
    assert all(g["total_cents"] is None for g in body["income"]["groups"])
    assert summary(client)["income"]["expected_cents"] == 400000


def test_open_before_closing_and_closed_on_closing_day(logged_client, monkeypatch):
    client = logged_client
    named_card(client, "Cartão Azul", closing=10, due=17)
    freeze(monkeypatch, date(2026, 3, 9))
    assert summary(client)["cards"][0]["status"] == "aberta"
    freeze(monkeypatch, date(2026, 3, 10))
    assert summary(client)["cards"][0]["status"] == "fechada"
    freeze(monkeypatch, date(2026, 3, 11))
    assert summary(client)["cards"][0]["status"] == "fechada"
