"""A pessoa se corrige no meio da fala: vale o que ela disse por último."""

from datetime import date

import pytest

from nico.rules import parse_income, parse_simple

ALIASES = {"azul": "c1", "debito": "d1"}
TODAY = date(2026, 12, 23)


def read(text):
    found = parse_simple(text, ALIASES, TODAY)
    return found and [(d.description, d.amount_cents, d.installments) for d in found]


@pytest.mark.parametrize(
    "said",
    [
        "em três vezes, quatro vezes, perdão.",
        "em três vezes, não, quatro vezes",
        "em 3x, aliás, 4x",
        "em 3 vezes, quer dizer, em 4 vezes",
        "em duas vezes. Perdão, em quatro vezes.",
    ],
)
def test_installments(said):
    assert read(f"R$ 200 livro no azul parcelado {said}") == [("livro", 20000, 4)]


def test_dictated_list_with_the_card_at_the_end():
    text = (
        "R$ 12,50 estacionamento, R$ 6,00 papelaria, R$ 200 box de livro parcelado em três "
        "vezes, quatro vezes, perdão. Tudo no Cartão Azul."
    )
    drafts = parse_simple(text, ALIASES, TODAY)
    assert read(text) == [
        ("estacionamento", 1250, 1),
        ("papelaria", 600, 1),
        ("box de livro", 20000, 4),
    ]
    assert {d.card_id for d in drafts} == {"c1"}


@pytest.mark.parametrize(
    "text",
    [
        "R$ 30, não, R$ 40 de pão no azul",
        "R$ 30, perdão, R$ 40 de pão no azul",
        "pão no azul R$ 30, R$ 40, desculpa",
        "30 reais, aliás 40 reais de pão no azul",
    ],
)
def test_amount(text):
    assert read(text) == [("pão", 4000, 1)]


def test_income_amount():
    income = parse_income("recebi R$ 300, não, R$ 350 do cliente", TODAY)
    assert (income.description, income.amount_cents) == ("cliente", 35000)


def test_positions_still_match_the_original_text():
    text = "R$ 200 livro no azul em três vezes, quatro vezes, perdão"
    [draft] = parse_simple(text, ALIASES, TODAY)
    start = draft.segment.index("quatro vezes")
    assert text[draft.offset + start :].startswith("quatro vezes")


@pytest.mark.parametrize(
    "text",
    [
        "R$ 200 livro no azul em três vezes, quatro vezes",  # duas contagens, sem dizer qual
        "30 de pão no azul, perdão, no débito",
        "R$ 30 de pão no azul, não, R$ 40 de pão",
        "R$ 30 de pão, desculpa, de leite no azul",
        "recebi 300 do cliente, aliás, do vizinho",
    ],
)
def test_does_not_guess(text):
    assert read(text) is None
    assert parse_income(text, TODAY) is None


@pytest.mark.parametrize(
    "text, expected",
    [
        ("R$ 30 de pão no azul, R$ 40 de leite", [("pão", 3000, 1), ("leite", 4000, 1)]),
        ("150 de sofá dividido em 3x no azul", [("sofá", 15000, 3)]),
        ("50 no show Não Pare no azul", [("show Não Pare", 5000, 1)]),
    ],
)
def test_without_correction_nothing_changes(text, expected):
    assert read(text) == expected
