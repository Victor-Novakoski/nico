from datetime import date

import pytest

URL = "/api/drafts/parse"
TODAY = date(2026, 11, 25)

# `logged_client` (conftest) já cria e loga a usuária Fulana. Tudo aqui é inventado.


@pytest.fixture(autouse=True)
def _fixed_today(monkeypatch):
    monkeypatch.setattr("nico.routes.drafts.dates.today_sp", lambda: TODAY)


def parse(client, text):
    response = client.post(URL, json={"text": text})
    assert response.status_code == 200
    return response.json()


def test_income_sentence_becomes_entrada_draft(logged_client):
    body = parse(logged_client, "recebi 350 do cliente")
    assert body["understood"] is True
    assert body["origin"] == "rules"
    assert len(body["drafts"]) == 1
    draft = body["drafts"][0]
    assert draft["kind"] == "entrada"
    assert draft["amount_cents"] == 35000
    assert draft["person_id"] == logged_client.get("/api/me").json()["person_id"]
    assert draft["purchase_date"] == "2026-11-25"
    assert draft["method_id"] is None
    assert draft["installments"] == 1


def test_expense_sentence_keeps_kind_gasto(logged_client):
    body = parse(logged_client, "15 de pão")
    assert body["understood"] is True
    assert [d["kind"] for d in body["drafts"]] == ["gasto"]
    assert body["drafts"][0]["amount_cents"] == 1500


def test_mixed_sentence_does_not_error(logged_client):
    body = parse(logged_client, "recebi 350 do cliente; 15 de pão")
    assert "drafts" in body
    assert all(d["kind"] in ("gasto", "entrada") for d in body["drafts"])


def test_income_draft_has_spans_for_amount_and_description(logged_client):
    text = "recebi 350 do cliente"
    draft = parse(logged_client, text)["drafts"][0]
    spans = {s["field"]: text[s["start"] : s["end"]] for s in draft["spans"]}
    assert spans["amount_cents"] == "350"
    assert draft["description"]
    assert spans["description"].lower() == draft["description"].lower()
    assert set(spans) <= {"amount_cents", "description"}


def test_monthly_income_says_the_day_and_where_it_was_read(logged_client):
    text = "Meu salário todo mês é R$ 3.000. Ele cai todo dia, R$ 10."
    body = parse(logged_client, text)
    assert len(body["drafts"]) == 1
    draft = body["drafts"][0]
    assert (draft["kind"], draft["description"]) == ("entrada", "salário")
    assert (draft["amount_cents"], draft["recurring_day"]) == (300000, 10)
    assert draft["purchase_date"] == "2026-11-10"
    assert draft["sources"]["recurring_day"] == draft["sources"]["purchase_date"] == "frase"
    spans = {s["field"]: text[s["start"] : s["end"]] for s in draft["spans"]}
    assert spans["recurring_day"] == "todo dia, R$ 10"
    assert spans["amount_cents"] == "R$ 3.000"


def test_income_without_a_day_is_a_default_and_workday_is_a_doubt(logged_client):
    draft = parse(logged_client, "recebi 3000 de salário fixo")["drafts"][0]
    assert draft["recurring_day"] == 25
    assert draft["sources"]["recurring_day"] == "padrao"
    draft = parse(logged_client, "recebo 3000 de salário todo quinto dia útil")["drafts"][0]
    assert draft["missing"] == ["recurring_day"]
    draft = parse(logged_client, "recebi 350 do cliente")["drafts"][0]
    assert draft["recurring_day"] is None


def test_income_and_expense_in_the_same_sentence(logged_client):
    body = parse(logged_client, "Recebi 3000 de salário e gastei 50 no mercado")
    assert body["origin"] == "rules"
    assert [(d["kind"], d["amount_cents"], d["description"]) for d in body["drafts"]] == [
        ("entrada", 300000, "salário"),
        ("gasto", 5000, "mercado"),
    ]


def test_mixed_sentence_spans_point_into_the_whole_sentence(logged_client):
    text = "gastei 50 no mercado e recebi 3000 de salário, cai todo dia 5"
    drafts = parse(logged_client, text)["drafts"]
    spans = [{s["field"]: text[s["start"] : s["end"]] for s in d["spans"]} for d in drafts]
    assert spans == [
        {"amount_cents": "50", "description": "mercado"},
        {"amount_cents": "3000", "description": "salário", "recurring_day": "todo dia 5"},
    ]


def test_income_piece_that_cannot_be_read_waits_for_the_value(logged_client):
    text = "gastei 50 no mercado e recebi o salário"
    income = parse(logged_client, text)["drafts"][1]
    assert (income["kind"], income["amount_cents"]) == ("entrada", 0)
    assert income["missing"] == ["amount_cents"]
    assert "amount_cents" not in income["sources"]
