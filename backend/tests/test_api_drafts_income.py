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
