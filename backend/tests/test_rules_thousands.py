"""Algarismo com "mil", como a transcrição escreve a fala: "50 mil", "3 mil e 500"."""

from datetime import date

import pytest

from nico.ai.schema import ExtractedItem, Extraction, validate
from nico.routes.drafts import _find_amount
from nico.rules import parse_income, parse_simple
from nico.thousands import expand_thousands

ALIASES = {"azul": "c1", "debito": "d1"}
TODAY = date(2026, 12, 23)


@pytest.mark.parametrize(
    ("text", "description", "cents"),
    [
        ("Carro 50 mil", "Carro", 5000000),
        ("carro 50 mil reais no débito", "carro", 5000000),
        ("moto 2,5 mil no azul", "moto", 250000),
        ("R$ 3 mil de sofá", "sofá", 300000),
        ("sofá 3 mil e 500 no azul", "sofá", 350000),
        ("sofá 3 mil e 500 reais", "sofá", 350000),
        ("sofá 3 mil e quinhentos", "sofá", 350000),
        ("sofá 3 mil quinhentos e vinte reais", "sofá", 352000),
        ("sofá 3 mil e 50 no azul", "sofá", 305000),
        ("paguei 3 mil e 500 de aluguel", "aluguel", 350000),
        ("mil-folhas 12 no débito", "mil-folhas", 1200),
        ("12 de mil-folhas", "mil-folhas", 1200),
        ("sofá mil reais", "sofá", 100000),
        ("sofá dia 10 mil reais", "sofá", 100000),
    ],
)
def test_thousands(text, description, cents):
    [draft] = parse_simple(text, ALIASES, TODAY)
    assert (draft.description, draft.amount_cents) == (description, cents)


@pytest.mark.parametrize(
    "text",
    [
        "carro 50 milhões",
        "sofá 3 mil 500",
        "sofá 3 mil e 200 de mercado",  # um valor ou dois gastos?
        "sofá 3 mil e 15 de pão",
        "sofá 3 mil e quinhentos e pouco",
        "sofá 3 mil e 50 centavos",
        "sofá 1.500 mil",
    ],
)
def test_does_not_guess(text):
    assert parse_simple(text, ALIASES, TODAY) is None


def test_installments_and_two_expenses():
    [draft] = parse_simple("sofá no azul em 3x de 2 mil", ALIASES, TODAY)
    assert (draft.amount_cents, draft.installments) == (600000, 3)
    drafts = parse_simple("sofá no azul 3 mil, 500 de mercado no débito", ALIASES, TODAY)
    assert [(d.description, d.amount_cents) for d in drafts] == [
        ("sofá", 300000),
        ("mercado", 50000),
    ]


def test_corrected_value():
    [draft] = parse_simple("sofá 30 mil, não, 40 mil no azul", ALIASES, TODAY)
    assert draft.amount_cents == 4000000


def test_income():
    income = parse_income("recebi 3 mil e 500 de salário", TODAY)
    assert (income.description, income.amount_cents) == ("salário", 350000)
    assert parse_income("recebi 3 milhões de prêmio", TODAY) is None


def test_keeps_the_size_and_the_span():
    text = "sofá R$ 3 mil e 500 no azul"
    assert len(expand_thousands(text)) == len(text)
    start, end = _find_amount(text, 350000)
    assert text[start:end] == "R$ 3 mil e 500"


@pytest.mark.parametrize(
    ("text", "amount_text", "cents"),
    [
        ("carro 50 mil", "50 mil", 5000000),
        ("carro 50 mil", "50", None),
        ("carro 50 mil", "mil", None),
        ("carro 50 milhões", "50", None),
        ("sofá 3 mil e quinhentos", "3 mil e quinhentos", 350000),
    ],
)
def test_ai_amount_is_checked_against_the_whole_number(text, amount_text, cents):
    item = ExtractedItem(description="x", amount_text=amount_text)
    [draft] = validate(Extraction(items=[item]), [], [], TODAY, text)
    assert draft.amount_cents == cents
