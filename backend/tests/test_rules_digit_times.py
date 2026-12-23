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
    "text", ["tênis no azul em 3 vezes de 40", "pão 2 vezes 15 no débito", "100 vezes 2 azul"]
)
def test_does_not_guess(text):
    assert parse_simple(text, ALIASES, TODAY) is None


def test_the_span_covers_the_words():
    from nico.routes.drafts import _find_times

    text = "120 no azul em 3 vezes"
    start, end = _find_times(text)
    assert text[start:end] == "3 vezes"
