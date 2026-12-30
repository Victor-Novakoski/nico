import uuid

import psycopg
from fastapi.testclient import TestClient

from nico.auth import hash_password

URL = "/api/bills"


def person_id(client) -> str:
    return client.get("/api/me").json()["person_id"]


def make_method(client, kind="credito") -> str:
    body = {"name": "Cartão Azul", "owner_id": person_id(client), "kind": kind}
    if kind == "credito":
        body.update(closing_day=10, due_day=17)
    response = client.post("/api/payment-methods", json=body)
    assert response.status_code == 201
    return response.json()["id"]


def make_group(db_url, client) -> str:
    with psycopg.connect(db_url) as conn:
        group_id = conn.execute(
            "insert into expense_group (name, created_by_person_id) values ('Casa', %s)"
            " returning id",
            (person_id(client),),
        ).fetchone()[0]
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'dono')",
            (group_id, person_id(client)),
        )
    return str(group_id)


def make_person(client, group_id, name="Beltrano") -> str:
    return client.post("/api/people", json={"name": name, "group_id": group_id}).json()["id"]


def post(client, method, **fields):
    body = {"name": "Internet", "due_day": 10, "amount_cents": 9990, "payment_method_id": method}
    body.update(fields)
    return client.post(URL, json=body)


def test_requires_login(client):
    some = str(uuid.uuid4())
    assert client.get(URL).status_code == 401
    assert client.post(URL, json={}).status_code == 401
    assert client.patch(f"{URL}/{some}", json={"active": False}).status_code == 401
    assert client.delete(f"{URL}/{some}").status_code == 401
    assert client.delete(f"{URL}/{some}/forever").status_code == 401


def test_create_fixed_bill_is_100_percent_mine(logged_client):
    client = logged_client
    response = post(client, make_method(client))
    assert response.status_code == 201
    bill = response.json()
    assert bill["name"] == "Internet"
    assert bill["amount_cents"] == 9990
    assert bill["active"] is True
    assert bill["group_id"] is None
    assert bill["created_by_person_id"] == person_id(client)
    assert bill["shares"] == [{"person_id": person_id(client), "weight": 1}]


def test_create_varying_bill(logged_client):
    client = logged_client
    bill = post(client, make_method(client), name="Luz", amount_cents=None).json()
    assert bill["amount_cents"] is None
    assert post(client, make_method(client), name="Água").status_code == 201


def test_create_with_installments(logged_client):
    client = logged_client
    method = make_method(client)
    response = post(
        client, method, installments_total=6, start_year=2026, start_month=3, name="Sofá"
    )
    assert response.status_code == 201
    bill = response.json()
    assert (bill["installments_total"], bill["start_year"], bill["start_month"]) == (6, 2026, 3)
    # Parcelas sem o mês de início: recusado.
    assert post(client, method, installments_total=6).status_code == 422
    assert post(client, method, start_year=2026, start_month=3).status_code == 422
    zero = post(client, method, installments_total=0, start_year=2026, start_month=3)
    assert zero.status_code == 422


def test_invalid_fields(logged_client):
    client = logged_client
    method = make_method(client)
    assert post(client, method, due_day=32).status_code == 422
    assert post(client, method, due_day=0).status_code == 422
    assert post(client, method, amount_cents=-1).status_code == 422
    assert post(client, method, name="  ").status_code == 422


def test_unknown_method_and_group_are_422(logged_client):
    client = logged_client
    assert post(client, str(uuid.uuid4())).status_code == 422
    method = make_method(client)
    assert post(client, method, group_id=str(uuid.uuid4())).status_code == 422


def test_group_bill_shares(logged_client, db_url):
    client = logged_client
    method = make_method(client)
    group = make_group(db_url, client)
    other = make_person(client, group)
    shares = [{"person_id": person_id(client), "weight": 1}, {"person_id": other, "weight": 2}]
    bill = post(client, method, group_id=group, shares=shares).json()
    assert {s["person_id"]: s["weight"] for s in bill["shares"]} == {
        person_id(client): 1,
        other: 2,
    }
    assert bill["group_id"] == group


def test_group_bill_without_shares_splits_equally(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    other = make_person(client, group)
    bill = post(client, make_method(client), group_id=group).json()
    assert {s["person_id"]: s["weight"] for s in bill["shares"]} == {
        person_id(client): 1,
        other: 1,
    }


def test_patch_with_empty_shares_is_422(logged_client):
    client = logged_client
    bill = post(client, make_method(client)).json()
    assert client.patch(f"{URL}/{bill['id']}", json={"shares": []}).status_code == 422
    assert client.get(URL).json()[0]["shares"] == bill["shares"]


def test_invalid_shares_are_422(logged_client, db_url):
    client = logged_client
    method = make_method(client)
    group = make_group(db_url, client)
    other = make_person(client, group)
    outsider = str(uuid.uuid4())
    me = person_id(client)
    # Pessoa que não existe / fora do grupo.
    bad = [{"person_id": outsider, "weight": 1}]
    assert post(client, method, group_id=group, shares=bad).status_code == 422
    # Repetida, peso zero.
    dup = [{"person_id": other, "weight": 1}, {"person_id": other, "weight": 1}]
    assert post(client, method, group_id=group, shares=dup).status_code == 422
    assert post(client, method, shares=[{"person_id": me, "weight": 0}]).status_code == 422
    # Conta pessoal dividida com outra pessoa.
    assert post(client, method, shares=[{"person_id": other, "weight": 1}]).status_code == 422
    # Pessoal só com a própria pessoa: vale.
    assert post(client, method, shares=[{"person_id": me, "weight": 3}]).status_code == 201


def test_patch_bill(logged_client, db_url):
    client = logged_client
    method = make_method(client)
    bill = post(client, method).json()
    url = f"{URL}/{bill['id']}"
    response = client.patch(url, json={"name": "Internet fibra", "amount_cents": None})
    assert response.status_code == 200
    assert response.json()["name"] == "Internet fibra"
    assert response.json()["amount_cents"] is None
    assert response.json()["due_day"] == 10
    assert client.patch(url, json={}).status_code == 422
    assert client.patch(url, json={"due_day": 40}).status_code == 422
    assert client.patch(url, json={"payment_method_id": str(uuid.uuid4())}).status_code == 422
    assert client.patch(url, json={"installments_total": 3}).status_code == 422
    ok = client.patch(url, json={"installments_total": 3, "start_year": 2026, "start_month": 5})
    assert ok.status_code == 200
    group = make_group(db_url, client)
    other = make_person(client, group)
    gbill = post(client, method, group_id=group).json()
    shares = [{"person_id": other, "weight": 4}]
    patched = client.patch(f"{URL}/{gbill['id']}", json={"shares": shares}).json()
    assert patched["shares"] == [{"person_id": other, "weight": 4}]
    outside = [{"person_id": str(uuid.uuid4()), "weight": 1}]
    assert client.patch(f"{URL}/{gbill['id']}", json={"shares": outside}).status_code == 422


def test_deactivate_and_list_only_active(logged_client):
    client = logged_client
    method = make_method(client)
    keep = post(client, method, name="Aluguel").json()
    gone = post(client, method, name="Streaming").json()
    assert client.delete(f"{URL}/{gone['id']}").status_code == 204
    assert [b["id"] for b in client.get(URL).json()] == [keep["id"]]
    everything = client.get(URL, params={"include_inactive": "true"}).json()
    assert {b["id"]: b["active"] for b in everything} == {keep["id"]: True, gone["id"]: False}
    # Reativar pelo PATCH.
    assert client.patch(f"{URL}/{gone['id']}", json={"active": True}).json()["active"] is True
    assert client.delete(f"{URL}/{uuid.uuid4()}").status_code == 404


def test_other_user_cannot_see_or_change(logged_client, db_url):
    client = logged_client
    bill = post(client, make_method(client)).json()
    with psycopg.connect(db_url) as conn:
        other_id = conn.execute(
            "insert into person (name) values ('Ciclano') returning id"
        ).fetchone()[0]
        conn.execute(
            "insert into app_user (person_id, email, password_hash) values (%s, %s, %s)",
            (other_id, "ciclano@example.com", hash_password("senha-inventada-2")),
        )
    other = TestClient(client.app, base_url="https://testserver")
    login = other.post(
        "/api/login", json={"email": "ciclano@example.com", "password": "senha-inventada-2"}
    )
    assert login.status_code == 200
    assert other.get(URL).json() == []
    assert other.get(URL, params={"include_inactive": "true"}).json() == []
    url = f"{URL}/{bill['id']}"
    assert other.patch(url, json={"name": "X"}).status_code == 404
    assert other.delete(url).status_code == 404
    assert client.get(URL).json()[0]["active"] is True


def test_numeric_ceilings(logged_client):
    client = logged_client
    method = make_method(client)
    me = person_id(client)
    assert post(client, method, amount_cents=100_000_000_001).status_code == 422
    inst = {"start_year": 2026, "start_month": 3}
    assert post(client, method, installments_total=601, **inst).status_code == 422
    assert post(client, method, shares=[{"person_id": me, "weight": 1001}]).status_code == 422
    many = [{"person_id": str(uuid.uuid4()), "weight": 1} for _ in range(51)]
    assert post(client, method, shares=many).status_code == 422
    bill = post(client, method).json()
    url = f"{URL}/{bill['id']}"
    assert client.patch(url, json={"amount_cents": 100_000_000_001}).status_code == 422
    assert client.patch(url, json={"shares": many}).status_code == 422


def _second_member(client, db_url, group_id):
    """Cria Ciclano, entra no grupo e devolve (client logado, person_id)."""
    with psycopg.connect(db_url) as conn:
        other_id = conn.execute(
            "insert into person (name) values ('Ciclano') returning id"
        ).fetchone()[0]
        conn.execute(
            "insert into app_user (person_id, email, password_hash) values (%s, %s, %s)",
            (other_id, "ciclano@example.com", hash_password("senha-inventada-2")),
        )
        conn.execute(
            "insert into group_member (group_id, person_id, role) values (%s, %s, 'membro')",
            (group_id, other_id),
        )
    other = TestClient(client.app, base_url="https://testserver")
    login = other.post(
        "/api/login", json={"email": "ciclano@example.com", "password": "senha-inventada-2"}
    )
    assert login.status_code == 200
    return other


def _creator_leaves(client, db_url, group_id):
    # Sem saldo, sair é só apagar a participação.
    with psycopg.connect(db_url) as conn:
        conn.execute(
            "delete from group_member where group_id = %s and person_id = %s",
            (group_id, person_id(client)),
        )


def _is_active(db_url, bill_id) -> bool:
    with psycopg.connect(db_url) as conn:
        return conn.execute(
            "select active from recurring_bill where id = %s", (bill_id,)
        ).fetchone()[0]


def test_member_ends_group_bill_after_creator_left(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    bill = post(client, make_method(client), group_id=group).json()
    other = _second_member(client, db_url, group)
    _creator_leaves(client, db_url, group)
    assert other.delete(f"{URL}/{bill['id']}").status_code == 204
    assert _is_active(db_url, bill["id"]) is False


def test_member_cannot_end_group_bill_while_creator_is_in(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    bill = post(client, make_method(client), group_id=group).json()
    other = _second_member(client, db_url, group)
    assert other.delete(f"{URL}/{bill['id']}").status_code == 404
    assert _is_active(db_url, bill["id"]) is True


def test_member_cannot_edit_group_bill_after_creator_left(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    bill = post(client, make_method(client), group_id=group).json()
    other = _second_member(client, db_url, group)
    _creator_leaves(client, db_url, group)
    assert other.patch(f"{URL}/{bill['id']}", json={"name": "X"}).status_code == 404
    assert other.patch(f"{URL}/{bill['id']}", json={"active": False}).status_code == 404
    assert _is_active(db_url, bill["id"]) is True


def _pay(client, bill_id) -> None:
    response = client.put(f"{URL}/{bill_id}/payments/2026/3", json={"amount_cents": 9990})
    assert response.status_code == 201


def _exists(db_url, bill_id) -> bool:
    with psycopg.connect(db_url) as conn:
        return (
            conn.execute("select 1 from recurring_bill where id = %s", (bill_id,)).fetchone()
            is not None
        )


def test_delete_never_paid_bill_forever(logged_client, db_url):
    client = logged_client
    method = make_method(client, "pix")
    active = post(client, method).json()
    ended = post(client, method, name="Luz").json()
    assert active["deletable"] is True
    assert client.delete(f"{URL}/{ended['id']}").status_code == 204
    for bill in (active, ended):
        assert client.delete(f"{URL}/{bill['id']}/forever").status_code == 204
        assert _exists(db_url, bill["id"]) is False
    assert client.delete(f"{URL}/{active['id']}/forever").status_code == 404


def test_paid_bill_cannot_be_deleted_but_reopens(logged_client, db_url):
    client = logged_client
    bill = post(client, make_method(client, "pix")).json()
    _pay(client, bill["id"])
    assert client.get(URL).json()[0]["deletable"] is False
    assert client.delete(f"{URL}/{bill['id']}").status_code == 204
    refused = client.delete(f"{URL}/{bill['id']}/forever")
    assert refused.status_code == 409
    assert "Encerre" in refused.json()["detail"]
    assert _exists(db_url, bill["id"]) is True
    back = client.patch(f"{URL}/{bill['id']}", json={"active": True}).json()
    assert (back["active"], back["deletable"]) == (True, False)


def test_only_who_edits_deletes_group_bill(logged_client, db_url):
    client = logged_client
    group = make_group(db_url, client)
    bill = post(client, make_method(client), group_id=group).json()
    other = _second_member(client, db_url, group)  # só lê
    url = f"{URL}/{bill['id']}/forever"
    assert other.delete(url).status_code == 404
    _creator_leaves(client, db_url, group)
    assert client.delete(url).status_code == 404  # quem saiu do grupo
    assert other.delete(url).status_code == 404
    assert _exists(db_url, bill["id"]) is True


def test_other_user_cannot_delete_personal_bill(logged_client, db_url):
    client = logged_client
    bill = post(client, make_method(client)).json()
    group = make_group(db_url, client)
    other = _second_member(client, db_url, group)
    assert other.delete(f"{URL}/{bill['id']}/forever").status_code == 404
    assert _exists(db_url, bill["id"]) is True
