import pytest

from nico.emails import MAX_EMAIL, normalize_email


def test_trims_and_lowercases():
    assert normalize_email("  Ana.Teste@Example.COM \n") == "ana.teste@example.com"


def test_length_limit():
    domain = "@example.com"
    assert normalize_email("a" * (MAX_EMAIL - len(domain)) + domain)
    assert normalize_email("a" * (MAX_EMAIL - len(domain) + 1) + domain) is None


@pytest.mark.parametrize(
    "value",
    [
        "",
        "ana",
        "@example.com",
        "ana@",
        "ana@@example.com",
        "ana@ex@example.com",
        "ana@localhost",
        "ana@.example.com",
        "ana@example.com.",
        "a na@example.com",
        "ana@exam ple.com",
        "a\u00a0na@example.com",
        "a\x00na@example.com",
        "a\u200bna@example.com",
        "a\ud800na@example.com",
    ],
)
def test_invalid(value):
    assert normalize_email(value) is None
