import pytest

from nico.merchants import clean_merchant


@pytest.mark.parametrize(
    "prefix",
    [
        "PAG",
        "MP",
        "IFD",
        "SumUp",
        "Stone",
        "Ton",
        "PagSeguro",
        "PagBank",
        "MercadoPago",
        "Mercado Pago",
        "PicPay",
        "InfinitePay",
        "Cielo",
        "Getnet",
        "iFood",
    ],
)
@pytest.mark.parametrize("separator", ["*", " *", "* ", " * "])
def test_prefix_with_asterisk(prefix, separator):
    for written in (prefix, prefix.lower(), prefix.upper()):
        assert clean_merchant(f"{written}{separator}Padaria Sol") == "Padaria Sol"


@pytest.mark.parametrize("prefix", ["SumUp", "PagSeguro", "InfinitePay", "sumup", "PAGSEGURO"])
def test_distinct_name_without_asterisk(prefix):
    assert clean_merchant(f"{prefix} Padaria Sol") == "Padaria Sol"


@pytest.mark.parametrize(
    "description",
    [
        "Stone Pub",
        "Ton Lanches",
        "Cielo Modas",
        "SumUp",
        "SumUpermercado",
        "PAG*",
        "SumUp *",
        "PAG* - ",
        "2*3",
        "Padaria PAG*Sol",
        "Casa*Nova",
        " PAG*Padaria Sol",
        "Padaria Sol",
        "",
    ],
)
def test_kept_as_is(description):
    assert clean_merchant(description) == description


def test_removes_only_one_prefix():
    assert clean_merchant("MP*PAG*Padaria Sol") == "PAG*Padaria Sol"


def test_rest_comes_back_untouched():
    assert clean_merchant("PAG*AÇAÍ do  Zé") == "AÇAÍ do  Zé"
