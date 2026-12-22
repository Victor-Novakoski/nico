import uuid
from datetime import date

import psycopg
from fastapi.testclient import TestClient
from test_api_bills import make_group, make_method, make_person, person_id, post

from nico.auth import hash_password

URL = "/api/bills"


def month_url(year=2026, month=3) -> str:
    return f"{URL}/month/{year}/{month}"


def pay_url(bill_id, year=2026, month=3) -> str:
    return f"{URL}/{bill_id}/payments/{year}/{month}"


def make_bill(client, method=None, **fields) -> str:
    method = method or make_method(client, "pix")
    return post(client, method, **fields).json()["id"]


def second_client(client, db_url, name="ciclano") -> TestClient:
    """Outra pessoa logada (sem grupo); devolve também o id em `.person`."""
    with psycopg.connect(db_url) as conn:
        pid = conn.execute(
            "insert into person (name) values (%s) returning id", (name.title(),)
        ).fetchone()[0]
        conn.execute(
            "insert into app_user (person_id, email, password_hash) values (%s, %s, %s)",
            (pid, f"{name}@example.com", hash_password("senha-inventada-2")),
        )
    other = TestClient(client.app, base_url="https://testserver")
    login = other.post(
        "/api/login", json={"email": f"{name}@example.com", "password": "senha-inventada-2"}
    )
    assert login.status_code == 200
    other.person = str(pid)
    return other


def add_member(db_url, group_id, person) -> None:
    with psycopg.connect(db_url) as conn:
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'membro')",
            (group_id, person),
        )


def counts(db_url) -> tuple[int, int]:
    with psycopg.connect(db_url) as conn:
        return (
            conn.execute("select count(*) from purchase").fetchone()[0],
            conn.execute("select count(*) from bill_payment").fetchone()[0],
        )


def only(client, name="Internet", **kw) -> dict:
    items = client.get(month_url(**kw)).json()
    return next(i for i in items if i["name"] == name)


def test_requires_login(client):
    some = str(uuid.uuid4())
    assert client.get(month_url()).status_code == 401
    assert client.put(pay_url(some), json={"amount_cents": 1}).status_code == 401
    assert client.delete(pay_url(some)).status_code == 401


def test_invalid_path_is_422(logged_client):
    assert logged_client.get(f"{URL}/month/1999/3").status_code == 422
    assert logged_client.get(f"{URL}/month/2026/13").status_code == 422
    some = str(uuid.uuid4())
    assert logged_client.put(pay_url(some, month=0), json={"amount_cents": 1}).status_code == 422


def test_get_month_lists_fixed_bill_without_saving(logged_client, db_url):
    client = logged_client
    method = make_method(client, "pix")
    bill = post(client, method, due_day=31).json()["id"]
    items = client.get(month_url(2026, 2)).json()
    assert len(items) == 1
    assert items[0] == {
        "bill_id": bill,
        "name": "Internet",
        "due_date": "2026-02-28",
        "status": "a_pagar",
        "amount_cents": 9990,
        "estimated": False,
        "installment_number": None,
        "installment_total": None,
        "payment_method_id": method,
        "group_id": None,
        "purchase_id": None,
        "can_edit": True,
    }
    assert counts(db_url) == (0, 0)


def test_mark_fixed_bill_paid(logged_client, db_url):
    client = logged_client
    bill = make_bill(client)
    response = client.put(pay_url(bill), json={"amount_cents": 9990, "paid_on": "2026-03-09"})
    assert response.status_code == 201
    item = response.json()
    assert item["status"] == "paga"
    assert item["amount_cents"] == 9990
    assert item["purchase_id"] is not None
    with psycopg.connect(db_url) as conn:
        row = conn.execute(
            "select description, total_cents, purchase_date, installments, status,"
            " created_by_person_id, group_id from purchase where id = %s",
            (item["purchase_id"],),
        ).fetchone()
    assert row == (
        "Internet",
        9990,
        date(2026, 3, 9),
        1,
        "conferido",
        uuid.UUID(person_id(client)),
        None,
    )
    assert only(client)["status"] == "paga"


def test_mark_default_date_is_today(logged_client, db_url):
    from nico import dates

    client = logged_client
    bill = make_bill(client)
    item = client.put(pay_url(bill), json={"amount_cents": 100}).json()
    with psycopg.connect(db_url) as conn:
        got = conn.execute(
            "select purchase_date from purchase where id = %s", (item["purchase_id"],)
        ).fetchone()[0]
    assert got == dates.today_sp()


def test_mark_varying_bill_with_amount_and_estimate(logged_client):
    client = logged_client
    bill = make_bill(client, name="Luz", amount_cents=None)
    assert only(client, "Luz")["amount_cents"] is None
    assert client.put(pay_url(bill, month=1), json={"amount_cents": 10000}).status_code == 201
    assert client.put(pay_url(bill, month=2), json={"amount_cents": 20000}).status_code == 201
    march = only(client, "Luz")
    assert march["status"] == "a_pagar"
    assert march["estimated"] is True
    assert march["amount_cents"] == 15000
    paid = client.put(pay_url(bill), json={"amount_cents": 17000}).json()
    assert paid["status"] == "paga"
    assert paid["estimated"] is False
    assert paid["amount_cents"] == 17000


def test_mark_twice_returns_existing(logged_client, db_url):
    client = logged_client
    bill = make_bill(client)
    first = client.put(pay_url(bill), json={"amount_cents": 9990})
    second = client.put(pay_url(bill), json={"amount_cents": 5000, "paid_on": "2026-03-20"})
    assert (first.status_code, second.status_code) == (201, 200)
    assert second.json() == first.json()
    assert second.json()["amount_cents"] == 9990
    assert counts(db_url) == (1, 1)


def test_unmark_deletes_purchase(logged_client, db_url):
    client = logged_client
    bill = make_bill(client)
    client.put(pay_url(bill), json={"amount_cents": 9990})
    assert client.delete(pay_url(bill)).status_code == 204
    assert counts(db_url) == (0, 0)
    assert only(client)["status"] == "a_pagar"
    assert client.delete(pay_url(bill)).status_code == 404


def test_body_validation(logged_client):
    client = logged_client
    bill = make_bill(client)
    for body in (
        {},
        {"amount_cents": -1},
        {"amount_cents": 1.5},
        {"amount_cents": "10"},
        {"amount_cents": 1, "extra": 1},
        {"amount_cents": 1, "paid_on": "ontem"},
    ):
        assert client.put(pay_url(bill), json=body).status_code == 422


def test_credit_bill_lands_on_right_invoice(logged_client, db_url):
    client = logged_client
    method = make_method(client, "credito")  # fecha dia 10, vence dia 17
    bill = make_bill(client, method)
    item = client.put(pay_url(bill), json={"amount_cents": 9990, "paid_on": "2026-03-12"}).json()
    with psycopg.connect(db_url) as conn:
        rows = conn.execute(
            "select v.year, v.month, i.amount_cents from installment i"
            " join invoice v on v.id = i.invoice_id where i.purchase_id = %s",
            (item["purchase_id"],),
        ).fetchall()
    assert rows == [(2026, 4, 9990)]  # depois do fechamento do dia 10: fatura de abril
    client.delete(pay_url(bill))
    with psycopg.connect(db_url) as conn:
        assert conn.execute("select count(*) from installment").fetchone()[0] == 0


def test_edited_purchase_value_is_reflected(logged_client):
    client = logged_client
    bill = make_bill(client, name="Luz", amount_cents=None)
    item = client.put(pay_url(bill, month=1), json={"amount_cents": 10000}).json()
    client.put(pay_url(bill, month=2), json={"amount_cents": 20000})
    edit = client.patch(f"/api/purchases/{item['purchase_id']}", json={"total_cents": 12000})
    assert edit.status_code == 200
    assert only(client, "Luz", month=1)["amount_cents"] == 12000
    # a estimativa de março usa o valor editado: (12000 + 20000) / 2
    assert only(client, "Luz")["amount_cents"] == 16000


def test_closed_bill(logged_client):
    client = logged_client
    method = make_method(client, "pix")
    paid = make_bill(client, method, name="Paga")
    free = make_bill(client, method, name="Livre")
    client.put(pay_url(paid), json={"amount_cents": 100})
    for bill in (paid, free):
        assert client.delete(f"{URL}/{bill}").status_code == 204
    names = [i["name"] for i in client.get(month_url()).json()]
    assert names == ["Paga"]
    assert client.get(month_url(month=4)).json() == []
    assert only(client, "Paga")["status"] == "paga"
    assert client.put(pay_url(free), json={"amount_cents": 1}).status_code == 409
    again = client.put(pay_url(paid), json={"amount_cents": 1})
    assert again.status_code == 200


def test_installment_out_of_range_is_422(logged_client, db_url):
    client = logged_client
    bill = make_bill(client, name="Sofá", installments_total=2, start_year=2026, start_month=3)
    assert only(client, "Sofá")["installment_number"] == 1
    assert only(client, "Sofá", month=4)["installment_total"] == 2
    assert client.get(month_url(month=5)).json() == []
    assert client.put(pay_url(bill, month=5), json={"amount_cents": 1}).status_code == 422
    assert client.put(pay_url(bill, month=2), json={"amount_cents": 1}).status_code == 422
    assert counts(db_url) == (0, 0)
    assert client.put(pay_url(bill, month=4), json={"amount_cents": 1}).status_code == 201


def test_isolation_between_people(logged_client, db_url):
    client = logged_client
    bill = make_bill(client)
    client.put(pay_url(bill), json={"amount_cents": 100})
    other = second_client(client, db_url)
    assert other.get(month_url()).json() == []
    assert other.put(pay_url(bill), json={"amount_cents": 1}).status_code == 404
    assert other.delete(pay_url(bill)).status_code == 404
    assert counts(db_url) == (1, 1)


def test_isolation_between_groups(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    method = make_method(client, "pix")
    bill = make_bill(client, method, group_id=group)
    other = second_client(client, db_url)
    with psycopg.connect(db_url) as conn:
        other_group = conn.execute(
            "insert into expense_group (name, created_by_person_id) values ('Outra', %s)"
            " returning id",
            (other.person,),
        ).fetchone()[0]
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'dono')",
            (other_group, other.person),
        )
    assert other.get(month_url()).json() == []
    assert other.put(pay_url(bill), json={"amount_cents": 1}).status_code == 404
    assert len(client.get(month_url()).json()) == 1


def test_group_member_sees_but_cannot_mark(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    bill = make_bill(client, group_id=group)
    other = second_client(client, db_url)
    add_member(db_url, group, other.person)
    mine = only(client)
    seen = only(other)
    assert (mine["can_edit"], seen["can_edit"]) == (True, False)
    assert seen["group_id"] == group
    assert other.put(pay_url(bill), json={"amount_cents": 1}).status_code == 404
    client.put(pay_url(bill), json={"amount_cents": 9990})
    assert only(other)["status"] == "paga"
    assert other.delete(pay_url(bill)).status_code == 404
    assert client.delete(pay_url(bill)).status_code == 204


def test_group_bill_uses_group_and_shares(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    friend = make_person(client, group)
    shares = [{"person_id": person_id(client), "weight": 1}, {"person_id": friend, "weight": 3}]
    bill = make_bill(client, group_id=group, shares=shares)
    item = client.put(pay_url(bill), json={"amount_cents": 9990}).json()
    with psycopg.connect(db_url) as conn:
        group_id = conn.execute(
            "select group_id from purchase where id = %s", (item["purchase_id"],)
        ).fetchone()[0]
        got = dict(
            conn.execute(
                "select person_id::text, weight from purchase_share where purchase_id = %s",
                (item["purchase_id"],),
            ).fetchall()
        )
    assert str(group_id) == group
    assert got == {person_id(client): 1, friend: 3}


def test_former_member_dropped_from_split(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    friend = make_person(client, group)
    shares = [{"person_id": person_id(client), "weight": 1}, {"person_id": friend, "weight": 3}]
    bill = make_bill(client, group_id=group, shares=shares)
    with psycopg.connect(db_url) as conn:
        conn.execute(
            "delete from group_member where group_id = %s and person_id = %s", (group, friend)
        )

    def split(purchase_id):
        with psycopg.connect(db_url) as conn:
            return dict(
                conn.execute(
                    "select person_id::text, weight from purchase_share where purchase_id = %s",
                    (purchase_id,),
                ).fetchall()
            )

    item = client.put(pay_url(bill), json={"amount_cents": 100}).json()
    assert split(item["purchase_id"]) == {person_id(client): 1}
    # Se ninguém da divisão sobrou, partes iguais entre os membros atuais.
    with psycopg.connect(db_url) as conn:
        conn.execute("delete from recurring_bill_share where person_id = %s", (person_id(client),))
    other_month = client.put(pay_url(bill, month=4), json={"amount_cents": 100}).json()
    assert split(other_month["purchase_id"]) == {person_id(client): 1}
    other = second_client(client, db_url, "beltrano")
    add_member(db_url, group, other.person)
    third = client.put(pay_url(bill, month=5), json={"amount_cents": 100}).json()
    assert split(third["purchase_id"]) == {person_id(client): 1, other.person: 1}
