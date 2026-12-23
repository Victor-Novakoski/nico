"""Parcela já iniciada, "11 e 25" e o cartão dito no começo da frase."""

from datetime import date

import pytest

from nico.rules import parse_simple

TODAY = date(2026, 3, 18)
ALIASES = {"verde": "V", "azul": "A", "pix": "P"}


def read(text, partly=False):
    drafts = parse_simple(text, ALIASES, TODAY, partly)
    return drafts and [
        (d.description, d.amount_cents, d.first_installment, d.installments, d.card_id)
        for d in drafts
    ]


def test_three_ongoing_on_the_card_said_first():
    text = "Cartão Verde, 11,25, jogo, 10 de 10, tênis 450, 10 de 10, curso 380, 9 de 10."
    assert read(text) == [
        ("jogo", 1125, 10, 10, "V"),
        ("tênis", 45000, 10, 10, "V"),
        ("curso", 38000, 9, 10, "V"),
    ]
    drafts = parse_simple(text, ALIASES, TODAY)
    said = [text[slice(*d.ongoing_span)] for d in drafts]
    assert said == ["10 de 10", "10 de 10", "9 de 10"]


def test_amount_glued_to_the_parcel_is_left_to_fill():
    text = "11 e 25, jogo 10 de 10. Tênis 450, 10 de 10. Curso 389 de 10."
    first, second, third = parse_simple(text, ALIASES, TODAY)
    assert (first.description, first.amount_cents) == ("jogo", 1125)
    assert (second.description, second.amount_cents) == ("Tênis", 45000)
    assert (third.description, third.amount_cents, third.installments) == ("Curso", 0, 10)
    assert third.first_installment is None
    assert third.missing == ["amount_cents", "card_id", "first_installment"]


@pytest.mark.parametrize(
    "text",
    [
        "tênis 450, parcela 3 de 10 no azul",
        "tênis 450 3 de 10 no azul",
        "tênis 450, 3 de 10, no azul",
        "tênis 450 no azul, parcela 3/10",
        "parcela 3 de 10, tênis 450, no azul",
        "azul: tênis 450, na parcela 3 de 10",
        "tênis quatrocentos e cinquenta reais no azul, 3 de 10",
    ],
)
def test_ways_to_say_it(text):
    assert read(text) == [("tênis", 45000, 3, 10, "A")]


def test_next_to_common_expenses():
    assert read("30 de pão no pix, tênis 450, 3 de 10 no azul, 20 de uber no pix") == [
        ("pão", 3000, None, 1, "P"),
        ("tênis", 45000, 3, 10, "A"),
        ("uber", 2000, None, 1, "P"),
    ]


def test_method_after_the_parcel_belongs_to_it():
    assert read("sofá 450, 3 de 10, no azul, tv 200, 2 de 5, no verde") == [
        ("sofá", 45000, 3, 10, "A"),
        ("tv", 20000, 2, 5, "V"),
    ]


def test_parcel_without_amount_next_to_a_full_one():
    assert read("jogo 10 de 10, tv 450, 2 de 10") == [
        ("jogo", 0, 10, 10, None),
        ("tv", 45000, 2, 10, None),
    ]


@pytest.mark.parametrize(
    "text",
    [
        "sofá 3 de 10",
        "2 de 10 reais de bala",
        "40 cinema dia 3 de 10",
        "tênis 40 em 3 de 50",
        "tênis 450, 11 de 10",
        "tv 450, 3 de 10 e recebi 200",
    ],
)
def test_not_a_parcel(text):
    drafts = parse_simple(text, ALIASES, TODAY)
    assert not drafts or all(d.ongoing_span is None for d in drafts)


def test_slash_alone_is_still_a_date():
    [draft] = parse_simple("jogo 11,25 10/3 no azul", ALIASES, TODAY)
    assert (draft.purchase_date, draft.installments) == (date(2026, 3, 10), 1)


def test_method_said_first_is_for_all():
    assert [r[-1] for r in read("Cartão azul, 50 de pão, 30 de uber")] == ["A", "A"]
    # Outro meio dito depois pode valer para mais de um: em dúvida.
    assert read("Cartão azul, 50 de pão, 30 de uber no pix e 20 de bala") is None


@pytest.mark.parametrize(
    "text",
    [
        "pão 11 e 25",
        "11 e 25 de pão",
        "gastei 11 e 25 no pão",
        "pão, 11 e 25.",
        "ontem 11 e 25 de pão",
    ],
)
def test_spoken_cents(text):
    assert read(text) == [("pão", 1125, None, 1, None)]


@pytest.mark.parametrize("text", ["uber 30 e 25 de pão", "pão 12 e 50 no mercado"])
def test_may_be_another_expense(text):
    assert read(text) is None


def test_partly_keeps_what_was_read():
    text = "50 no mercado, 15 pães 20"
    assert read(text) is None
    assert read(text, partly=True) == [
        ("mercado", 5000, None, 1, None),
        ("15 pães 20", 0, None, 1, None),
    ]
    assert parse_simple(text, ALIASES, TODAY, partly=True)[1].missing == [
        "amount_cents",
        "card_id",
    ]


@pytest.mark.parametrize("text", ["comprei pão e leite", "recebi 100 e 20 de pão", "15 pães 20"])
def test_partly_needs_one_whole_expense(text):
    assert read(text, partly=True) is None
