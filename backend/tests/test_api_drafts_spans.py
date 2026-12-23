from datetime import date

import pytest

from nico.ai.cascade import Cascade
from nico.ai.schema import ExtractedItem, Extraction
from nico.routes.drafts import get_cascade

URL = "/api/drafts/parse"
TODAY = date(2026, 11, 25)

# Tudo inventado. `logged_client` (conftest) já cria e loga a usuária Fulana.


@pytest.fixture(autouse=True)
def _fixed_today(monkeypatch):
    monkeypatch.setattr("nico.routes.drafts.dates.today_sp", lambda: TODAY)


class FakeProvider:
    def __init__(self, result):
        self.result = result

    def extract(self, text, context):
        return self.result


@pytest.fixture
def use_ai(logged_client):
    from nico.app import app

    def install(result):
        app.dependency_overrides[get_cascade] = lambda: Cascade([("fake", FakeProvider(result))])

    yield install
    app.dependency_overrides.pop(get_cascade, None)


def create_card(client, name, alias):
    body = {
        "name": name,
        "owner_id": client.get("/api/me").json()["person_id"],
        "kind": "credito",
        "closing_day": 10,
        "due_day": 17,
    }
    method = client.post("/api/payment-methods", json=body).json()
    client.post(f"/api/payment-methods/{method['id']}/aliases", json={"alias": alias})
    return method


def parse(client, text):
    response = client.post(URL, json={"text": text})
    assert response.status_code == 200
    return response.json()


def texts(text, draft):
    return {s["field"]: text[s["start"] : s["end"]] for s in draft["spans"]}


def test_rules_spans_in_two_drafts(logged_client):
    create_card(logged_client, "Cartão Azul", "azul")
    text = "120 no mercado no Azul em 3x; 15 de pão"
    first, second = parse(logged_client, text)["drafts"]
    assert texts(text, first) == {
        "amount_cents": "120",
        "description": "mercado",
        "method_id": "Azul",
        "installments": "3x",
    }
    # Sem meio nem parcelas na frase: só valor e descrição, nas posições do 2º trecho.
    assert texts(text, second) == {"amount_cents": "15", "description": "pão"}


def test_default_method_has_no_span(logged_client):
    card = create_card(logged_client, "Cartão Azul", "azul")
    logged_client.patch("/api/me/settings", json={"default_method_id": card["id"]})
    text = "15 pão"
    [draft] = parse(logged_client, text)["drafts"]
    assert draft["sources"]["method_id"] == "padrao"
    assert set(texts(text, draft)) == {"amount_cents", "description"}


def test_ai_spans_found_by_code(logged_client, use_ai):
    create_card(logged_client, "Cartão Roxo", "roxo")
    logged_client.patch("/api/me/settings", json={"ai_enabled": True})
    text = "paguei o mercado ontem no roxo, 120 reais"
    use_ai(
        Extraction(
            items=[
                ExtractedItem(
                    description="Mercado", amount_text="120 reais", method="roxo", date_text="ontem"
                )
            ]
        )
    )
    [draft] = parse(logged_client, text)["drafts"]
    assert texts(text, draft) == {
        "amount_cents": "120",
        "description": "mercado",
        "method_id": "roxo",
    }


def test_ai_text_not_in_phrase_has_no_span(logged_client, use_ai):
    logged_client.patch("/api/me/settings", json={"ai_enabled": True})
    use_ai(Extraction(items=[ExtractedItem(description="padaria", amount_text="99")]))
    [draft] = parse(logged_client, "paguei o mercado ontem")["drafts"]
    assert "amount_cents" in draft["missing"]  # valor que a frase não diz é recusado
    assert draft["spans"] == []


def test_card_machine_prefix_is_not_underlined(logged_client, use_ai):
    text = "35 PAG*Padaria Sol"
    [draft] = parse(logged_client, text)["drafts"]
    assert texts(text, draft) == {"amount_cents": "35", "description": "Padaria Sol"}

    logged_client.patch("/api/me/settings", json={"ai_enabled": True})
    use_ai(Extraction(items=[ExtractedItem(description="PAG*Padaria Sol", amount_text="35 reais")]))
    text = "paguei na PAG*Padaria Sol 35 reais"
    [draft] = parse(logged_client, text)["drafts"]
    assert texts(text, draft) == {"amount_cents": "35", "description": "Padaria Sol"}


def test_spelled_amount_and_installments_are_underlined(logged_client, use_ai):
    create_card(logged_client, "Cartão Azul", "azul")
    text = "Vinte de pão no azul; cento e vinte no mercado no azul em três vezes"
    bread, market = parse(logged_client, text)["drafts"]
    assert texts(text, bread) == {
        "amount_cents": "Vinte",
        "description": "pão",
        "method_id": "azul",
    }
    assert texts(text, market) == {
        "amount_cents": "cento e vinte",
        "description": "mercado",
        "method_id": "azul",
        "installments": "três vezes",
    }
    assert market["installments"] == 3
    assert market["sources"]["installments"] == "frase"
    assert bread["sources"]["installments"] == "padrao"

    logged_client.patch("/api/me/settings", json={"ai_enabled": True})
    items = [
        ExtractedItem(description="mercado", amount_text="cento e vinte", method="azul"),
        ExtractedItem(description="padaria", amount_text="quinze reais"),
    ]
    use_ai(Extraction(items=items))
    text = "cento e vinte no mercado e quinze reais na padaria no azul"
    market, bakery = parse(logged_client, text)["drafts"]
    assert texts(text, market)["amount_cents"] == "cento e vinte"
    assert texts(text, bakery)["amount_cents"] == "quinze reais"


def test_spans_of_expenses_joined_in_one_sentence(logged_client):
    create_card(logged_client, "Cartão Azul", "azul")
    text = "ontem vinte no azul de pão e 10 de café, 10 de café; 30 gás e 40 água"
    drafts = parse(logged_client, text)["drafts"]
    amounts = [s for d in drafts for s in d["spans"] if s["field"] == "amount_cents"]
    assert [text[s["start"] : s["end"]] for s in amounts] == ["vinte", "10", "10", "30", "40"]
    assert [s["start"] for s in amounts] == sorted({s["start"] for s in amounts})
    assert [d["sources"]["purchase_date"] for d in drafts] == ["frase"] * 3 + ["padrao"] * 2
    assert [d["purchase_date"] for d in drafts[:3]] == ["2026-11-24"] * 3
    assert texts(text, drafts[2]) == {"amount_cents": "10", "description": "café"}


def test_method_said_in_the_first_expense_leaves_others_on_default(logged_client):
    create_card(logged_client, "Cartão Azul", "azul")
    other = create_card(logged_client, "Cartão Roxo", "roxo")
    logged_client.patch("/api/me/settings", json={"default_method_id": other["id"]})
    first, second = parse(logged_client, "120 mercado no azul e 15 de pão")["drafts"]
    assert first["sources"]["method_id"] == "frase"
    assert second["method_id"] == other["id"]
    assert second["sources"]["method_id"] == "padrao"


def test_rules_spans_of_tight_parcels_on_another_card(logged_client):
    create_card(logged_client, "Cartão Azul", "azul")
    create_card(logged_client, "Cartão Verde", "verde")
    text = "R$ 50,00 no Verde, R$ 200,00 no Azul. Parcela de 4x50 no Verde."
    drafts = parse(logged_client, text)["drafts"]
    assert [(d["amount_cents"], d["installments"]) for d in drafts] == [
        (5000, 1),
        (20000, 1),
        (20000, 4),
    ]
    third = drafts[2]
    assert third["missing"] == ["description"]
    assert texts(text, third) == {
        "amount_cents": "50",
        "method_id": "Verde",
        "installments": "4x",
    }
    assert min(s["start"] for s in third["spans"]) > text.index("Parcela")
