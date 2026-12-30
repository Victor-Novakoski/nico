import uuid

import psycopg
from test_api_bill_payments import add_member, second_client
from test_api_bills import make_group, person_id

from nico import dates

URL = "/api/incomes"
REC = f"{URL}/recurring"


def mark_url(rid, year=2026, month=3) -> str:
    return f"{REC}/{rid}/{year}/{month}"


def new_income(client, **fields):
    body = {
        "id": str(uuid.uuid4()),
        "description": "Freela",
        "amount_cents": 35000,
        "received_on": "2026-03-05",
    }
    body.update(fields)
    return client.post(URL, json=body), body


def new_recurring(client, **fields) -> dict:
    body = {"name": "Salário", "day": 5, "amount_cents": 500000}
    body.update(fields)
    response = client.post(REC, json=body)
    assert response.status_code == 201
    return response.json()


def test_requires_login(client):
    some = str(uuid.uuid4())
    assert client.get(URL).status_code == 401
    assert client.post(URL, json={}).status_code == 401
    assert client.patch(f"{URL}/{some}", json={"status": "conferido"}).status_code == 401
    assert client.delete(f"{URL}/{some}").status_code == 401
    assert client.post(f"{URL}/{some}/make-recurring").status_code == 401
    assert client.get(REC).status_code == 401
    assert client.post(REC, json={}).status_code == 401
    assert client.patch(f"{REC}/{some}", json={"active": False}).status_code == 401
    assert client.delete(f"{REC}/{some}").status_code == 401
    assert client.delete(f"{REC}/{some}/forever").status_code == 401
    assert client.put(mark_url(some), json={"amount_cents": 1}).status_code == 401
    assert client.delete(mark_url(some)).status_code == 401


def test_create_income_defaults_and_resend(logged_client, db_url):
    response, body = new_income(logged_client)
    assert response.status_code == 201
    assert response.json() == {
        "id": body["id"],
        "description": "Freela",
        "amount_cents": 35000,
        "received_on": "2026-03-05",
        "status": "pendente",
        "recurring_income_id": None,
        "year": None,
        "month": None,
    }
    # Reenvio com valores diferentes devolve a existente, sem alterar.
    again = logged_client.post(URL, json=body | {"amount_cents": 1, "status": "conferido"})
    assert again.status_code == 200
    assert again.json() == response.json()
    with psycopg.connect(db_url) as conn:
        assert conn.execute("select count(*) from income").fetchone()[0] == 1


def test_patch_and_delete_income(logged_client):
    created = new_income(logged_client)[0].json()
    url = f"{URL}/{created['id']}"
    patched = logged_client.patch(url, json={"status": "conferido", "amount_cents": 40000})
    assert patched.status_code == 200
    assert patched.json()["status"] == "conferido"
    assert patched.json()["amount_cents"] == 40000
    assert patched.json()["description"] == "Freela"
    assert logged_client.delete(url).status_code == 204
    assert logged_client.delete(url).status_code == 404
    assert logged_client.patch(url, json={"status": "pendente"}).status_code == 404


def test_income_validation(logged_client):
    bad = [
        {"amount_cents": 0},
        {"amount_cents": -5},
        {"amount_cents": 10.5},
        {"amount_cents": "100"},
        {"description": "   "},
        {"description": "x" * 201},
        {"status": "pago"},
        {"received_on": "ontem"},
        {"person_id": str(uuid.uuid4())},
        {"id": "nao-e-uuid"},
    ]
    for fields in bad:
        assert new_income(logged_client, **fields)[0].status_code == 422, fields
    created = new_income(logged_client)[0].json()
    url = f"{URL}/{created['id']}"
    for patch in [
        {},
        {"amount_cents": None},
        {"status": None},
        {"person_id": "x"},
        {"amount_cents": 0},
    ]:
        assert logged_client.patch(url, json=patch).status_code == 422, patch


def test_other_person_gets_404_everywhere(logged_client, db_url):
    ana = logged_client
    group = make_group(db_url, ana)
    beto = second_client(ana, db_url, "beto")
    add_member(db_url, group, beto.person)
    with psycopg.connect(db_url) as conn:
        conn.execute("update group_member set show_income = true where group_id = %s", (group,))
    created, body = new_income(ana)
    income_id = created.json()["id"]
    rec = new_recurring(ana)
    ana.put(mark_url(rec["id"]), json={"amount_cents": 500000})

    assert beto.post(URL, json=body | {"amount_cents": 1}).status_code == 404
    assert beto.patch(f"{URL}/{income_id}", json={"status": "conferido"}).status_code == 404
    assert beto.delete(f"{URL}/{income_id}").status_code == 404
    assert beto.get(REC).json() == []
    assert beto.get(f"{REC}?include_inactive=true").json() == []
    assert beto.patch(f"{REC}/{rec['id']}", json={"name": "Meu"}).status_code == 404
    assert beto.delete(f"{REC}/{rec['id']}").status_code == 404
    assert beto.put(mark_url(rec["id"], month=4), json={"amount_cents": 1}).status_code == 404
    assert beto.put(mark_url(rec["id"]), json={"amount_cents": 1}).status_code == 404
    assert beto.delete(mark_url(rec["id"])).status_code == 404

    # Nada mudou para a Ana.
    got = ana.post(URL, json=body)
    assert got.status_code == 200
    assert got.json()["amount_cents"] == 35000
    assert ana.get(REC).json()[0]["name"] == "Salário"
    assert ana.delete(mark_url(rec["id"])).status_code == 204


def test_recurring_crud(logged_client):
    rec = new_recurring(logged_client)
    assert rec["name"] == "Salário"
    assert rec["day"] == 5
    assert rec["amount_cents"] == 500000
    assert rec["suggested_cents"] == 500000
    assert rec["active"] is True
    varying = new_recurring(logged_client, name="  Aluguel recebido  ", amount_cents=None)
    assert varying["name"] == "Aluguel recebido"
    assert varying["amount_cents"] is None
    assert varying["suggested_cents"] is None

    patched = logged_client.patch(f"{REC}/{rec['id']}", json={"day": 31, "amount_cents": None})
    assert patched.status_code == 200
    assert patched.json()["day"] == 31
    assert patched.json()["amount_cents"] is None

    assert logged_client.delete(f"{REC}/{varying['id']}").status_code == 204
    assert [r["id"] for r in logged_client.get(REC).json()] == [rec["id"]]
    everything = logged_client.get(f"{REC}?include_inactive=true").json()
    assert {r["id"] for r in everything} == {rec["id"], varying["id"]}
    back = logged_client.patch(f"{REC}/{varying['id']}", json={"active": True})
    assert back.json()["active"] is True


def test_recurring_validation(logged_client):
    for fields in [
        {"name": "  "},
        {"name": "x" * 121},
        {"day": 0},
        {"day": 32},
        {"day": 5.0},
        {"amount_cents": 0},
        {"amount_cents": "10"},
        {"person_id": str(uuid.uuid4())},
    ]:
        body = {"name": "Salário", "day": 5, "amount_cents": 1000} | fields
        assert logged_client.post(REC, json=body).status_code == 422, fields
    rec = new_recurring(logged_client)
    url = f"{REC}/{rec['id']}"
    for patch in [{}, {"name": None}, {"day": None}, {"active": None}, {"day": 40}]:
        assert logged_client.patch(url, json=patch).status_code == 422, patch


def test_suggested_is_average_of_last_three(logged_client):
    rec = new_recurring(logged_client, name="Freela fixo", amount_cents=None)
    rid = rec["id"]
    for month, cents in [(1, 100000), (2, 200000), (3, 300000), (4, 400000)]:
        response = logged_client.put(mark_url(rid, 2026, month), json={"amount_cents": cents})
        assert response.status_code == 201
    got = logged_client.get(REC).json()[0]
    assert got["suggested_cents"] == 300000  # média de fev, mar e abr
    # Marcar um mês antigo depois não muda a ordem: vale ano e mês, não a criação.
    assert logged_client.put(mark_url(rid, 2025, 12), json={"amount_cents": 1}).status_code == 201
    assert logged_client.get(REC).json()[0]["suggested_cents"] == 300000


def test_mark_received_creates_entry(logged_client):
    rec = new_recurring(logged_client)
    response = logged_client.put(mark_url(rec["id"], 2020, 2), json={"amount_cents": 510000})
    assert response.status_code == 201
    item = response.json()
    assert item["description"] == "Salário"
    assert item["amount_cents"] == 510000
    assert item["status"] == "conferido"
    assert item["recurring_income_id"] == rec["id"]
    assert (item["year"], item["month"]) == (2020, 2)
    assert item["received_on"] == "2020-02-05"  # mês passado: o dia do vencimento


def test_default_date_clamped_to_today_in_future_month(logged_client):
    rec = new_recurring(logged_client)
    item = logged_client.put(mark_url(rec["id"], 2099, 12), json={"amount_cents": 1000}).json()
    assert item["received_on"] == dates.today_sp().isoformat()


def test_default_date_short_month(logged_client):
    rec = new_recurring(logged_client, day=31)
    item = logged_client.put(mark_url(rec["id"], 2021, 2), json={"amount_cents": 1000}).json()
    assert item["received_on"] == "2021-02-28"


def test_explicit_received_on(logged_client):
    rec = new_recurring(logged_client)
    body = {"amount_cents": 1000, "received_on": "2020-02-09"}
    item = logged_client.put(mark_url(rec["id"], 2020, 2), json=body).json()
    assert item["received_on"] == "2020-02-09"


def test_mark_twice_returns_existing(logged_client, db_url):
    rec = new_recurring(logged_client)
    first = logged_client.put(mark_url(rec["id"]), json={"amount_cents": 500000})
    second = logged_client.put(mark_url(rec["id"]), json={"amount_cents": 1})
    assert second.status_code == 200
    assert second.json() == first.json()
    with psycopg.connect(db_url) as conn:
        assert conn.execute("select count(*) from income").fetchone()[0] == 1


def test_unmark(logged_client, db_url):
    rec = new_recurring(logged_client)
    assert logged_client.delete(mark_url(rec["id"])).status_code == 404
    logged_client.put(mark_url(rec["id"]), json={"amount_cents": 500000})
    assert logged_client.delete(mark_url(rec["id"])).status_code == 204
    assert logged_client.delete(mark_url(rec["id"])).status_code == 404
    with psycopg.connect(db_url) as conn:
        assert conn.execute("select count(*) from income").fetchone()[0] == 0


def test_entry_from_recurring_can_be_patched_and_deleted(logged_client):
    rec = new_recurring(logged_client)
    entry = logged_client.put(mark_url(rec["id"]), json={"amount_cents": 500000}).json()
    patched = logged_client.patch(f"{URL}/{entry['id']}", json={"amount_cents": 450000})
    assert patched.status_code == 200
    assert patched.json()["recurring_income_id"] == rec["id"]
    assert logged_client.delete(f"{URL}/{entry['id']}").status_code == 204
    # Apagar a entrada desmarca: dá para marcar de novo.
    assert logged_client.put(mark_url(rec["id"]), json={"amount_cents": 1}).status_code == 201


def test_closed_recurring(logged_client):
    rec = new_recurring(logged_client)
    logged_client.put(mark_url(rec["id"], 2026, 3), json={"amount_cents": 500000})
    assert logged_client.delete(f"{REC}/{rec['id']}").status_code == 204
    # Sem entrada naquele mês: 409. Com entrada: devolve a existente e dá para desmarcar.
    assert (
        logged_client.put(mark_url(rec["id"], 2026, 4), json={"amount_cents": 1}).status_code == 409
    )
    again = logged_client.put(mark_url(rec["id"], 2026, 3), json={"amount_cents": 1})
    assert again.status_code == 200
    assert logged_client.delete(mark_url(rec["id"], 2026, 3)).status_code == 204


def test_delete_never_received_recurring_forever(logged_client):
    active = new_recurring(logged_client)
    ended = new_recurring(logged_client, name="Bolsa")
    assert active["deletable"] is True
    assert logged_client.delete(f"{REC}/{ended['id']}").status_code == 204
    for rec in (active, ended):
        assert logged_client.delete(f"{REC}/{rec['id']}/forever").status_code == 204
    assert logged_client.get(f"{REC}?include_inactive=true").json() == []
    assert logged_client.delete(f"{REC}/{active['id']}/forever").status_code == 404


def test_received_recurring_cannot_be_deleted_but_reopens(logged_client):
    rec = new_recurring(logged_client)
    logged_client.put(mark_url(rec["id"]), json={"amount_cents": 500000})
    assert logged_client.get(REC).json()[0]["deletable"] is False
    assert logged_client.delete(f"{REC}/{rec['id']}").status_code == 204
    refused = logged_client.delete(f"{REC}/{rec['id']}/forever")
    assert refused.status_code == 409
    assert "Encerre" in refused.json()["detail"]
    back = logged_client.patch(f"{REC}/{rec['id']}", json={"active": True}).json()
    assert (back["active"], back["deletable"]) == (True, False)


def test_other_user_cannot_delete_recurring(logged_client, db_url):
    rec = new_recurring(logged_client)
    other = second_client(logged_client, db_url)
    assert other.delete(f"{REC}/{rec['id']}/forever").status_code == 404
    assert [r["id"] for r in logged_client.get(REC).json()] == [rec["id"]]


def test_mark_validation(logged_client):
    rec = new_recurring(logged_client)
    for month_url in [mark_url(rec["id"], 1999, 3), mark_url(rec["id"], 2101, 3)]:
        assert logged_client.put(month_url, json={"amount_cents": 1}).status_code == 422
    assert (
        logged_client.put(mark_url(rec["id"], 2026, 0), json={"amount_cents": 1}).status_code == 422
    )
    assert (
        logged_client.put(mark_url(rec["id"], 2026, 13), json={"amount_cents": 1}).status_code
        == 422
    )
    assert logged_client.delete(mark_url(rec["id"], 2026, 13)).status_code == 422
    for body in [{}, {"amount_cents": 0}, {"amount_cents": 1, "person_id": "x"}]:
        assert logged_client.put(mark_url(rec["id"]), json=body).status_code == 422, body


def test_person_comes_from_login(logged_client, db_url):
    new_income(logged_client)
    rec = new_recurring(logged_client)
    logged_client.put(mark_url(rec["id"]), json={"amount_cents": 1})
    me = person_id(logged_client)
    with psycopg.connect(db_url) as conn:
        owners = {r[0] for r in conn.execute("select person_id::text from income").fetchall()}
        owners |= {
            r[0] for r in conn.execute("select person_id::text from recurring_income").fetchall()
        }
    assert owners == {me}


def test_amount_ceiling(logged_client):
    client = logged_client
    assert new_income(client, amount_cents=100_000_000_001)[0].status_code == 422
    assert new_income(client, amount_cents=100_000_000_000)[0].status_code == 201
    assert client.post(REC, json={"name": "X", "day": 5, "amount_cents": 10**12}).status_code == 422


def test_make_recurring_counts_the_month_once(logged_client):
    body = new_income(logged_client, received_on="2026-03-31")[1]
    url = f"{URL}/{body['id']}/make-recurring"
    first = logged_client.post(url)
    assert first.status_code == 201
    made = first.json()
    assert (made["id"], made["year"], made["month"]) == (body["id"], 2026, 3)
    assert made["status"] == "conferido"
    [recurring] = logged_client.get(REC).json()
    assert recurring["id"] == made["recurring_income_id"]
    assert (recurring["name"], recurring["day"]) == ("Freela", 31)
    assert recurring["amount_cents"] == 35000

    march = logged_client.get(f"{URL}/month/2026/3").json()
    assert march["extras"] == []
    assert march["received_cents"] == march["expected_cents"] == 35000
    april = logged_client.get(f"{URL}/month/2026/4").json()
    assert (april["received_cents"], april["expected_cents"]) == (0, 35000)

    # Repetir o pedido (rede caiu na volta) não cadastra outra.
    again = logged_client.post(url)
    assert (again.status_code, again.json()) == (200, made)
    assert len(logged_client.get(REC).json()) == 1


def test_list_pending_until_confirmed(logged_client):
    old = new_income(logged_client, received_on="2026-03-01")[1]["id"]
    new = new_income(logged_client, received_on="2026-03-09")[1]["id"]
    done = new_income(logged_client, status="conferido")[1]["id"]

    def ids(query="?status=pendente"):
        return [i["id"] for i in logged_client.get(URL + query).json()]

    assert ids() == [new, old]
    assert set(ids("")) == {new, old, done}
    logged_client.patch(f"{URL}/{new}", json={"status": "conferido"})
    assert ids() == [old]
    assert logged_client.get(f"{URL}?status=outro").status_code == 422
