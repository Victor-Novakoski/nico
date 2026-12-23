"""Parcela que já começou, dita na frase: "tênis 450, 9 de 10", "parcela 9/10" (decisão 016).

Lógica pura, só stdlib. Só acha onde a frase diz; quem separa os gastos é `rules`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

MAX_COUNT = 72  # o mesmo limite de parcelas da compra

_WORD = r"(?:(?:n?[ao]s?\s+)?parcelas?\s+(?:n[úu]mero\s+)?)"
# Não é parcela: valor ("3 de 10 reais", "2 de 10,50"), data ("3 de 10 de maio") nem conta.
_END = r"(?![\w/]|[.,]\d|\s*(?:x|vezes|reais|real|centavos?|mil)\b|\s+de\b)"
_START = r"(?<![\w.,/$])(?<!\$ )(?<!\bdia )"
_ONGOING_RE = re.compile(
    rf"{_START}(?:(?P<word>{_WORD})(?P<a>\d{{1,2}})\s*(?:/|\s(?:de|do)\s)\s*(?P<b>\d{{1,2}})"
    rf"|(?<!\bem )(?<!\be )(?P<c>\d{{1,2}})\s+de\s+(?P<d>\d{{1,2}})){_END}",
    re.IGNORECASE,
)
# "389 de 10": a transcrição grudou o valor e a parcela ("380, 9 de 10").
_GLUED_RE = re.compile(rf"{_START}(?:r\$\s*)?\d{{3,}}\s+de\s+(?P<b>\d{{1,2}}){_END}", re.IGNORECASE)


@dataclass(frozen=True)
class Ongoing:
    current: int | None  # `None`: não deu para separar do valor
    count: int
    start: int
    end: int
    says_parcel: bool  # a frase usa a palavra "parcela"


def find_ongoing(text: str) -> list[Ongoing]:
    """Cada "N de M" que pode ser a parcela N de M, na ordem da frase."""
    found = []
    for match in _ONGOING_RE.finditer(text):
        current, count = int(match["a"] or match["c"]), int(match["b"] or match["d"])
        if 1 <= current <= count and 2 <= count <= MAX_COUNT:
            found.append(Ongoing(current, count, *match.span(), match["word"] is not None))
    for match in _GLUED_RE.finditer(text):
        if 2 <= int(match["b"]) <= MAX_COUNT:
            found.append(Ongoing(None, int(match["b"]), *match.span(), False))
    return sorted(found, key=lambda o: o.start)


def blank(text: str, found: list[Ongoing]) -> str:
    """O texto com espaços no lugar das parcelas: o tamanho não muda, e as posições valem."""
    for item in found:
        text = text[: item.start] + " " * (item.end - item.start) + text[item.end :]
    return text
