"""Entrada e gasto na mesma frase (issue #383). Tudo aqui é inventado."""

from datetime import date

import pytest

from nico.rules import ParsedIncome, parse_mixed

ALIASES = {"azul": "c1", "verde": "c2"}
TODAY = date(2026, 12, 23)
YESTERDAY = date(2026, 12, 22)


def read(text):
    parts = parse_mixed(text, ALIASES, TODAY)
    return parts and [
        ("entrada" if isinstance(p, ParsedIncome) else "gasto", p.amount_cents, p.description)
        for p in parts
    ]


def dates(text):
    return [
        p.received_date if isinstance(p, ParsedIncome) else p.purchase_date
        for p in parse_mixed(text, ALIASES, TODAY)
    ]


@pytest.mark.parametrize(
    "text, expected",
    [
        (
            "Recebi 3000 de salário e gastei 50 no mercado",
            [("entrada", 300000, "salário"), ("gasto", 5000, "mercado")],
        ),
        (
            "gastei 50 no mercado e 20 de pão e recebi 100 do cliente",
            [("gasto", 5000, "mercado"), ("gasto", 2000, "pão"), ("entrada", 10000, "cliente")],
        ),
        (
            "recebi 100 do cliente e depois gastei 30 no azul de pão",
            [("entrada", 10000, "cliente"), ("gasto", 3000, "pão")],
        ),
        (
            "recebi 3000 de salário e recebi 200 do cliente",
            [("entrada", 300000, "salário"), ("entrada", 20000, "cliente")],
        ),
        (
            "recebi 3 mil e 500 e gastei vinte e cinco no pão",
            [("entrada", 350000, ""), ("gasto", 2500, "pão")],
        ),
        (
            "recebi R$ 3.000,00. Paguei 30 de luz",
            [("entrada", 300000, ""), ("gasto", 3000, "luz")],
        ),
        (
            "gastei 11 e 25 no pão; recebi 100 do cliente",
            [("gasto", 1125, "pão"), ("entrada", 10000, "cliente")],
        ),
        (
            "Recebi 3000 de salário, cai todo dia 5 e gastei 50 no mercado",
            [("entrada", 300000, "salário"), ("gasto", 5000, "mercado")],
        ),
        (
            "recebi 100, não, 200 do cliente e gastei 50 de pão",
            [("entrada", 20000, "cliente"), ("gasto", 5000, "pão")],
        ),
        (
            "15 de pão\nsalário 3000",
            [("gasto", 1500, "pão"), ("entrada", 300000, "salário")],
        ),
        (
            "recebi 100 do cliente e gastei no mercado",
            [("entrada", 10000, "cliente"), ("gasto", 0, "mercado")],
        ),
        (
            "gastei 50 no mercado e recebi o salário",
            [("gasto", 5000, "mercado"), ("entrada", 0, "recebi o salário")],
        ),
    ],
)
def test_each_piece_is_income_or_expense(text, expected):
    assert read(text) == expected


@pytest.mark.parametrize(
    "text",
    [
        "recebi 3000 de salário e 200 do cliente",
        "recebi o salário e 50 no mercado",
        "3000, recebi do cliente, gastei 50",
        "gastei 30 e 20 do salário",
        "gastei 30 e 20 do que ganhei",
        "comprei 1200 em celular, o meu caiu",
        "recebi 100 e estornaram 50",
        "recebo 3000 de salário todo dia 10 e todo dia 25",
        "Meu salário todo mês é R$ 3.000. Ele cai todo dia, R$ 10.",
        "gastei 50 no mercado e 20 de pão",
        "recebi 100 e 200 do cliente",
    ],
)
def test_in_doubt_or_not_mixed_returns_none(text):
    assert read(text) is None


@pytest.mark.parametrize(
    "text, expected",
    [
        ("ontem recebi 100 do cliente e gastei 50 no mercado", [YESTERDAY, YESTERDAY]),
        ("ontem, gastei 50 no mercado e recebi 100 do cliente", [YESTERDAY, YESTERDAY]),
        ("recebi 100 do cliente e gastei 50 no mercado ontem", [TODAY, YESTERDAY]),
        ("recebi 100 do cliente ontem e gastei 50 no mercado", [YESTERDAY, TODAY]),
        ("recebi 100 do cliente e, ontem, gastei 50 no mercado", [TODAY, YESTERDAY]),
    ],
)
def test_date_only_crosses_kinds_when_said_first(text, expected):
    assert dates(text) == expected
