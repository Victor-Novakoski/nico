"""Arquivar e apagar meio de pagamento e tirar apelido. Dados inventados."""

from uuid import uuid4

import psycopg
import pytest

URL = "/api/payment-methods"
NOT_FOUND = "Meio de pagamento não encontrado"


def owner_id(client) -> str:
    return client.get("/api/me").json()["person_id"]


def create(client, name="Cartão Azul", kind="credito", alias=None):
    body = {"name": name, "owner_id": owner_id(client), "kind": kind}
    if kind == "credito":
        body.update(closing_day=12, due_day=6)
    method = client.post(URL, json=body).json()
    if alias:
        method = add_alias(client, method, alias).json()
    return method


def add_alias(client, method, alias):
    return client.post(f"{URL}/{method['id']}/aliases", json={"alias": alias})


def archive(client, method, value=True):
    return client.patch(f"{URL}/{method['id']}", json={"archived": value})


def ids(client, query=""):
    return [m["id"] for m in client.get(URL + query).json()]


def purchase_body(method, **fields):
    return {
        "id": str(uuid4()),
        "payment_method_id": method["id"],
        "description": "livro",
        "total_cents": 20001,
        "purchase_date": "2026-12-23",
        "installments": 1,
        **fields,
    }


def buy(client, method, **fields):
    body = purchase_body(method, **fields)
    response = client.post("/api/purchases", json=body)
    assert response.status_code == 201, response.text
    return body


def make_bill(client, method):
    body = {"name": "Internet", "due_day": 10, "amount_cents": 9000}
    response = client.post("/api/bills", json={**body, "payment_method_id": method["id"]})
    assert response.status_code == 201, response.text
    return response.json()


def set_default(client, method_id):
    return client.patch("/api/me/settings", json={"default_method_id": method_id})


@pytest.fixture
def card(logged_client):
    return create(logged_client, alias="roxo")


@pytest.fixture
def someone_elses(db_url):
    """Meio de outra pessoa, com apelido."""
    with psycopg.connect(db_url) as conn:
        person = conn.execute("insert into person (name) values ('Beltrano') returning id")
        person_id = person.fetchone()[0]
        method = conn.execute(
            "insert into payment_method (owner_person_id, name, kind)"
            " values (%s, 'Pix', 'pix') returning id",
            (person_id,),
        ).fetchone()[0]
        conn.execute(
            "insert into payment_method_alias (payment_method_id, owner_person_id, alias)"
            " values (%s, %s, 'verde')",
            (method, person_id),
        )
    return str(method)


def test_new_routes_require_login(client):
    assert client.delete(f"{URL}/{uuid4()}").status_code == 401
    assert client.delete(f"{URL}/{uuid4()}/aliases/x").status_code == 401


def test_someone_elses_method_is_always_404(logged_client, someone_elses, db_url):
    base = f"{URL}/{someone_elses}"
    responses = [
        logged_client.patch(base, json={"archived": True}),
        logged_client.patch(base, json={"archived": False}),
        logged_client.delete(base),
        logged_client.delete(f"{base}/aliases/verde"),
        logged_client.delete(f"{base}/aliases/nenhum"),
    ]
    for response in responses:
        assert response.status_code == 404
        assert response.json()["detail"] == NOT_FOUND
    assert ids(logged_client, "?include_archived=true") == []
    with psycopg.connect(db_url) as conn:
        assert conn.execute(
            "select archived_at from payment_method where id = %s", (someone_elses,)
        ).fetchone() == (None,)
        assert conn.execute("select alias from payment_method_alias").fetchall() == [("verde",)]


def test_archive_hides_from_the_list_and_can_be_undone(logged_client, card):
    response = archive(logged_client, card)
    assert response.status_code == 200
    assert response.json() == {**card, "archived": True}
    assert ids(logged_client) == []
    assert ids(logged_client, "?include_archived=true") == [card["id"]]
    assert archive(logged_client, card).status_code == 200  # repetir não dá erro
    assert archive(logged_client, card, False).json() == card
    assert archive(logged_client, card, False).status_code == 200
    assert ids(logged_client) == [card["id"]]


def test_null_archived_is_422(logged_client, card):
    assert archive(logged_client, card, None).status_code == 422


def test_cannot_archive_the_default(logged_client, card):
    assert set_default(logged_client, card["id"]).status_code == 200
    response = logged_client.patch(f"{URL}/{card['id']}", json={"archived": True, "name": "Outro"})
    assert response.status_code == 409
    assert "principal" in response.json()["detail"]
    assert logged_client.get(URL).json() == [card]  # nada muda


def test_cannot_archive_with_an_active_bill(logged_client, card):
    bill = make_bill(logged_client, card)
    response = archive(logged_client, card)
    assert response.status_code == 409
    assert "conta fixa" in response.json()["detail"]
    assert logged_client.delete(f"/api/bills/{bill['id']}").status_code == 204
    assert archive(logged_client, card).status_code == 200


def test_archiving_keeps_invoices_and_month(logged_client, card):
    buy(logged_client, card, installments=2)
    invoice_url = f"{URL}/{card['id']}/invoices/2027/2"
    invoice = logged_client.get(invoice_url).json()
    month = logged_client.get("/api/months/2027/2/summary").json()
    assert month["cards"][0]["total_cents"] == invoice["total_cents"]
    assert invoice["total_cents"] > 0
    assert archive(logged_client, card).status_code == 200
    assert logged_client.get(invoice_url).json() == invoice
    assert logged_client.get("/api/months/2027/2/summary").json() == month


def test_archived_card_leaves_the_months_without_an_invoice(logged_client, card):
    buy(logged_client, card)
    archive(logged_client, card)
    shown = [
        c["total_cents"]
        for month in range(1, 13)
        for c in logged_client.get(f"/api/months/2027/{month}/summary").json()["cards"]
    ]
    assert shown == [20001]


def test_archived_method_is_not_a_choice(logged_client, card):
    other = create(logged_client, name="Pix da casa", kind="pix")
    bill = make_bill(logged_client, other)
    purchase = buy(logged_client, other)
    archive(logged_client, card)

    assert logged_client.post("/api/purchases", json=purchase_body(card)).status_code == 422
    body = {"name": "Luz", "due_day": 5, "payment_method_id": card["id"]}
    assert logged_client.post("/api/bills", json=body).status_code == 422
    change = {"payment_method_id": card["id"]}
    assert logged_client.patch(f"/api/bills/{bill['id']}", json=change).status_code == 422
    assert logged_client.patch(f"/api/purchases/{purchase['id']}", json=change).status_code == 422
    assert set_default(logged_client, card["id"]).status_code == 422


def test_old_purchase_on_archived_method_can_still_be_edited(logged_client, card):
    body = buy(logged_client, card)
    archive(logged_client, card)
    url = f"/api/purchases/{body['id']}"
    assert logged_client.patch(url, json={"description": "revista"}).status_code == 200
    response = logged_client.patch(url, json={"payment_method_id": card["id"], "total_cents": 500})
    assert response.status_code == 200
    assert response.json()["total_cents"] == 500
    # Reenvio da fila offline com o mesmo id.
    assert logged_client.post("/api/purchases", json=body).status_code == 200


def test_reopening_a_bill_on_an_archived_method(logged_client, card):
    bill = make_bill(logged_client, card)
    url = f"/api/bills/{bill['id']}"
    assert logged_client.delete(url).status_code == 204
    archive(logged_client, card)

    for body in ({"active": True}, {"active": True, "payment_method_id": card["id"]}):
        response = logged_client.patch(url, json=body)
        assert response.status_code == 409
        assert "arquivado" in response.json()["detail"]
    other = create(logged_client, name="Pix da casa", kind="pix")
    response = logged_client.patch(url, json={"active": True, "payment_method_id": other["id"]})
    assert response.status_code == 200
    assert response.json()["active"] is True


def test_drafts_ignore_archived_name_and_alias(logged_client, card):
    archive(logged_client, card)
    for text in ("30 padaria no roxo", "30 padaria no cartão azul"):
        response = logged_client.post("/api/drafts/parse", json={"text": text})
        assert response.status_code == 200
        assert all(d["method_id"] is None for d in response.json()["drafts"])


def test_transcription_hint_ignores_archived(logged_client, card, db_url):
    from nico.routes.drafts import _hint

    create(logged_client, name="Pix da casa", kind="pix")
    archive(logged_client, card)
    with psycopg.connect(db_url) as conn:
        hint = _hint(conn, owner_id(logged_client))
    assert "Pix da casa" in hint
    assert "Azul" not in hint
    assert "roxo" not in hint


def test_delete_unused_method_with_its_aliases(logged_client, card, db_url):
    assert logged_client.delete(f"{URL}/{card['id']}").status_code == 204
    assert ids(logged_client, "?include_archived=true") == []
    with psycopg.connect(db_url) as conn:
        assert conn.execute("select count(*) from payment_method_alias").fetchone() == (0,)
    assert logged_client.delete(f"{URL}/{card['id']}").status_code == 404


def test_cannot_delete_method_with_purchase(logged_client, card):
    buy(logged_client, card)
    response = logged_client.delete(f"{URL}/{card['id']}")
    assert response.status_code == 409
    assert "Arquive" in response.json()["detail"]
    assert ids(logged_client) == [card["id"]]


@pytest.mark.parametrize("ended", [False, True])
def test_cannot_delete_method_with_bill(logged_client, card, ended):
    bill = make_bill(logged_client, card)
    if ended:
        logged_client.delete(f"/api/bills/{bill['id']}")
    response = logged_client.delete(f"{URL}/{card['id']}")
    assert response.status_code == 409
    assert "Arquive" in response.json()["detail"]


def test_cannot_delete_the_default(logged_client, card):
    set_default(logged_client, card["id"])
    response = logged_client.delete(f"{URL}/{card['id']}")
    assert response.status_code == 409
    assert "principal" in response.json()["detail"]
    assert ids(logged_client) == [card["id"]]


@pytest.mark.parametrize("written", ["roxo", "%20Rôxo%20"])
def test_delete_alias(logged_client, card, written):
    add_alias(logged_client, card, "azulzinho")
    response = logged_client.delete(f"{URL}/{card['id']}/aliases/{written}")
    assert response.status_code == 200
    assert response.json()["aliases"] == ["azulzinho"]


def test_delete_alias_with_slash(logged_client):
    method = create(logged_client, alias="c/c")
    response = logged_client.delete(f"{URL}/{method['id']}/aliases/c/c")
    assert response.status_code == 200
    assert response.json()["aliases"] == []


@pytest.mark.parametrize("alias", ["nenhum", "...", "%00"])
def test_delete_unknown_alias_is_404(logged_client, card, alias):
    response = logged_client.delete(f"{URL}/{card['id']}/aliases/{alias}")
    assert response.status_code == 404
    assert response.json()["detail"] == "Apelido não encontrado"


def test_collision_with_archived_method_says_so(logged_client, card):
    other = create(logged_client, name="Pix da casa", kind="pix")
    archive(logged_client, card)
    response = add_alias(logged_client, other, "Roxo")
    assert response.status_code == 409
    assert "arquivado" in response.json()["detail"]
