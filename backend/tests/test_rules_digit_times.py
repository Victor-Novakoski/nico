"""Parcelas em algarismo com a palavra "vezes", como a transcrição escreve a fala."""

from datetime import date

import pytest

from nico.rules import parse_simple

ALIASES = {"azul": "c1", "debito": "d1"}
TODAY = date(2026, 12, 23)


@pytest.mark.parametrize("times", ["3x", "3 vezes", "três vezes"])
def test_em_n_vezes(times):
    [draft] = parse_simple(f"120 no mercado no azul em {times}", ALIASES, TODAY)
    assert (draft.description, draft.amount_cents, draft.installments) == ("mercado", 12000, 3)


def test_two_digits_and_second_expense():
    first, second = parse_simple(
        "Mercado no azul 120 em 12 vezes e 15 de pão no débito.", ALIASES, TODAY
    )
    assert (first.amount_cents, first.installments) == (12000, 12)
    assert (second.description, second.amount_cents, second.installments) == ("pão", 1500, 1)


@pytest.mark.parametrize(
    "text",
    [
        "pão 2 vezes 15 no débito",
        "100 vezes 2 azul",
        "tênis no azul 100 em 3x de 40",  # o total não bate
        "tênis no azul em 3x de 40 em 2x",
        "tênis no azul em 3x de 12 e 50",
        "tênis no azul em 3x de 12 e cinquenta",
        "tênis no azul em 0x de 40",
        "tênis cem reais no azul em três vezes de quarenta",
    ],
)
def test_does_not_guess(text):
    assert parse_simple(text, ALIASES, TODAY) is None


@pytest.mark.parametrize(
    "said",
    [
        "em 3x de 40",
        "3x de R$ 40,00",
        "em 3 vezes de 40 reais",
        "3 vezes de 40",
        "em três vezes de quarenta reais",
        "três vezes de quarenta",
        "em 3x sem juros de 40",
        "parcelado em 3x de 40 cada",
        "120 em 3x de 40",
        "cento e vinte reais em três vezes de quarenta",
    ],
)
@pytest.mark.parametrize("phrase", ["Tênis no azul {}", "Tênis {} no azul", "{}, tênis azul"])
def test_value_of_each_parcel(said, phrase):
    [draft] = parse_simple(phrase.format(said), ALIASES, TODAY)
    assert (draft.description.lower(), draft.amount_cents, draft.installments) == (
        "tênis",
        12000,
        3,
    )
    assert draft.card_id == "c1"


def test_parcel_with_leftover_cents_keeps_the_total():
    [draft] = parse_simple("tênis 100 no azul em 3x de 33,33", ALIASES, TODAY)
    assert (draft.amount_cents, draft.installments) == (10000, 3)


@pytest.mark.parametrize("text", ["100 em 3x de tênis no azul", "tênis de 100 no azul em 3x"])
def test_total_stays_the_total(text):
    [draft] = parse_simple(text, ALIASES, TODAY)
    assert (draft.amount_cents, draft.installments) == (10000, 3)


def test_parcel_value_in_two_expenses():
    first, second = parse_simple(
        "Tênis no azul em 3x de 40 e 150 de mercado no débito", ALIASES, TODAY
    )
    assert (first.amount_cents, first.installments) == (12000, 3)
    assert (second.amount_cents, second.installments) == (15000, 1)


def test_spans_of_the_parcel_value():
    from nico.routes.drafts import _find_amount, _find_times

    text = "tênis em 3 vezes de R$ 40"
    start, end = _find_amount(text, 12000)
    assert text[start:end] == "R$ 40"
    start, end = _find_times(text)
    assert text[start:end] == "3 vezes"


def test_the_span_covers_the_words():
    from nico.routes.drafts import _find_times

    text = "120 no azul em 3 vezes"
    start, end = _find_times(text)
    assert text[start:end] == "3 vezes"
