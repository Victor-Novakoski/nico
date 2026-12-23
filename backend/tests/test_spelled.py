import pytest

from nico.spelled import (
    SpelledAmount,
    SpelledTimes,
    find_spelled,
    find_spelled_times,
    parse_spelled,
)


@pytest.mark.parametrize(
    ("text", "cents"),
    [
        ("um", 100),
        ("uma", 100),
        ("duas", 200),
        ("quatorze", 1400),
        ("catorze", 1400),
        ("dezesseis", 1600),
        ("dezasseis", 1600),
        ("vinte e cinco", 2500),
        ("cento e vinte", 12000),
        ("duzentas", 20000),
        ("mil e quinhentos", 150000),
        ("mil duzentos e cinquenta", 125000),
        ("dois mil e cem", 210000),
        ("Três Mil", 300000),
        ("tres mil", 300000),
        ("doze reais e cinquenta", 1250),
        ("doze reais e cinquenta centavos", 1250),
        ("vinte reais e cinco centavos", 2005),
        ("cem reais e cinquenta", 10050),
        ("um real", 100),
        ("um centavo", 1),
        ("cinquenta centavos", 50),
        ("vinte e cinco centavos", 25),
        ("doze e cinquenta", 1250),
        ("doze e cinquenta centavos", 1250),
        ("vinte e cinquenta", 2050),
        ("vinte e cinco e cinquenta", 2550),
        ("cento e vinte e cinquenta", 12050),
        (
            "novecentos e noventa e nove mil novecentos e noventa e nove reais "
            "e noventa e nove centavos",
            99999999,
        ),
    ],
)
def test_parse_accepted(text, cents):
    assert parse_spelled(text) == cents


@pytest.mark.parametrize(
    "text",
    [
        "",
        "zero",
        "cem e cinquenta",
        "cem e cinquenta centavos",
        "cento",
        "vinte cinco",
        "doze cinquenta",
        "vinte e",
        "e vinte",
        "doze e cinco",
        "doze reais e cinco",
        "doze reais cinquenta",
        "doze e cinquenta reais",
        "mil cinquenta",
        "mil e duzentos e cinquenta",
        "um mil",
        "um milhão",
        "dois reais e meio",
        "doze é cinquenta",
        "doze, cinquenta",
        "cento e cinquenta centavos",
        "vinte mil mil",
    ],
)
def test_parse_rejected(text):
    with pytest.raises(ValueError):
        parse_spelled(text)


def spell(n: int) -> str:
    units = "um dois três quatro cinco seis sete oito nove dez onze doze treze".split()
    units += "quatorze quinze dezesseis dezessete dezoito dezenove".split()
    tens = "vinte trinta quarenta cinquenta sessenta setenta oitenta noventa".split()
    hundreds = "cento duzentos trezentos quatrocentos quinhentos seiscentos".split()
    hundreds += "setecentos oitocentos novecentos".split()
    if n >= 1000:
        thousands, rest = divmod(n, 1000)
        head = "mil" if thousands == 1 else f"{spell(thousands)} mil"
        if not rest:
            return head
        joiner = " e " if rest < 100 or rest % 100 == 0 else " "
        return head + joiner + spell(rest)
    if n == 100:
        return "cem"
    if n > 100:
        hundred, rest = divmod(n, 100)
        return hundreds[hundred - 1] + (f" e {spell(rest)}" if rest else "")
    if n >= 20:
        ten, rest = divmod(n, 10)
        return tens[ten - 2] + (f" e {units[rest - 1]}" if rest else "")
    return units[n - 1]


def test_roundtrip():
    for n in [*range(1, 2001), 2100, 10_000, 15_350, 100_000, 101_001, 250_500, 999_999]:
        assert parse_spelled(spell(n)) == n * 100, spell(n)


def cents(text):
    return [a.cents for a in find_spelled(text)]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("cento e vinte no mercado", [12000]),
        ("mercado doze e cinquenta", [1250]),
        ("gastei cinquenta reais gasolina", [5000]),
        ("vinte, no mercado", [2000]),
        ("paguei vinte.", [2000]),
        ("um real de bala", [100]),
        ("dois e cinquenta de pão e três de leite", [250, 300]),
        ("doze reais, dois cafés", [1200]),
        ("pão dez reais\nleite cinco reais", [1000, 500]),
        ("o pão é dez", [1000]),
        ("cinquenta reais 10/11", [5000]),
    ],
)
def test_find(text, expected):
    assert cents(text) == expected


@pytest.mark.parametrize(
    "text",
    [
        "dez pães",
        "dois cafés",
        "mil folhas",
        "comprei mil-folhas",
        "um no mercado",
        "uma",
        "dia dez",
        "dia vinte e cinco",
        "vinte e cinco de março",
        "três vezes",
        "três x",
        "vinte e de pão",
        "doze e cinco de pão",
        "cem e cinquenta de pão",
        "vinte cinco no mercado",
        "mil, duzentos reais",
        "doze, e cinquenta",
        "doze reais, cinquenta centavos",
        "dois milhões e quinhentos reais",
        "12 e cinquenta de pão",
        "15 reais e cinquenta centavos",
        "doze reais e 50",
        "doze reais e dois cafés",
        "doze reais e pouco",
        "almoço às doze e quinze",
    ],
)
def test_find_nothing(text):
    assert find_spelled(text) == []


def test_find_positions_refer_to_original_text():
    text = "Pão: Três reais e cinquenta, ontem"
    [found] = find_spelled(text)
    assert found == SpelledAmount(350, 5, 27)
    assert text[found.start : found.end] == "Três reais e cinquenta"


def test_times():
    text = "sofá em três vezes"
    assert find_spelled_times(text) == [SpelledTimes(3, 8, 18)]
    assert text[8:18] == "três vezes"
    assert [t.count for t in find_spelled_times("em vinte e quatro vezes")] == [24]


@pytest.mark.parametrize(
    "text",
    ["três vezes", "em cem vezes", "em, três vezes", "em três e meia vezes", "em 3 vezes"],
)
def test_times_nothing(text):
    assert find_spelled_times(text) == []
