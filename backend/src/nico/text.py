"""Texto seguro para corpo de requisição: sem NUL e sem surrogate solto.

NUL ("\\u0000") o Postgres recusa; surrogate solto ("\\ud800" no JSON) não codifica em UTF-8.
Os dois viravam 500. Aqui viram 422, sem devolver o valor na resposta.
"""

import unicodedata
from typing import Annotated

from pydantic import AfterValidator

INVALID_TEXT = "Texto com caractere inválido"


def is_safe_text(value: str) -> bool:
    return not any(ch == "\x00" or unicodedata.category(ch) == "Cs" for ch in value)


def check_text(value: str) -> str:
    if not is_safe_text(value):
        raise ValueError(INVALID_TEXT)
    return value


SafeText = Annotated[str, AfterValidator(check_text)]
