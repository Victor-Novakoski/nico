from datetime import date

import pytest

from nico.rules import ParsedIncome, parse_income, parse_simple, says_income

TODAY = date(2026, 3, 18)


def test_recebi_with_method_and_filler():
    assert parse_income("recebi 350 do cliente no pix", TODAY) == ParsedIncome(
        "cliente", 35000, TODAY
    )


@pytest.mark.parametrize(
    ("text", "description", "cents"),
    [
        ("entrou 1.200 do freela", "freela", 120000),
        ("ganhei 80", "", 8000),
        ("caiu 80,50 da venda de bolo", "venda de bolo", 8050),
        ("recebi R$ 1.200,50 de aluguel", "aluguel", 120050),
    ],
)
def test_each_verb_and_value_format(text, description, cents):
    result = parse_income(text, TODAY)
    assert result is not None
    assert (result.description, result.amount_cents, result.received_date) == (
        description,
        cents,
        TODAY,
    )


def test_relative_date():
    result = parse_income("recebi 50 do vizinho ontem", TODAY)
    assert result == ParsedIncome("vizinho", 5000, date(2026, 3, 17))


def test_day_of_month():
    result = parse_income("entrou 900 da bolsa dia 5", TODAY)
    assert result == ParsedIncome("bolsa", 90000, date(2026, 3, 5))


@pytest.mark.parametrize(
    "text",
    [
        "gastei 120 no mercado",
        "15 de pao no debito",
        "recebi do cliente",
        "recebi 100 e 200 do cliente",
        "recebi 100 ontem e hoje",
        "",
    ],
)
def test_not_income_or_ambiguous_returns_none(text):
    assert parse_income(text, TODAY) is None


def test_spelled_amount():
    assert parse_income("recebi duzentos reais do cliente no pix", TODAY) == ParsedIncome(
        "cliente", 20000, TODAY
    )


@pytest.mark.parametrize(
    "text",
    [
        "recebi 12 e cinquenta do cliente",
        "recebi cem reais e ganhei vinte reais",
        "recebi cem reais dia dez",
        "recebi dois presentes",
    ],
)
def test_spelled_in_doubt_returns_none(text):
    assert parse_income(text, TODAY) is None


@pytest.mark.parametrize(
    ("text", "description", "cents"),
    [
        ("Salário R$ 3.000", "Salário", 300000),
        ("meu salário é 3 mil", "salário", 300000),
        ("salário da empresa 3000", "salário da empresa", 300000),
        ("salário 3 mil reais do mês", "salário do mês", 300000),
        ("recebo 3000 de aluguel", "aluguel", 300000),
        ("Me pagaram 200", "", 20000),
        ("a loja me pagou 200", "loja", 20000),
        ("Vou receber 500", "", 50000),
        ("vou receber 500 do cliente", "cliente", 50000),
        ("ganho 80 da bolsa", "bolsa", 8000),
    ],
)
def test_other_ways_to_say_income(text, description, cents):
    assert parse_income(text, TODAY) == ParsedIncome(description, cents, TODAY)
    assert parse_simple(text, {}, TODAY) is None


@pytest.mark.parametrize(
    "text",
    [
        "salário da Fulana 900",
        "900 do salário pra diarista",
        "o Fulano vai receber 500",
        "recebi 100 e gastei 30",
        "paguei 50 de pão e 900 de salário da Fulana",
        "vou receber 500 dia 30",
        "vou receber 500 amanhã",
        "recebi 350 do cliente; 15 de pão",
        "15 de pão\nsalário 3000",
    ],
)
def test_doubt_is_neither_income_nor_expense(text):
    assert parse_income(text, TODAY) is None
    assert parse_simple(text, {}, TODAY) is None
    assert says_income(text)


@pytest.mark.parametrize(
    ("text", "description"),
    [
        ("Paguei 900 do salário da Fulana", "salário da Fulana"),
        ("gastei 50 do salário no mercado", "salário no mercado"),
        ("30 de taxa para receber a encomenda", "taxa para receber a encomenda"),
        ("comprei 1200 em celular porque o meu caiu", "celular porque o meu caiu"),
        ("a Fulana pagou 40 no mercado", "Fulana pagou no mercado"),
    ],
)
def test_expense_with_income_words_is_still_an_expense(text, description):
    assert parse_income(text, TODAY) is None
    assert not says_income(text)
    drafts = parse_simple(text, {}, TODAY)
    assert drafts is not None and len(drafts) == 1
    assert drafts[0].description == description


def _repeats(text, today=TODAY):
    found = parse_income(text, today)
    assert found is not None, text
    return found


@pytest.mark.parametrize(
    ("text", "day", "received", "source"),
    [
        # A transcrição escreve "todo dia 10" como "todo dia, R$ 10".
        ("Meu salário todo mês é R$ 3.000. Ele cai todo dia, R$ 10.", 10, 10, "frase"),
        ("meu salário é 3 mil e cai todo dia 10", 10, 10, "frase"),
        ("Recebo 3000 de salário todo dia 5", 5, 5, "frase"),
        ("salário 3000 todo mês no dia, R$ 10,00", 10, 10, "frase"),
        ("salário de 3000, dia 10 de todo mês", 10, 10, "frase"),
        ("salário fixo de três mil reais todo dia dez", 10, 10, "frase"),
        ("salário mensal de 3000, cai dia primeiro", 1, 1, "frase"),
        ("meu salário é 3000, cai todo dia 30", 30, 30, "frase"),  # ainda não caiu
        ("Eu recebo um salário de R$ 3.000 todo dia 10.", 10, 10, "frase"),
        ("Meu salário caiu hoje, R$ 3.000, repete todo mês.", 18, 18, "padrao"),
        ("Recebi R$ 3.000 de salário fixo", 18, 18, "padrao"),
        ("recebi ontem 3000 de salário fixo", 17, 17, "padrao"),
        ("recebi hoje 3000 de salário, todo dia 20", 20, 18, "frase"),
        ("recebi 3000 de salário, cai todo dia 30", 30, 18, "frase"),
        ("Ganho 3000 por mês de salário", 18, 18, "padrao"),
        ("recebo 3000 de salário todo quinto dia útil", 18, 18, "varia"),
        ("recebo 3000 de salário no 5º dia útil de cada mês", 18, 18, "varia"),
    ],
)
def test_monthly_income(text, day, received, source):
    found = _repeats(text)
    assert found.description == "salário"
    assert found.amount_cents == 300000
    assert (found.recurring_day, found.day_source) == (day, source)
    assert found.received_date == date(2026, 3, received)


def test_received_on_a_day_still_to_come_was_last_month():
    found = _repeats("recebi 3000 de salário fixo dia 28")
    assert (found.recurring_day, found.received_date) == (28, date(2026, 2, 28))


def test_day_31_in_a_short_month():
    found = _repeats("meu salário é 3000 todo dia 31", date(2026, 4, 30))
    assert (found.recurring_day, found.received_date) == (31, date(2026, 4, 30))


@pytest.mark.parametrize(
    "text",
    [
        "recebo todo dia, R$ 10",
        "recebo 10 reais todo dia",
        "recebo 3000 de salário todo dia 10 e todo dia 25",
        "recebo 3000 de salário todo dia 5 e 20",
        "recebo 3000 de salário todo dia 45",
        "recebo salário todo dia 10 mil reais",
        "ganho 500 por semana",
        "recebo 200 toda semana",
    ],
)
def test_repetition_in_doubt_returns_none(text):
    assert parse_income(text, TODAY) is None


def test_once_only_has_no_recurring_day():
    assert _repeats("recebi 350 do cliente dia 5").recurring_day is None
