"""O valor da parcela dito na frase: "3x de 40", "em três vezes de cem reais".

Lógica pura, só stdlib. Só acha o trecho; quem multiplica e confere com o total é quem chama.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from nico.money import parse_brl
from nico.spelled import digit_goes_on_in_words, find_spelled, find_spelled_times

_TIMES_RE = re.compile(r"(?<![\w.,/])(\d{1,2})(?:\s*x|\s+vezes)\b", re.IGNORECASE)
# "sem juros" costuma vir no meio: "3x sem juros de 40".
_OF_RE = re.compile(r"\s+(?:sem\s+juros\s+)?de\s+", re.IGNORECASE)
_DIGITS_RE = re.compile(
    r"(?P<value>(?:r\$\s*)?\d+(?:[.,]\d+)*)(?:\s*(?:reais|real)\b)?"
    r"(?![\w/]|[.,]\d|\s*(?:x|vezes|centavos?)\b"
    r"|\s+de\s+(?:janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro"
    r"|novembro|dezembro)\b)",
    re.IGNORECASE,
)
_EACH_RE = re.compile(r"\s+cada(?:\s+uma)?\b", re.IGNORECASE)
_EM_RE = re.compile(r"\bem\s+$", re.IGNORECASE)
# "3x de 12 e 50": o valor pode continuar depois do "e".
_GOES_ON_RE = re.compile(r"\s+e\s+\d", re.IGNORECASE)


@dataclass(frozen=True)
class PerParcel:
    count: int
    cents: int  # de cada parcela
    times: tuple[int, int]  # "3x"
    value: tuple[int, int]  # "40"
    span: tuple[int, int]  # "em 3x de 40 reais cada"

    @property
    def total_cents(self) -> int:
        return self.count * self.cents

    def matches(self, total_cents: int) -> bool:
        """O total dito bate com as parcelas, a menos dos centavos da divisão
        ("100 em 3x de 33,33")."""
        return abs(total_cents - self.total_cents) < self.count


def find_per_parcel(text: str) -> PerParcel | None:
    """O único "N vezes de V" do texto.

    `ValueError` se houver mais de um ou se o valor depois do "de" ficar em dúvida."""
    times = [(int(m[1]), m.start(), m.end()) for m in _TIMES_RE.finditer(text)]
    times += [(t.count, t.start, t.end) for t in find_spelled_times(text, need_em=False)]
    found = [p for t in times if (p := _read(text, *t)) is not None]
    if len(found) > 1:
        raise ValueError("mais de um valor de parcela")
    return found[0] if found else None


def _read(text: str, count: int, start: int, end: int) -> PerParcel | None:
    of = _OF_RE.match(text, end)
    if of is None:
        return None
    at = of.end()
    rest = text[at:]
    digits = _DIGITS_RE.match(rest)
    if digits:
        cents = parse_brl(digits["value"])
        value, stop = (at, at + digits.end("value")), at + digits.end()
        if _GOES_ON_RE.match(text, stop) or digit_goes_on_in_words(rest):
            raise ValueError("valor da parcela em dúvida")
    elif re.match(r"(?:r\$\s*)?\d", rest, re.IGNORECASE):
        raise ValueError("valor da parcela em dúvida")
    else:
        spelled = [a for a in find_spelled(rest) if a.start == 0]
        if not spelled:  # "3x de tênis"
            return None
        cents = spelled[0].cents
        stop = at + spelled[0].end
        value = (at, stop)
    if count < 1 or not cents:
        raise ValueError("parcela inválida")
    each = _EACH_RE.match(text, stop)
    em = _EM_RE.search(text, 0, start)
    span = (em.start() if em else start, each.end() if each else stop)
    return PerParcel(count, cents, (start, end), value, span)
