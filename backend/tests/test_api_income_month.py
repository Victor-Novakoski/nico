"""Entradas do mês e a sobra (#136). Pessoas e valores inventados."""

import uuid

import psycopg
from test_api_bill_payments import add_member, second_client
from test_api_bills import make_group, make_method, person_id
from test_api_bills import post as post_bill

URL = "/api/incomes/month/2026/3"
INCOMES = "/api/incomes"


def month(client, year=2026, mon=3) -> dict:
    response = client.get(f"{INCOMES}/month/{year}/{mon}")
    assert response.status_code == 200
    return response.json()


def add_income(db_url, person, cents, received_on="2026-03-05", description="Freela") -> None:
    with psycopg.connect(db_url) as conn:
        conn.execute(
            "insert into income (id, person_id, description, amount_cents, received_on, status)"
            " values (%s, %s, %s, %s, %s, 'conferido')",
            (uuid.uuid4(), person, description, cents, received_on),
        )


def show_income(db_url, group_id, person, value=True) -> None:
    with psycopg.connect(db_url) as conn:
        conn.execute(
            "update group_member set show_income = %s where group_id = %s and person_id = %s",
            (value, group_id, person),
        )


def new_recurring(client, **fields) -> dict:
    body = {"name": "Salário", "day": 5, "amount_cents": 500000}
    body.update(fields)
    response = client.post(f"{INCOMES}/recurring", json=body)
    assert response.status_code == 201
    return response.json()


def receive(client, rid, cents, year=2026, mon=3) -> None:
    response = client.put(f"{INCOMES}/recurring/{rid}/{year}/{mon}", json={"amount_cents": cents})
    assert response.status_code == 201


def buy(client, method, **fields) -> dict:
    body = {
        "id": str(uuid.uuid4()),
        "payment_method_id": method,
        "description": "Mercado",
        "total_cents": 30000,
        "purchase_date": "2026-03-05",
        "installments": 1,
    }
    body.update(fields)
    response = client.post("/api/purchases", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def trio(logged_client, db_url):
    """Fulana (logada), Ana e Beto no mesmo grupo; devolve (grupo, ana, beto)."""
    group = make_group(db_url, logged_client)
    ana = second_client(logged_client, db_url, "ana")
    beto = second_client(logged_client, db_url, "beto")
    add_member(db_url, group, ana.person)
    add_member(db_url, group, beto.person)
    return group, ana, beto


def test_empty_month(logged_client):
    body = month(logged_client)
    assert body == {
        "year": 2026,
        "month": 3,
        "recurring": [],
        "extras": [],
        "received_cents": 0,
        "expected_cents": 0,
        "spending_cents": 0,
        "leftover_cents": 0,
        "estimated": False,
        "people": [],
        "groups": [],
    }


def test_invalid_path_is_422(logged_client):
    assert logged_client.get(f"{INCOMES}/month/2026/13").status_code == 422
    assert logged_client.get(f"{INCOMES}/month/1999/3").status_code == 422


def test_ana_shares_beto_does_not(logged_client, db_url):
    group, ana, beto = trio(logged_client, db_url)
    add_income(db_url, ana.person, 123456)
    add_income(db_url, beto.person, 987654)
    show_income(db_url, group, ana.person)
    show_income(db_url, group, person_id(logged_client))
    body = month(logged_client)
    people = {p["name"]: p for p in body["people"]}
    assert people["Ana"] == {
        "person_id": ana.person,
        "name": "Ana",
        "shared": True,
        "total_cents": 123456,
    }
    assert people["Beto"]["shared"] is False
    assert people["Beto"]["total_cents"] is None
    assert body["groups"][0]["total_cents"] is None
    assert "987654" not in logged_client.get(URL).text
    # Ana (que compartilha) também não vê o valor do Beto.
    assert "987654" not in ana.get(URL).text
    assert month(ana)["groups"][0]["total_cents"] is None


def test_all_sharing_shows_group_total(logged_client, db_url):
    group, ana, beto = trio(logged_client, db_url)
    add_income(db_url, ana.person, 100000)
    add_income(db_url, beto.person, 200000)
    add_income(db_url, person_id(logged_client), 300000)
    for pid in (ana.person, beto.person, person_id(logged_client)):
        show_income(db_url, group, pid)
    body = month(logged_client)
    assert body["groups"][0]["total_cents"] == 600000
    assert {p["name"]: p["total_cents"] for p in body["people"]} == {
        "Ana": 100000,
        "Beto": 200000,
    }


def test_my_own_hiding_hides_group_total(logged_client, db_url):
    group, ana, _ = trio(logged_client, db_url)
    show_income(db_url, group, ana.person)
    assert month(logged_client)["groups"][0]["total_cents"] is None


def test_sharing_in_other_group_does_not_count(logged_client, db_url):
    group = make_group(db_url, logged_client)
    ana = second_client(logged_client, db_url, "ana")
    add_member(db_url, group, ana.person)
    add_income(db_url, ana.person, 123456)
    with psycopg.connect(db_url) as conn:  # Ana compartilha só num grupo sem a Fulana
        other = conn.execute(
            "insert into expense_group (name, created_by_person_id) values ('Outro', %s)"
            " returning id",
            (ana.person,),
        ).fetchone()[0]
        conn.execute(
            "insert into group_member (group_id, person_id, role, show_income)"
            " values (%s, %s, 'dono', true)",
            (other, ana.person),
        )
    body = month(logged_client)
    assert body["people"][0]["shared"] is False
    assert body["people"][0]["total_cents"] is None
    assert "123456" not in logged_client.get(URL).text


def test_no_common_group_person_absent(logged_client, db_url):
    stranger = second_client(logged_client, db_url, "ana")
    add_income(db_url, stranger.person, 123456)
    body = month(logged_client)
    assert body["people"] == []
    assert "Ana" not in logged_client.get(URL).text


def test_member_without_login_does_not_block_total(logged_client, db_url):
    group = make_group(db_url, logged_client)
    ana = second_client(logged_client, db_url, "ana")
    add_member(db_url, group, ana.person)
    with psycopg.connect(db_url) as conn:
        ghost = conn.execute("insert into person (name) values ('Caio') returning id").fetchone()[0]
    add_member(db_url, group, ghost)
    add_income(db_url, ana.person, 100000)
    add_income(db_url, person_id(logged_client), 50000)
    show_income(db_url, group, ana.person)
    show_income(db_url, group, person_id(logged_client))
    body = month(logged_client)
    assert body["groups"][0]["total_cents"] == 150000
    caio = next(p for p in body["people"] if p["name"] == "Caio")
    assert caio["shared"] is False


def test_recurring_received_to_receive_and_extras(logged_client, db_url):
    client = logged_client
    salary = new_recurring(client)
    rent = new_recurring(client, name="Aluguel", day=10, amount_cents=80000)
    receive(client, salary["id"], 510000)  # o valor recebido vale, não o previsto
    add_income(db_url, person_id(client), 20000, "2026-03-20")
    add_income(db_url, person_id(client), 99999, "2026-04-02")  # outro mês: fora
    body = month(client)
    by_name = {r["name"]: r for r in body["recurring"]}
    assert by_name["Salário"]["status"] == "recebida"
    assert by_name["Salário"]["amount_cents"] == 510000
    assert by_name["Salário"]["income_id"] is not None
    assert by_name["Salário"]["estimated"] is False
    assert by_name["Aluguel"]["status"] == "a_receber"
    assert by_name["Aluguel"]["amount_cents"] == 80000
    assert by_name["Aluguel"]["income_id"] is None
    assert by_name["Aluguel"]["recurring_income_id"] == rent["id"]
    assert [e["amount_cents"] for e in body["extras"]] == [20000]
    assert body["received_cents"] == 530000
    assert body["expected_cents"] == 610000
    assert body["estimated"] is False


def test_varies_with_and_without_history(logged_client):
    client = logged_client
    freela = new_recurring(client, name="Comissão", amount_cents=None)
    body = month(client)
    item = body["recurring"][0]
    assert item["amount_cents"] is None and item["estimated"] is True
    assert body["expected_cents"] == 0
    assert body["estimated"] is True
    receive(client, freela["id"], 10000, 2026, 1)
    receive(client, freela["id"], 20000, 2026, 2)
    body = month(client)
    item = body["recurring"][0]
    assert (item["status"], item["amount_cents"], item["estimated"]) == ("a_receber", 15000, True)
    assert body["expected_cents"] == 15000 and body["received_cents"] == 0
    assert body["estimated"] is True


def test_closed_recurring_only_in_received_month(logged_client):
    client = logged_client
    old = new_recurring(client, name="Bolsa")
    receive(client, old["id"], 100000)
    assert client.delete(f"{INCOMES}/recurring/{old['id']}").status_code == 204
    assert [r["name"] for r in month(client)["recurring"]] == ["Bolsa"]
    assert month(client, mon=4)["recurring"] == []


def test_leftover_with_installment_split_cash_and_bills(logged_client, db_url):
    client = logged_client
    me = person_id(client)
    group = make_group(db_url, client)
    ana = second_client(logged_client, db_url, "ana")
    add_member(db_url, group, ana.person)
    add_income(db_url, me, 500000)
    card = make_method(client, "credito")
    pix = make_method(client, "pix")
    # Parcelado em 3x pessoal: 30000 em 3 parcelas, a de março é 10000.
    buy(client, card, installments=3)
    # À vista de grupo, dividido com a Ana: 9000, minha parte 4500.
    buy(client, pix, group_id=group, total_cents=9000)
    # À vista de abril: fora.
    buy(client, pix, total_cents=7777, purchase_date="2026-04-02")
    # Conta fixa a pagar: 6000.
    post_bill(client, pix, name="Luz", amount_cents=6000)
    body = month(client)
    assert body["spending_cents"] == 10000 + 4500 + 6000
    assert body["leftover_cents"] == 500000 - 20500
    assert body["estimated"] is False


def test_group_purchase_on_other_member_card_counts_my_share(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    ana = second_client(logged_client, db_url, "ana")
    add_member(db_url, group, ana.person)
    card = ana.post(
        "/api/payment-methods",
        json={
            "name": "Cartão Ana",
            "owner_id": ana.person,
            "kind": "credito",
            "closing_day": 10,
            "due_day": 17,
        },
    ).json()["id"]
    buy(ana, card, group_id=group, total_cents=10001, installments=1)
    mine = month(client)["spending_cents"]
    theirs = month(ana)["spending_cents"]
    assert mine + theirs == 10001
    assert {mine, theirs} == {5000, 5001}


def test_paid_bill_counts_once_via_purchase(logged_client):
    client = logged_client
    pix = make_method(client, "pix")
    bill = post_bill(client, pix, name="Luz", amount_cents=6000).json()["id"]
    assert month(client)["spending_cents"] == 6000
    paid = client.put(
        f"/api/bills/{bill}/payments/2026/3", json={"amount_cents": 6500, "paid_on": "2026-03-09"}
    )
    assert paid.status_code == 201
    assert month(client)["spending_cents"] == 6500


def test_estimated_bill_marks_estimated(logged_client):
    client = logged_client
    pix = make_method(client, "pix")
    post_bill(client, pix, name="Água", amount_cents=None)
    body = month(client)
    assert body["spending_cents"] == 0
    assert body["estimated"] is True


def test_others_personal_expense_visible_by_todos_is_not_counted(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    ana = second_client(logged_client, db_url, "ana")
    add_member(db_url, group, ana.person)
    with psycopg.connect(db_url) as conn:
        conn.execute(
            "update group_member set show_expenses = 'todos' where person_id = %s", (ana.person,)
        )
    pix = ana.post(
        "/api/payment-methods", json={"name": "Pix", "owner_id": ana.person, "kind": "pix"}
    ).json()["id"]
    buy(ana, pix, total_cents=8000)
    assert month(ana)["spending_cents"] == 8000
    assert month(client)["spending_cents"] == 0


def test_negative_leftover(logged_client):
    client = logged_client
    pix = make_method(client, "pix")
    buy(client, pix, total_cents=12000)
    body = month(client)
    assert body["leftover_cents"] == -12000
    assert body["expected_cents"] == 0


def _two_groups(logged_client, db_url):
    """Fulana está nos grupos G1 e G2; Ana só no G1 e Beto só no G2; os dois com renda."""
    g1 = make_group(db_url, logged_client)
    ana = second_client(logged_client, db_url, "ana")
    beto = second_client(logged_client, db_url, "beto")
    add_member(db_url, g1, ana.person)
    with psycopg.connect(db_url) as conn:
        g2 = conn.execute(
            "insert into expense_group (name, created_by_person_id) values ('Outro', %s)"
            " returning id",
            (person_id(logged_client),),
        ).fetchone()[0]
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'dono')",
            (g2, person_id(logged_client)),
        )
    add_member(db_url, g2, beto.person)
    add_income(db_url, ana.person, 123456)
    add_income(db_url, beto.person, 987654)
    return g1, str(g2), ana, beto


def test_person_in_two_groups_income_follows_each_group(logged_client, db_url):
    g1, g2, ana, beto = _two_groups(logged_client, db_url)
    me = person_id(logged_client)
    # Fulana compartilha nos dois; Ana só no G1 (compartilha); Beto no G2 não compartilha.
    show_income(db_url, g1, me)
    show_income(db_url, g2, me)
    show_income(db_url, g1, ana.person)
    people = {p["name"]: p for p in month(logged_client)["people"]}
    assert people["Ana"]["total_cents"] == 123456
    assert people["Beto"]["total_cents"] is None
    assert "987654" not in logged_client.get(URL).text
    # Beto e Ana não se enxergam: não há grupo em comum.
    assert "123456" not in beto.get(URL).text
    assert "987654" not in ana.get(URL).text
    assert "Beto" not in ana.get(URL).text


def test_sharing_in_one_group_does_not_leak_to_the_other(logged_client, db_url):
    g1, g2, ana, beto = _two_groups(logged_client, db_url)
    # Beto compartilha só em um grupo sem a Fulana (ele cria o G3); no G2 não.
    with psycopg.connect(db_url) as conn:
        g3 = conn.execute(
            "insert into expense_group (name, created_by_person_id) values ('Terceiro', %s)"
            " returning id",
            (beto.person,),
        ).fetchone()[0]
        conn.execute(
            "insert into group_member (group_id, person_id, role, show_income)"
            " values (%s, %s, 'dono', true)",
            (g3, beto.person),
        )
    show_income(db_url, g1, ana.person)
    body = month(logged_client)
    by_name = {p["name"]: p for p in body["people"]}
    assert by_name["Beto"]["shared"] is False and by_name["Beto"]["total_cents"] is None
    assert by_name["Ana"]["total_cents"] == 123456
    assert "987654" not in logged_client.get(URL).text


def test_income_hidden_after_person_leaves_the_sharing_group(logged_client, db_url):
    group, ana, _ = trio(logged_client, db_url)
    add_income(db_url, ana.person, 123456)
    show_income(db_url, group, ana.person)
    assert {p["name"]: p["total_cents"] for p in month(logged_client)["people"]}["Ana"] == 123456
    left = ana.delete(f"/api/groups/{group}/members/me")
    assert left.status_code == 204
    body = month(logged_client)
    assert all(p["name"] != "Ana" for p in body["people"])
    assert "123456" not in logged_client.get(URL).text
    assert "Ana" not in logged_client.get(URL).text


def test_income_hidden_from_former_group_after_member_leaves_with_two_groups(logged_client, db_url):
    g1, g2, ana, _ = _two_groups(logged_client, db_url)
    show_income(db_url, g1, ana.person)
    assert ana.delete(f"/api/groups/{g1}/members/me").status_code == 204
    # Ana não está mais em grupo nenhum com a Fulana: a renda dela some.
    assert "123456" not in logged_client.get(URL).text
    assert "Ana" not in logged_client.get(URL).text
    # E quem saiu também deixa de ver a renda de quem ficou.
    show_income(db_url, g1, person_id(logged_client))
    assert "Fulana" not in ana.get(URL).text
