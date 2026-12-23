"""Ponto entre gastos e "tudo no cartão X", como sai uma fala ditada."""

from datetime import date

import pytest

from nico.rules import parse_simple

ALIASES = {"azul": "c1", "cartao verde": "c2", "verde": "c2", "debito": "d1"}
TODAY = date(2026, 12, 23)


def read(text):
    found = parse_simple(text, ALIASES, TODAY)
    return found and [(d.description, d.amount_cents, d.card_id) for d in found]


def test_dictated_list():
    text = (
        "R$ 50,40 no cartão Azul. R$ 17,50 estacionamento, R$ 6,00 papelaria, "
        "R$ 4,00 água, tudo no Cartão Azul."
    )
    assert read(text) == [
        ("", 5040, "c1"),
        ("estacionamento", 1750, "c1"),
        ("papelaria", 600, "c1"),
        ("água", 400, "c1"),
    ]
    drafts = parse_simple(text, ALIASES, TODAY)
    assert [d.missing for d in drafts] == [["description"], [], [], []]
    # O trecho do último vai até o fim, para o nome do meio aparecer colorido na frase.
    assert text[drafts[-1].offset :] == drafts[-1].segment == "R$ 4,00 água, tudo no Cartão Azul."


@pytest.mark.parametrize(
    "end",
    ["tudo no azul", "tudo no cartão azul.", "e tudo no cartão de crédito azul", "tudo com o azul"],
)
def test_ways_to_say_all(end):
    assert read(f"30 de pizza e 25 de uber, {end}") == [
        ("pizza", 3000, "c1"),
        ("uber", 2500, "c1"),
    ]


def test_period_separates_like_a_comma():
    assert read("Trinta de pizza no azul. Vinte e cinco de uber no débito.") == [
        ("pizza", 3000, "c1"),
        ("uber", 2500, "d1"),
    ]


def test_card_word_is_not_what_was_bought():
    assert read("120 no cartão azul") == [("", 12000, "c1")]
    assert read("120 no mercado no cartão verde") == [("mercado", 12000, "c2")]
    assert read("30 de cartão de aniversário no azul") == [("cartão de aniversário", 3000, "c1")]


@pytest.mark.parametrize(
    "text",
    [
        "20 de pão no débito e 30 de pizza, tudo no azul",  # dois meios
        "30 de pizza e 25 de uber, tudo no azul ou verde",
        "R$ 30 de pizza. R$ 25 no azul",  # só o primeiro pode vir sem o quê
        "tudo no azul",
    ],
)
def test_does_not_guess(text):
    assert read(text) is None


def test_everything_somewhere_else_is_not_a_method():
    [draft] = parse_simple("50 tudo no mercado no azul", ALIASES, TODAY)
    assert (draft.amount_cents, draft.card_id) == (5000, "c1")
