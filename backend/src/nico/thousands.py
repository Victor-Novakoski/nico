"""Algarismo seguido de "mil" ("50 mil", "2,5 mil", "3 mil e 500") em algarismos só.

Lógica pura, só stdlib. A troca não muda o tamanho do texto, então as posições dos trechos
continuam valendo: "50 mil" vira "050000".
"""

from __future__ import annotations

import re

from nico.spelled import NUMBER_WORDS, find_spelled, fold

# "dia 10 mil reais" é dia 10, e "10/11 mil reais" é uma data e um valor.
_MIL_RE = re.compile(
    r"(?<![\w.,/])(?<!\bdia )(?P<number>\d+(?:[.,]\d+)*)\s*(?P<unit>mil|milh[ãa]o|milh[õo]es)"
    r"(?![\w-])",
    re.IGNORECASE,
)
_READABLE_RE = re.compile(r"(\d{1,3})(?:[.,](\d{1,2}))?")
_NOT_REST = r"(?![\w/]|[.,]\d|\s*(?:x|vezes|mil|centavos?)\b)"
_AND_DIGITS_RE = re.compile(rf"\s+e\s+(\d{{1,3}}){_NOT_REST}", re.IGNORECASE)
_LOOSE_DIGITS_RE = re.compile(rf"\s+\d+{_NOT_REST}", re.IGNORECASE)
_GAP_RE = re.compile(r"[ \t]+(?:e[ \t]+)?", re.IGNORECASE)
# Depois de "3 mil e 500" só isto deixa claro que o 500 é do mesmo valor.
_ENDS_VALUE_RE = re.compile(
    r"\s*(?:$|[\n;,.!?)]|(?:reais|real|no|na|em|com|pelo|pela|hoje|ontem|anteontem|dia)\b)",
    re.IGNORECASE,
)


def expand_thousands(text: str, one_value: bool = False) -> str:
    """Troca cada "N mil" pelo número inteiro, do mesmo tamanho.

    `ValueError` se não der para saber o valor ("3 mil 500", "50 milhões"). Com `one_value`,
    "3 mil e 500 de salário" é um valor só; sem isso, pode ser outro gasto e fica em dúvida."""
    out, at = [], 0
    for match in _MIL_RE.finditer(text):
        number = _READABLE_RE.fullmatch(match["number"])
        if number is None or fold(match["unit"]) != "mil":
            raise ValueError("milhar em dúvida")
        value = int(number[1]) * 1000 + int((number[2] or "").ljust(3, "0"))
        rest, end = _rest(text, match.end())
        if rest:
            alone = one_value or not _says_what(text[: match.start()])
            if number[2] or not (alone or _ENDS_VALUE_RE.match(text, end)):
                raise ValueError("milhar em dúvida")
        out.append(text[at : match.start()])
        out.append(str(value + rest).zfill(end - match.start()))
        at = end
    return "".join(out) + text[at:]


def _rest(text: str, at: int) -> tuple[int, int]:
    """O que vem depois do "mil" ("e 500", "quinhentos e vinte") e onde acaba."""
    digits = _AND_DIGITS_RE.match(text, at)
    if digits:
        return int(digits[1]), digits.end()
    if _LOOSE_DIGITS_RE.match(text, at):
        raise ValueError("milhar em dúvida")
    gap = _GAP_RE.match(text, at)
    if gap is None:
        return 0, at
    after = text[gap.end() :]
    word = re.match(r"[^\W\d_]+", after)
    if word is None or fold(word.group()) not in NUMBER_WORDS:
        return 0, at
    spelled = [a for a in find_spelled(after) if a.start == 0]
    if not spelled or spelled[0].cents % 100 or spelled[0].cents >= 100_000:
        raise ValueError("milhar em dúvida")
    return spelled[0].cents // 100, gap.end() + spelled[0].end


def _says_what(before: str) -> bool:
    """Antes do valor a linha já disse o que foi comprado ("sofá 3 mil e 200 de mercado")."""
    line = re.split(r"[\n;]", before)[-1]
    words = [fold(w) for w in re.findall(r"[^\W\d_]+", line)]
    return any(w not in {"r", "gastei", "paguei", "comprei", "hoje", "ontem"} for w in words)
