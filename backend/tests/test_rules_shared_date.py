"""Data dita uma vez para todos os gastos e valor grudado nas parcelas."""

from datetime import date

import pytest

from nico.dates import parse_date_pt
from nico.rules import parse_income, parse_simple

ALIASES = {"azul": "c1", "debito": "d1"}
TODAY = date(2026, 12, 23)
DAY_14 = date(2026, 12, 14)


def read(text):
    found = parse_simple(text, ALIASES, TODAY)
    return found and [(d.description, d.amount_cents, d.card_id, d.purchase_date) for d in found]


@pytest.mark.parametrize(
    "text, expected",
    [
        ("14 de dezembro", DAY_14),
        ("dia 14 de Dezembro", DAY_14),
        ("no dia 1º de março", date(2026, 3, 1)),
        ("dia 14 de novembro", date(2026, 11, 14)),  # não é o dia 14 deste mês
        ("30 de dezembro", date(2025, 12, 30)),  # nunca no futuro
        ("14 de dezembro de 2024", date(2024, 12, 14)),
        ("30 de pão", None),
    ],
)
def test_month_name(text, expected):
    assert parse_date_pt(text, TODAY) == expected


def test_month_name_that_does_not_exist():
    with pytest.raises(ValueError):
        parse_date_pt("31 de fevereiro", TODAY)


@pytest.mark.parametrize(
    "end",
    [
        "Tudo no dia 14 de dezembro, no Cartão Azul.",
        "tudo no cartão azul, dia 14",
        "tudo no azul no dia 14/12",
        "e tudo dia 14 no azul",
    ],
)
def test_date_and_method_for_all(end):
    assert read(f"R$ 12,50 estacionamento, R$ 60,20 restaurante. {end}") == [
        ("estacionamento", 1250, "c1", DAY_14),
        ("restaurante", 6020, "c1", DAY_14),
    ]


def test_only_the_date_for_all():
    assert read("30 de pizza no azul e 25 de uber no débito, tudo ontem") == [
        ("pizza", 3000, "c1", date(2026, 12, 22)),
        ("uber", 2500, "d1", date(2026, 12, 22)),
    ]


def test_day_word_stays_out_of_the_description():
    assert read("30 de pizza no azul dia 14/12") == [("pizza", 3000, "c1", DAY_14)]


def test_month_name_stays_out_of_the_description():
    assert read("30 de pizza no azul dia 14 de dezembro") == [("pizza", 3000, "c1", DAY_14)]
    income = parse_income("recebi R$ 300 do cliente dia 14 de dezembro", TODAY)
    assert (income.description, income.received_date) == ("cliente", DAY_14)


@pytest.mark.parametrize(
    "text",
    [
        "30 de pizza ontem e 25 de uber, tudo dia 14 no azul",  # duas datas
        "30 de pizza e 25 de uber, tudo dia 14, dia 15",
        "30 de pizza e 25 de uber, tudo dia 31 de fevereiro",
    ],
)
def test_does_not_guess(text):
    assert read(text) is None


def test_amount_glued_to_installments_is_kept_without_the_amount():
    text = (
        "R$ 12,50 estacionamento, R$ 204 vezes, R$ 60,20 restaurante. "
        "Tudo no dia 14 de dezembro, no Cartão Azul."
    )
    assert read(text) == [
        ("estacionamento", 1250, "c1", DAY_14),
        ("", 0, "c1", DAY_14),
        ("restaurante", 6020, "c1", DAY_14),
    ]
    glued = parse_simple(text, ALIASES, TODAY)[1]
    assert glued.missing == ["amount_cents", "installments", "description"]
    assert read("R$ 204 vezes box de livro no azul") == [("box de livro", 0, "c1", TODAY)]


def test_normal_installments_are_not_glued():
    [draft] = parse_simple("R$ 200 livro no azul em 4 vezes", ALIASES, TODAY)
    assert (draft.amount_cents, draft.installments, draft.missing) == (20000, 4, [])


# TODAY é uma quarta-feira.
FRIDAY = date(2026, 12, 18)


def dated(text):
    found = parse_simple(text, ALIASES, TODAY)
    return found and [
        (d.description, d.amount_cents, d.purchase_date, "purchase_date" in d.missing)
        for d in found
    ]


@pytest.mark.parametrize(
    "text, expected",
    [
        ("cinema sexta, 40", ("cinema", 4000, FRIDAY, False)),
        ("cinema sexta 40", ("cinema", 4000, FRIDAY, False)),
        ("cinema sexta R$ 40,00 no azul", ("cinema", 4000, FRIDAY, False)),
        ("40 cinema sexta no azul", ("cinema", 4000, FRIDAY, False)),
        ("40 de cinema na sexta no azul", ("cinema", 4000, FRIDAY, False)),
        ("sexta-feira 40 de cinema", ("cinema", 4000, FRIDAY, False)),
        ("ontem, 70 de uber", ("uber", 7000, date(2026, 12, 22), False)),
        ("40 de cinema amanhã", ("cinema", 4000, date(2026, 12, 24), True)),
        ("40 de cinema depois de amanhã", ("cinema", 4000, date(2026, 12, 25), True)),
        ("amanhã, 70 de uber", ("uber", 7000, date(2026, 12, 24), True)),
        ("40 de cinema semana passada", ("cinema", 4000, TODAY, True)),
        ("40 de cinema no mês passado", ("cinema", 4000, TODAY, True)),
        ("outro dia 40 de cinema", ("cinema", 4000, TODAY, True)),
        ("40 de cinema esses dias", ("cinema", 4000, TODAY, True)),
        ("40 de cinema semana que vem", ("cinema", 4000, TODAY, True)),
        ("40 de cinema mês que vem", ("cinema", 4000, TODAY, True)),
        ("40 de cinema sexta que vem", ("cinema", 4000, TODAY, True)),
        ("40 de cinema sexta da semana passada", ("cinema", 4000, FRIDAY, True)),
        ("40 de segunda via", ("segunda via", 4000, TODAY, False)),
    ],
)
def test_weekday_and_doubtful_dates(text, expected):
    assert dated(text) == [expected]


@pytest.mark.parametrize(
    "text",
    [
        "40 de cinema ontem amanhã",
        "40 de cinema sexta passada dia 10",
        "30 de pizza e 25 de uber amanhã",
        "30 de pizza ontem e 25 de uber, tudo semana passada",
    ],
)
def test_two_dates_or_doubt_said_only_later(text):
    assert read(text) is None


@pytest.mark.parametrize(
    "text, day, doubt",
    [
        ("30 de pizza e 25 de uber, tudo na sexta no azul", FRIDAY, False),
        ("30 de pizza e 25 de uber, tudo amanhã", date(2026, 12, 24), True),
        ("30 de pizza e 25 de uber, tudo semana passada no azul", TODAY, True),
        ("30 de pizza semana passada e 25 de uber", TODAY, True),
        ("30 de pizza amanhã e 25 de uber", date(2026, 12, 24), True),
        ("azul semana passada, 30 de pizza, 25 de uber", TODAY, True),
    ],
)
def test_doubt_goes_with_the_date(text, day, doubt):
    assert [(d[0], d[2], d[3]) for d in dated(text)] == [
        ("pizza", day, doubt),
        ("uber", day, doubt),
    ]


@pytest.mark.parametrize(
    "text, day",
    [("recebi 300 do cliente sexta", FRIDAY), ("recebi 300 do cliente na sexta", FRIDAY)],
)
def test_income_on_a_weekday(text, day):
    income = parse_income(text, TODAY)
    assert (income.description, income.received_date) == ("cliente", day)


@pytest.mark.parametrize(
    "word, kept",
    [("amanhã", "amanhã"), ("semana que vem", "semana")],  # "que vem" já saía
)
def test_income_keeps_what_it_did_with_the_future(word, kept):
    income = parse_income(f"recebi 300 do cliente {word}", TODAY)
    assert (income.description, income.received_date) == (f"cliente {kept}", TODAY)
    assert parse_income(f"vou receber 300 {word}", TODAY) is None
