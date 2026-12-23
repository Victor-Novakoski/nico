from datetime import date

import pytest

from nico.ai.schema import Category, ExtractedItem, Extraction, Method, Person, validate

TODAY = date(2026, 11, 25)
METHODS = [
    Method("m1", ["roxinho", "cartao roxo"], "credito"),
    Method("m2", ["debito", "conta azul"], "debito"),
    Method("m3", ["pix"], "pix"),
]
PEOPLE = [Person("p1", ["Ana"]), Person("p2", ["Beto", "Beto Souza"])]


def one(**kwargs):
    return validate(Extraction(items=[ExtractedItem(**kwargs)]), METHODS, PEOPLE, TODAY)[0]


def test_valid_item():
    d = one(
        description="mercado",
        amount_text="R$ 1.234,56",
        method="no roxinho",
        installments=3,
        date_text="ontem",
        person="Ana",
    )
    assert d.amount_cents == 123456
    assert (d.method_id, d.method_type) == ("m1", "credito")
    assert d.purchase_date == date(2026, 11, 24)
    assert d.installments == 3
    assert d.person_id == "p1"
    assert d.missing == []
    assert d.sources["amount"] == "ia"
    assert d.sources["method_id"] == "ia"


def test_amount_that_does_not_read_is_missing():
    for text in ("doze cinquenta", "1,234.56", "0", "", None):
        d = one(description="pao", amount_text=text, method="pix", person="Ana")
        assert d.amount_cents is None
        assert "amount" in d.missing


def test_unknown_method_is_empty_and_missing():
    d = one(description="pao", amount_text="15", method="cartao verde", person="Ana")
    assert d.method_id is None and d.method_type is None
    assert "method_id" in d.missing


def test_no_method_is_empty_and_missing():
    d = one(description="pao", amount_text="15", person="Ana")
    assert d.method_id is None
    assert "method_id" in d.missing


def test_debit_with_three_installments_becomes_one():
    d = one(description="tenis", amount_text="300", method="debito", installments=3, person="Ana")
    assert d.installments == 1
    assert "installments" in d.missing
    assert d.method_id == "m2"


def test_credit_keeps_installments_and_cash_one_is_fine():
    assert one(amount_text="300", method="roxinho", installments=3).installments == 3
    d = one(amount_text="30", method="pix", installments=1)
    assert d.installments == 1 and "installments" not in d.missing


def test_unknown_person_is_empty_and_missing():
    d = one(description="pao", amount_text="15", method="pix", person="Zeca")
    assert d.person_id is None
    assert "person_id" in d.missing


def test_invalid_date_is_missing_and_absent_date_is_today():
    bad = one(amount_text="15", date_text="31/02")
    assert bad.purchase_date is None and "purchase_date" in bad.missing
    none = one(amount_text="15")
    assert none.purchase_date == TODAY
    assert none.sources["purchase_date"] == "padrao"


def test_empty_list():
    assert validate(Extraction(items=[]), METHODS, PEOPLE, TODAY) == []


def test_json_schema_has_list_of_items():
    schema = Extraction.model_json_schema()
    assert schema["properties"]["items"]["type"] == "array"
    item = schema["$defs"]["ExtractedItem"]["properties"]
    assert {"description", "amount_text", "method", "installments", "date_text", "person"} <= set(
        item
    )


def test_null_written_as_text_counts_as_empty():
    d = one(description="pao", amount_text="15", method="pix", date_text="null", person="None")
    assert d.purchase_date == TODAY
    assert d.sources["purchase_date"] == "padrao"
    assert d.person_id is None
    assert "purchase_date" not in d.missing


def with_text(text, **kwargs):
    extraction = Extraction(items=[ExtractedItem(**kwargs)])
    return validate(extraction, METHODS, PEOPLE, TODAY, text)[0]


def test_person_and_method_not_in_sentence_are_refused():
    d = with_text("15 de pao", description="pao", amount_text="15", method="pix", person="Ana")
    assert d.person_id is None and "person_id" in d.missing
    assert d.method_id is None and "method_id" in d.missing


def test_person_and_method_cited_by_any_alias_are_kept():
    d = with_text(
        "15 de pao pro Beto Souza no cartão roxo",
        description="pao",
        amount_text="15",
        method="roxinho",
        person="Beto",
    )
    assert (d.method_id, d.person_id) == ("m1", "p2")


def date_of(text, *date_texts):
    items = [ExtractedItem(description="x", amount_text="10", date_text=d) for d in date_texts]
    return validate(Extraction(items=items), METHODS, PEOPLE, TODAY, text)


def test_non_date_in_sentence_without_date_is_today():
    for junk in ("3x", "30 de uber", "no mercado", "20"):
        [d] = date_of("30 de uber em 3x", junk)
        assert d.purchase_date == TODAY
        assert d.sources["purchase_date"] == "padrao"
        assert "purchase_date" not in d.missing


def test_bare_day_number_uses_dia_n_from_sentence():
    [d] = date_of("dia 10 foram 200 de luz no pix", "10")
    assert d.purchase_date == date(2026, 11, 10)
    assert d.sources["purchase_date"] == "frase"


def test_unreadable_date_uses_the_sentence_date_with_one_item():
    [d] = date_of("gasolina ontem", "onemês atrás")
    assert d.purchase_date == date(2026, 11, 24)


def test_unreadable_date_with_two_items_and_a_date_stays_missing():
    a, b = date_of("ontem 42 no mercado e 60 de gás", "ontem", "onemês atrás")
    assert a.purchase_date == date(2026, 11, 24)
    assert b.purchase_date is None and "purchase_date" in b.missing


def test_without_sentence_unreadable_date_stays_missing():
    [d] = validate(
        Extraction(items=[ExtractedItem(description="x", amount_text="10", date_text="3x")]),
        METHODS,
        PEOPLE,
        TODAY,
    )
    assert d.purchase_date is None and "purchase_date" in d.missing


def test_amount_with_description_reads_the_first_number():
    d = with_text("15 de sorvete no pix", description="sorvete", amount_text="15 de sorvete")
    assert d.amount_cents == 1500
    for junk in ("cartão azul", "cento e vinte reais"):
        d = with_text("gasolina no cartão azul", description="x", amount_text=junk)
        assert d.amount_cents is None and "amount" in d.missing


def test_amount_not_in_sentence_is_refused():
    d = with_text("comprei pão na padaria", description="pão", amount_text="15 de pão")
    assert d.amount_cents is None and "amount" in d.missing
    d = with_text("doze e cinco de pão", description="pão", amount_text="12,05")
    assert d.amount_cents is None
    d = with_text("R$ 1.234,56 na loja", description="loja", amount_text="1.234,56")
    assert d.amount_cents == 123456


CATEGORIES = [Category("c1", "Combustível"), Category("c2", "Mercado")]


def with_category(category):
    item = ExtractedItem(description="posto", amount_text="40", category=category)
    return validate(Extraction(items=[item]), METHODS, PEOPLE, TODAY, "40 no posto", CATEGORIES)[0]


def test_category_from_closed_list_even_if_not_in_sentence():
    draft = with_category(" combustivel ")
    assert draft.category_id == "c1"


def test_category_outside_list_or_blank_is_empty():
    assert with_category("Lazer").category_id is None
    assert with_category("null").category_id is None
    assert with_category(None).category_id is None


def parts(text, *items):
    extraction = Extraction(items=[ExtractedItem(**i) for i in items])
    return validate(extraction, METHODS, PEOPLE, TODAY, text)


def test_installments_put_in_date_text_belong_to_the_item():
    [d] = parts(
        "2.500 de geladeira no roxinho em 10x",
        {"amount_text": "2.500", "method": "roxinho", "date_text": "10x"},
    )
    assert d.installments == 10
    assert d.sources["installments"] == "frase"
    assert d.purchase_date == TODAY


def test_single_item_takes_the_only_nx_of_the_sentence():
    [d] = parts("89,90 de tenis no roxinho em 3x", {"amount_text": "89,90", "method": "roxinho"})
    assert d.installments == 3


def test_two_items_do_not_guess_installments_from_the_sentence():
    a, b = parts(
        "120 no roxinho em 3x e 15 de pao no pix",
        {"amount_text": "120", "method": "roxinho"},
        {"amount_text": "15", "method": "pix"},
    )
    assert (a.installments, b.installments) == (1, 1)


def test_recovered_installments_on_cash_are_refused():
    [d] = parts(
        "300 de cadeira no pix em 2x", {"amount_text": "300", "method": "pix", "date_text": "2x"}
    )
    assert d.installments == 1 and "installments" in d.missing


@pytest.mark.parametrize(
    ("text", "amount_text", "cents"),
    [
        ("cento e vinte no mercado", "cento e vinte", 12000),
        ("cento e vinte no mercado", "120", 12000),
        ("doze e cinquenta de pão", "12,50", 1250),
        ("cinquenta reais de sorvete", "cinquenta reais de sorvete", 5000),
        ("dois cafés 12", "12", 1200),
        ("15 de sorvete e dois cafés", "15 de sorvete", 1500),
    ],
)
def test_spelled_amount_said_by_the_sentence(text, amount_text, cents):
    assert with_text(text, description="x", amount_text=amount_text).amount_cents == cents


@pytest.mark.parametrize(
    ("text", "amount_text"),
    [
        ("cento e vinte no mercado", "vinte"),
        ("cento e vinte no mercado", "cento"),
        ("dois cafés 12", "dois"),
        ("12 e cinquenta de pão", "12"),
        ("12 e cinquenta de pão", "12 e cinquenta"),
        ("12 e cinquenta de pão", "cinquenta"),
        ("doze reais e 50", "50"),
        ("doze reais e 50", "doze reais e 50"),
        ("cinquenta reais 2 pães", "cinquenta reais 2 pães"),
        ("dez reais de pão e cinco reais de leite", "dez reais de pão e cinco reais"),
        ("sofá em três vezes", "três"),
    ],
)
def test_loose_piece_of_the_amount_is_refused(text, amount_text):
    d = with_text(text, description="x", amount_text=amount_text)
    assert d.amount_cents is None and "amount" in d.missing


def test_single_item_takes_spelled_times():
    [d] = parts("sofá em três vezes no roxinho", {"method": "roxinho"})
    assert d.installments == 3
    assert d.sources["installments"] == "frase"


def test_spelled_and_digit_times_do_not_guess():
    [d] = parts("sofá 2x em três vezes no roxinho", {"method": "roxinho"})
    assert d.installments == 1


@pytest.mark.parametrize(
    ("text", "amount_text", "asked", "cents", "installments"),
    [
        ("tenis em 3x de 40 no roxinho", "40", 3, 12000, 3),
        ("tenis 3 vezes de 40 no roxinho", "40", None, 12000, 3),
        ("tenis 120 em 3x de 40 no roxinho", "120", 3, 12000, 3),
        ("tenis 120 em 3x de 40 no roxinho", "40", 3, 12000, 3),
        ("tenis 100 em 3x de 40 no roxinho", "100", 3, None, 3),
        ("tenis 120 em 3x no roxinho", "120", 3, 12000, 3),
    ],
)
def test_value_of_the_parcel_becomes_the_total(text, amount_text, asked, cents, installments):
    item = ExtractedItem(
        description="tenis", amount_text=amount_text, method="roxinho", installments=asked
    )
    [d] = validate(Extraction(items=[item]), METHODS, PEOPLE, TODAY, text)
    assert (d.amount_cents, d.installments) == (cents, installments)
    assert ("amount" in d.missing) == (cents is None)
