from datetime import datetime, timedelta

from nico.categories import suggest, words_for_rule

T0 = datetime(2026, 1, 10, 12, 0)


def test_words_for_rule_dedup_and_short_words():
    assert words_for_rule("Pão de queijo no Mercado, pão 15") == ["pao", "queijo", "mercado"]


def test_words_for_rule_only_fillers_and_numbers():
    assert words_for_rule("de 120 no 3x em 15,50") == []


def test_one_word():
    assert suggest("Padaria", {"padaria": ("alimentacao", T0)}) == "alimentacao"


def test_accent_and_case():
    assert suggest("PÃO francês", {"pao": ("alimentacao", T0)}) == "alimentacao"


def test_several_words_same_category():
    rules = {"pao": ("alimentacao", T0), "queijo": ("alimentacao", T0)}
    assert suggest("pão com queijo", rules) == "alimentacao"


def test_conflict_most_recent_wins():
    rules = {
        "uber": ("transporte", T0),
        "pizza": ("lazer", T0 + timedelta(days=1)),
    }
    assert suggest("pizza uber", rules) == "lazer"


def test_tie_is_deterministic():
    rules = {"uber": ("transporte", T0), "pizza": ("lazer", T0)}
    assert suggest("uber pizza", rules) == "lazer"
    assert suggest("pizza uber", rules) == "lazer"


def test_no_rule_returns_none():
    assert suggest("cinema", {"padaria": ("alimentacao", T0)}) is None


def test_only_fillers_and_numbers_returns_none():
    assert suggest("de 120 no 3x", {"de": ("x", T0)}) is None
