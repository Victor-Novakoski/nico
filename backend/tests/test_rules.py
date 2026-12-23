from datetime import date

import pytest

from nico.rules import Draft, parse_simple

TODAY = date(2026, 11, 25)
ALIASES = {"roxinho": "card-a", "cartao azul": "card-b", "debito": "card-c"}


def one(text):
    drafts = parse_simple(text, ALIASES, TODAY)
    assert drafts is not None and len(drafts) == 1
    return drafts[0]


def test_amount_description_card_and_installments():
    assert one("120 mercado roxinho 3x") == Draft("mercado", 12000, "card-a", TODAY, 3, [])


def test_leading_verb_and_fillers_leave_the_description():
    assert one("gastei 120 no mercado roxinho 3x").description == "mercado"
    assert one("paguei 30 de uber").description == "uber"


def test_decimal_amount_card_and_relative_date():
    assert one("15,50 pão débito ontem") == Draft("pão", 1550, "card-c", date(2026, 11, 24), 1, [])


def test_without_card_marks_missing():
    draft = one("30 padaria")
    assert draft.card_id is None
    assert draft.missing == ["card_id"]


def test_without_description_marks_missing():
    assert one("30 roxinho").missing == ["description"]


def test_filler_words_and_brl_forms():
    assert one("R$ 1.234,56 de gasolina no cartão azul em 2x").amount_cents == 123456
    assert one("gasolina no cartão azul em 2x R$ 1.234,56").description == "gasolina"
    assert one("20 reais lanche").amount_cents == 2000


def test_two_lines_and_semicolon():
    drafts = parse_simple("120 mercado roxinho 3x\n15 pão débito", ALIASES, TODAY)
    assert [d.amount_cents for d in drafts] == [12000, 1500]
    drafts = parse_simple("10 café; 5 bala", ALIASES, TODAY)
    assert [d.description for d in drafts] == ["café", "bala"]


def test_day_and_numeric_date():
    assert one("40 cinema dia 10").purchase_date == date(2026, 11, 10)
    assert one("40 cinema 3/10").purchase_date == date(2026, 10, 3)


def test_parcel_in_progress():
    draft = one("100 geladeira parcela 3/10 roxinho")
    assert (draft.description, draft.amount_cents) == ("geladeira", 10000)
    assert (draft.first_installment, draft.installments) == (3, 10)
    assert parse_simple("100 sofá parcela 1/1", ALIASES, TODAY) is None


def test_slash_without_parcel_word_is_only_a_date():
    assert one("100 sofá 3/10").purchase_date == date(2026, 10, 3)
    assert one("100 sofá 3/10").installments == 1
    assert parse_simple("100 sofá 3/15", ALIASES, TODAY) is None


def test_no_amount_returns_none():
    assert parse_simple("comprei pão", ALIASES, TODAY) is None
    assert parse_simple("", ALIASES, TODAY) is None


def test_two_amounts_is_ambiguous():
    assert parse_simple("10 pão 20 leite", ALIASES, TODAY) is None


def test_one_bad_line_makes_everything_none():
    assert parse_simple("10 pão\ncomprei algo", ALIASES, TODAY) is None


def test_invalid_date_returns_none():
    assert parse_simple("10 pão 31/02", ALIASES, TODAY) is None


def test_ambiguous_card_marks_missing():
    aliases = {"azul": "card-a", "roxo": "card-b"}
    drafts = parse_simple("10 pão azul roxo", aliases, TODAY)
    assert drafts[0].card_id is None


@pytest.mark.parametrize(
    ("text", "description", "cents", "card", "installments"),
    [
        ("cento e vinte no mercado no cartão azul", "mercado", 12000, "card-b", 1),
        ("mercado doze e cinquenta no cartão azul", "mercado", 1250, "card-b", 1),
        ("mercado doze e cinquenta roxinho", "mercado", 1250, "card-a", 1),
        ("gastei cinquenta reais de gasolina", "gasolina", 5000, None, 1),
        ("doze reais e cinquenta centavos de pão no débito", "pão", 1250, "card-c", 1),
        ("sofá mil e duzentos reais em três vezes no roxinho", "sofá", 120000, "card-a", 3),
        ("120 sofá em três vezes", "sofá", 12000, None, 3),
        ("cem reais de tênis 2x", "tênis", 10000, None, 2),
        ("12 dois cafés", "dois cafés", 1200, None, 1),
    ],
)
def test_spelled_amount_and_times(text, description, cents, card, installments):
    draft = one(text)
    assert (draft.description, draft.amount_cents, draft.card_id, draft.installments) == (
        description,
        cents,
        card,
        installments,
    )


def test_spelled_amount_with_relative_date():
    assert one("vinte reais de pizza ontem").purchase_date == date(2026, 11, 24)


@pytest.mark.parametrize(
    "text",
    [
        "dez pães no cartão azul",
        "dois e cinquenta de pão e três de leite",
        "12 e cinquenta de pão",
        "15 reais e cinquenta centavos",
        "cem e cinquenta de pão",
        "cinquenta reais de pizza dia dez",
        "sofá cem reais 2x em três vezes",
        "sofá cem reais em três vezes em três vezes",
        "cinquenta reais vezes dois",
        "três vezes dez reais",
        "dois ou três reais de bala",
        "doze reais cartão azul cinquenta centavos",
    ],
)
def test_spelled_in_doubt_returns_none(text):
    assert parse_simple(text, ALIASES, TODAY) is None


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "120 no mercado no cartão azul em 3x e 15 de pão",
            [("mercado", 12000, "card-b", 3), ("pão", 1500, None, 1)],
        ),
        ("120 mercado, 15 pão", [("mercado", 12000, None, 1), ("pão", 1500, None, 1)]),
        ("120 mercado, e 15 pão", [("mercado", 12000, None, 1), ("pão", 1500, None, 1)]),
        ("10 de pão e 10 de pão", [("pão", 1000, None, 1), ("pão", 1000, None, 1)]),
        (
            "cento e vinte no mercado e quinze reais de pão",
            [("mercado", 12000, None, 1), ("pão", 1500, None, 1)],
        ),
        ("120 mercado e vinte de pão", [("mercado", 12000, None, 1), ("pão", 2000, None, 1)]),
        ("30 uber e 5 reais de bala", [("uber", 3000, None, 1), ("bala", 500, None, 1)]),
        ("30 uber e 5,50 de bala", [("uber", 3000, None, 1), ("bala", 550, None, 1)]),
        (
            "12,50 de pão e R$ 8 de café",
            [("pão", 1250, None, 1), ("café", 800, None, 1)],
        ),
        ("arroz e feijão 20", [("arroz e feijão", 2000, None, 1)]),
        ("mercado doze e cinquenta", [("mercado", 1250, None, 1)]),
    ],
)
def test_several_expenses_in_one_sentence(text, expected):
    drafts = parse_simple(text, ALIASES, TODAY)
    assert drafts is not None
    assert [(d.description, d.amount_cents, d.card_id, d.installments) for d in drafts] == expected
    for draft in drafts:
        assert text[draft.offset : draft.offset + len(draft.segment)] == draft.segment


@pytest.mark.parametrize("text", ["ontem, 70 de uber", "uber, 70", "70 de uber, 10/11"])
def test_comma_that_does_not_separate_expenses(text):
    assert one(text).amount_cents == 7000


def test_date_of_the_first_expense_goes_on_until_another():
    drafts = parse_simple(
        "ontem 70 de uber e 18 de café, 20 de pão dia 10 e 30 de gás", ALIASES, TODAY
    )
    yesterday, day_ten = date(2026, 11, 24), date(2026, 11, 10)
    assert [d.purchase_date for d in drafts] == [yesterday, yesterday, day_ten, day_ten]
    assert all(d.date_said for d in drafts)


def test_date_does_not_cross_lines():
    drafts = parse_simple("ontem 70 uber e 18 café; 20 pão e 30 gás", ALIASES, TODAY)
    assert [d.date_said for d in drafts] == [True, True, False, False]


@pytest.mark.parametrize(
    "text",
    [
        "2 pães e 3 leites 15",
        "2 pães e 3 de leite",
        "mercado 100 e 2 pães",
        "30 de uber e cinco de bala",
        "10 café; 5 bala e 30 pão",
        "pão 12 e 50 no mercado",
        "pão 12, 50 no mercado",
        "pão 12 reais e 50 no mercado",
        "sofá cem e cinquenta de pão",
        "pão 15 reais e 50 centavos",
        "12 e cinquenta de pão",
        "50 no mercado e 20 de pão no cartão azul",
        "70 de uber e 18 de café ontem",
        "70 de uber e 18 de café dia dez",
        "70 de uber e 18",
        "100 mercado e 20 pão e 30",
        "10 pão e 20 leite, 30 no total",
        "200 de gasolina, 35 litros",
        "50 de uber e 15 de novembro",
        "recebi 100 e 20 de pão",
        "100 de mercado e recebi 20",
        "120 mercado e 15 pão e leite vinte",
        "120 mercado e vinte reais de pão ou trinta reais",
    ],
)
def test_several_expenses_in_doubt_returns_none(text):
    assert parse_simple(text, ALIASES, TODAY) is None


@pytest.mark.parametrize("text", ["pão doze e 50 no mercado", "doze reais e 50 de pão"])
def test_digits_that_finish_a_spelled_amount_are_not_the_amount(text):
    assert parse_simple(text, {}, date(2026, 12, 22)) is None


@pytest.mark.parametrize(
    "text, description",
    [
        ("100 tênis roxinho 3x sem juros", "tênis"),
        ("100 tênis sem juros roxinho", "tênis"),
        ("500 sofá à vista", "sofá"),
        ("500 sofá a vista no débito", "sofá"),
        ("500 sofá a vista no pix", "sofá no pix"),
        ("30 ingresso para a vista chinesa", "ingresso para a vista chinesa"),
        ("80 telefone fixo", "telefone fixo"),
    ],
)
def test_payment_words_leave_the_description(text, description):
    draft = one(text)
    assert (draft.description, draft.looks_recurring) == (description, False)


def test_per_parcel_with_no_interest_is_still_read():
    draft = one("tênis 3x sem juros de 40 roxinho")
    assert (draft.description, draft.amount_cents, draft.installments) == ("tênis", 12000, 3)


@pytest.mark.parametrize(
    "text, description",
    [
        ("Netflix 40 por mês", "Netflix"),
        ("40 Netflix todo mês no roxinho", "Netflix"),
        ("90 academia todos os meses", "academia"),
        ("50 plano mensal", "plano"),
        ("90 academia mensalidade fixa", "academia"),
        ("1200 aluguel fixo", "aluguel"),
        ("aluguel 1200 fixo no débito", "aluguel"),
        ("90 fixo de academia", "academia"),
        ("internet fixa 100 roxinho", "internet"),
        ("300 mensalidade da escola", "mensalidade da escola"),
    ],
)
def test_monthly_words_mark_the_draft(text, description):
    draft = one(text)
    assert (draft.description, draft.looks_recurring) == (description, True)


def test_every_day_of_month_keeps_the_date_and_marks():
    draft = one("90 academia todo dia 10")
    assert (draft.description, draft.looks_recurring) == ("academia", True)
    assert draft.purchase_date == date(2026, 11, 10)
    assert one("90 academia todo dia 10 do mês").description == "academia"


def test_installments_are_not_a_recurring_bill():
    draft = one("sofá 10x de 50 por mês roxinho")
    assert (draft.description, draft.looks_recurring) == ("sofá", False)


@pytest.mark.parametrize(
    "text, description",
    [
        ("120 mercado dividido com a Fulana", "mercado"),
        ("120 mercado, dividir com o Beltrano", "mercado"),
        ("120 no mercado, metade é do Beltrano", "mercado"),
        ("120 mercado metade com Fulana", "mercado"),
        ("120 mercado rachado com Fulana e Beltrano", "mercado"),
        ("120 pizza dividida com minha irmã no roxinho", "pizza"),
    ],
)
def test_split_is_left_for_the_person(text, description):
    draft = one(text)
    assert (draft.description, draft.amount_cents) == (description, 12000)
    assert "shares" in draft.missing


def test_divided_in_parcels_is_not_a_split():
    draft = one("150 sofá dividido em 3x roxinho")
    assert (draft.description, draft.installments, draft.missing) == ("sofá", 3, [])


@pytest.mark.parametrize(
    "text",
    [
        "estorno de 50 no roxinho",
        "50 estornado no roxinho",
        "a loja estornou 50",
        "estornaram 50",
        "devolução de 50 do tênis",
        "tênis devolvido 50",
        "50 de reembolso",
        "reembolsado 50",
        "chargeback de 50",
        "30 de pão e 50 de estorno",
        "30 de pão\nestorno 50",
    ],
)
def test_refund_is_never_an_expense(text):
    assert parse_simple(text, ALIASES, TODAY) is None
    assert parse_simple(text, ALIASES, TODAY, partly=True) is None


def test_giving_money_back_is_still_an_expense():
    assert one("devolvi 50 pro Beltrano").amount_cents == 5000
