""" "4x50" (como a transcrição junta) e vários gastos, cada um no seu cartão."""

from datetime import date

import pytest

from nico.rules import parse_simple

TODAY = date(2026, 3, 18)
ALIASES = {"verde": "V", "cartão azul": "A", "azul": "A", "pix": "P"}


def read(text):
    drafts = parse_simple(text, ALIASES, TODAY)
    return drafts and [(d.description, d.amount_cents, d.installments, d.card_id) for d in drafts]


def test_three_expenses_on_two_cards():
    text = "R$ 50,00 no cartão Verde, R$ 200,00 no cartão azul. Parcela de 4x50 no cartão Verde."
    assert read(text) == [("", 5000, 1, "V"), ("", 20000, 1, "A"), ("", 20000, 4, "V")]
    drafts = parse_simple(text, ALIASES, TODAY)
    assert all(d.missing == ["description"] for d in drafts)
    assert [text[d.offset :].startswith(d.segment) for d in drafts] == [True] * 3


def test_second_expense_may_start_with_what_was_bought():
    assert read("200 de mercado no azul. Tênis em 4x de 50 no verde") == [
        ("mercado", 20000, 1, "A"),
        ("Tênis", 20000, 4, "V"),
    ]


@pytest.mark.parametrize(
    "text",
    [
        "4x50 no verde",
        "parcela de 4x50 no verde",
        "parcelado em 4x50 no verde",
        "4xR$ 50,00 no verde",
        "4 x R$ 50 no verde",
        "4 parcelas de 50 no verde",
        "200 em 4x50 no verde",
    ],
)
def test_tight_parcels(text):
    assert read(text) == [("", 20000, 4, "V")]


@pytest.mark.parametrize("text", ["tênis 4 x 50 no verde", "300 em 4x50 no verde"])
def test_in_doubt(text):
    assert read(text) is None


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("30 na foto 10x15 no verde", ("foto 10x15", 3000, 1, "V")),
        ("30 no Mercado Azul, no pix", 1),
    ],
)
def test_sizes_and_store_names_are_not_other_expenses(text, expected):
    found = read(text)
    assert len(found) == 1
    assert expected == 1 or found == [expected]
