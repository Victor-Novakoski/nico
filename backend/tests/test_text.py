import pytest

from nico.text import check_text


@pytest.mark.parametrize("value", ["", "Mercado", "ação ñ 日本 😀", "linha\nnova", "a\ud7ffb"])
def test_check_text_accepts_normal_text(value):
    assert check_text(value) == value


@pytest.mark.parametrize("value", ["\x00", "a\x00b", "a\ud800", "\udfff", "x\udc00y"])
def test_check_text_rejects_nul_and_surrogate(value):
    with pytest.raises(ValueError, match="Texto com caractere inválido"):
        check_text(value)
