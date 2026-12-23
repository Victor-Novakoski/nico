from datetime import date

import psycopg
import pytest
from test_api_income_month import buy
from test_api_month_categories import category

URL = "/api/drafts/parse"
TODAY = date(2026, 11, 25)

# `logged_client` (conftest) já cria e loga a usuária Fulana. Tudo aqui é inventado.


@pytest.fixture(autouse=True)
def _fixed_today(monkeypatch):
    monkeypatch.setattr("nico.routes.drafts.dates.today_sp", lambda: TODAY)


def create_method(client, name, kind, alias=None):
    body = {"name": name, "owner_id": client.get("/api/me").json()["person_id"], "kind": kind}
    if kind == "credito":
        body.update(closing_day=10, due_day=17)
    response = client.post("/api/payment-methods", json=body)
    assert response.status_code == 201
    method = response.json()
    if alias:
        added = client.post(f"/api/payment-methods/{method['id']}/aliases", json={"alias": alias})
        assert added.status_code == 201
    return method


def parse(client, text):
    response = client.post(URL, json={"text": text})
    assert response.status_code == 200
    return response.json()


def test_requires_login(client):
    assert client.post(URL, json={"text": "10 pão"}).status_code == 401


def test_simple_sentence_with_alias(logged_client):
    method = create_method(logged_client, "Cartão Roxo", "credito", alias="roxo")
    body = parse(logged_client, "120 no mercado no roxo 3x")
    assert body["understood"] is True
    assert body["drafts"] == [
        {
            "kind": "gasto",
            "description": "mercado",
            "amount_cents": 12000,
            "method_id": method["id"],
            "method_type": "credito",
            "person_id": logged_client.get("/api/me").json()["person_id"],
            "purchase_date": "2026-11-25",
            "installments": 3,
            "category_id": None,
            "recurring_day": None,
            "first_installment": None,
            "missing": [],
            "looks_recurring": False,
            "sources": {
                "amount_cents": "frase",
                "description": "frase",
                "method_id": "frase",
                "person_id": "padrao",
                "purchase_date": "padrao",
                "installments": "frase",
            },
            "spans": [
                {"field": "amount_cents", "start": 0, "end": 3},
                {"field": "description", "start": 7, "end": 14},
                {"field": "method_id", "start": 18, "end": 22},
                {"field": "installments", "start": 23, "end": 25},
            ],
        }
    ]


def test_method_name_works_as_alias_and_date_from_phrase(logged_client):
    method = create_method(logged_client, "Cartão Roxo", "credito")
    draft = parse(logged_client, "50 farmácia cartão roxo ontem")["drafts"][0]
    assert draft["method_id"] == method["id"]
    assert draft["purchase_date"] == "2026-11-24"
    assert draft["sources"]["purchase_date"] == "frase"
    assert draft["installments"] == 1
    assert draft["sources"]["installments"] == "padrao"


def test_two_expenses_separated_by_semicolon(logged_client):
    create_method(logged_client, "Cartão Roxo", "credito", alias="roxo")
    pix = create_method(logged_client, "Pix da casa", "pix", alias="pix")
    body = parse(logged_client, "120 mercado no roxo; 15 pão no pix")
    assert body["understood"] is True
    assert [d["amount_cents"] for d in body["drafts"]] == [12000, 1500]
    assert body["drafts"][1]["method_id"] == pix["id"]
    assert body["drafts"][1]["method_type"] == "pix"


def test_unknown_method_is_missing(logged_client):
    body = parse(logged_client, "30 padaria no cartão verde")
    draft = body["drafts"][0]
    assert body["understood"] is True
    assert draft["method_id"] is None
    assert draft["method_type"] is None
    assert "method_id" in draft["missing"]
    assert "card_id" not in draft["missing"]
    assert "method_id" not in draft["sources"]


def test_cash_method_with_installments_is_doubtful(logged_client):
    create_method(logged_client, "Débito do banco", "debito", alias="debito")
    draft = parse(logged_client, "90 sapato no debito 3x")["drafts"][0]
    assert draft["method_type"] == "debito"
    assert draft["installments"] == 1
    assert "installments" in draft["missing"]
    assert draft["sources"]["installments"] == "padrao"


def set_default(client, method_id):
    response = client.patch("/api/me/settings", json={"default_method_id": method_id})
    assert response.status_code == 200


def test_default_method_fills_missing_method(logged_client):
    method = create_method(logged_client, "Cartão Roxo", "credito")
    set_default(logged_client, method["id"])
    draft = parse(logged_client, "40 padaria")["drafts"][0]
    assert draft["method_id"] == method["id"]
    assert draft["method_type"] == "credito"
    assert draft["sources"]["method_id"] == "padrao"
    assert "method_id" not in draft["missing"]


def test_without_default_method_stays_missing(logged_client):
    create_method(logged_client, "Cartão Roxo", "credito")
    draft = parse(logged_client, "40 padaria")["drafts"][0]
    assert draft["method_id"] is None
    assert draft["method_type"] is None
    assert "method_id" in draft["missing"]
    assert "method_id" not in draft["sources"]


def test_method_from_sentence_beats_default(logged_client):
    roxo = create_method(logged_client, "Cartão Roxo", "credito", alias="roxo")
    pix = create_method(logged_client, "Pix da casa", "pix")
    set_default(logged_client, pix["id"])
    draft = parse(logged_client, "40 padaria no roxo")["drafts"][0]
    assert draft["method_id"] == roxo["id"]
    assert draft["method_type"] == "credito"
    assert draft["sources"]["method_id"] == "frase"
    assert "method_id" not in draft["missing"]


def test_cash_default_with_installments_is_doubtful(logged_client):
    pix = create_method(logged_client, "Pix da casa", "pix")
    set_default(logged_client, pix["id"])
    draft = parse(logged_client, "90 sapato 3x")["drafts"][0]
    assert draft["method_id"] == pix["id"]
    assert draft["method_type"] == "pix"
    assert draft["installments"] == 1
    assert "installments" in draft["missing"]
    assert draft["sources"]["installments"] == "padrao"


def test_person_is_logged_user_marked_default(logged_client):
    person_id = logged_client.get("/api/me").json()["person_id"]
    draft = parse(logged_client, "40 padaria")["drafts"][0]
    assert draft["person_id"] == person_id
    assert draft["sources"]["person_id"] == "padrao"


def test_every_default_value_is_marked(logged_client):
    method = create_method(logged_client, "Cartão Roxo", "credito")
    set_default(logged_client, method["id"])
    for text in ["40 padaria", "40 padaria ontem", "40 padaria 2x"]:
        draft = parse(logged_client, text)["drafts"][0]
        for field in ["amount_cents", "method_id", "person_id", "purchase_date", "installments"]:
            assert draft[field] is not None
            assert field in draft["sources"], field


def test_not_understood(logged_client):
    assert parse(logged_client, "comprei umas coisas por aí") == {
        "understood": False,
        "drafts": [],
        "origin": None,
        "fallback": "form",
        "fallback_kind": "gasto",
        "fallback_reason": None,
        "left_out": [],
    }


@pytest.mark.parametrize("text", ["", "   ", "x" * 501])
def test_invalid_text_is_422(logged_client, text):
    assert logged_client.post(URL, json={"text": text}).status_code == 422
    assert logged_client.post(URL, json={}).status_code == 422


def test_writes_nothing(logged_client, auth_env):
    create_method(logged_client, "Cartão Roxo", "credito", alias="roxo")

    def counts():
        with psycopg.connect(auth_env) as conn:
            tables = [
                r[0]
                for r in conn.execute(
                    "select tablename from pg_tables where schemaname = 'public'"
                    " and tablename <> 'schema_migrations' order by 1"
                )
            ]
            return {t: conn.execute(f'select count(*) from "{t}"').fetchone()[0] for t in tables}

    before = counts()
    parse(logged_client, "120 mercado no roxo 2x")
    parse(logged_client, "texto sem valor")
    assert counts() == before


def test_card_machine_prefix_removed_and_history_suggests_category(logged_client):
    card = create_method(logged_client, "Cartão Roxo", "credito")
    bakery = category(logged_client, "Lanches")
    buy(logged_client, card["id"], description="padaria", status="conferido", category_id=bakery)
    [draft] = parse(logged_client, "35 PAG*Padaria Sol")["drafts"]
    assert draft["description"] == "Padaria Sol"
    assert draft["category_id"] == bakery
    assert draft["sources"]["category_id"] == "historico"


def test_ongoing_parcels_do_not_fall_on_a_cash_default(logged_client):
    pix = create_method(logged_client, "Pix", "pix")
    changed = logged_client.patch("/api/me/settings", json={"default_method_id": pix["id"]})
    assert changed.status_code == 200
    card = create_method(logged_client, "Cartão Azul", "credito", alias="azul")
    text = "Tênis 450, 9 de 10"
    [draft] = parse(logged_client, text)["drafts"]
    assert (draft["first_installment"], draft["installments"]) == (9, 10)
    assert (draft["amount_cents"], draft["method_id"]) == (45000, None)
    assert draft["missing"] == ["method_id"]
    span = next(s for s in draft["spans"] if s["field"] == "installments")
    assert text[span["start"] : span["end"]] == "9 de 10"

    [draft] = parse(logged_client, "Tênis 450, 9 de 10 no azul")["drafts"]
    assert (draft["method_id"], draft["missing"]) == (card["id"], [])

    # À vista não parcela (decisão 010): fica a dúvida.
    [draft] = parse(logged_client, "Tênis 450, 9 de 10 no pix")["drafts"]
    assert (draft["first_installment"], draft["installments"]) == (None, 1)
    assert draft["missing"] == ["installments"]


def test_what_was_read_is_kept_when_a_piece_is_not(logged_client):
    body = parse(logged_client, "50 no mercado, 15 pães 20")
    assert (body["understood"], body["fallback"]) == (True, None)
    first, second = body["drafts"]
    assert (first["description"], first["amount_cents"]) == ("mercado", 5000)
    assert (second["description"], second["amount_cents"]) == ("15 pães 20", 0)
    assert "amount_cents" in second["missing"]


def test_recurring_and_shares_reach_the_screen(logged_client):
    create_method(logged_client, "Azul", "credito")
    draft = parse(logged_client, "40 Netflix por mês no azul")["drafts"][0]
    assert (draft["description"], draft["looks_recurring"]) == ("Netflix", True)
    draft = parse(logged_client, "120 mercado no azul, metade com a Fulana")["drafts"][0]
    assert (draft["description"], draft["missing"]) == ("mercado", ["shares"])


def test_refund_asks_for_no_expense_form(logged_client):
    for rules_only in (False, True):
        response = logged_client.post(
            "/api/drafts/parse",
            json={"text": "estorno de 50 no mercado", "rules_only": rules_only},
        )
        assert response.status_code == 200
        body = response.json()
        assert (body["understood"], body["drafts"]) == (False, [])
        assert (body["fallback"], body["fallback_reason"]) == ("form", "estorno")
    income = parse(logged_client, "recebi 50 de reembolso")["drafts"][0]
    assert income["kind"] == "entrada"
