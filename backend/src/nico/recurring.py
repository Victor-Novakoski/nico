"""Entrada que se repete ("salário fixo", "todo mês", "todo dia 10") numa frase.

Lógica pura, só stdlib. Os trechos lidos viram espaços, então as posições continuam valendo.
A transcrição escreve "todo dia 10" como "todo dia, R$ 10": depois de "dia", o número é o dia.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from nico.dates import MONTH_NAME_RE
from nico.spelled import parse_spelled

_MONTH = r"m[êe]s"
_MONTHLY_RE = re.compile(
    rf"\b(?:de\s+)?(?:tod[oa]s?\s+(?:o\s+)?{_MONTH}|todos\s+os\s+meses|(?:por|ao|(?:a\s+)?cada)"
    rf"\s+{_MONTH}|mensal(?:mente)?|fix[oa])\b",
    re.IGNORECASE,
)
_WORD_DAY = (
    r"(?:(?:vinte|trinta)\s+e\s+(?:um|dois|tr[êe]s|quatro|cinco|seis|sete|oito|nove)|primeiro|um"
    r"|dois|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze"
    r"|dezesseis|dezessete|dezoito|dezenove|vinte|trinta)\b"
)
_DAY_RE = re.compile(
    r"\b(?:no\s+)?(?P<every>tod[oa]s?\s+(?:os?\s+)?)?dias?\b[\s,.:]*"
    rf"(?:(?:r\$\s*)?(?P<number>\d{{1,2}})(?:,00|[ºo°])?|(?P<word>{_WORD_DAY}))"
    # "dia 10 mil reais" e "todo dia 10 reais": pode ser o valor.
    r"(?![\w/]|[.,]\d|\s+(?:mil|reais|real|centavos?|e\s+\w+\s+mil)\b)"
    rf"(?P<of_month>\s+d[eo]\s+(?:(?:todo|cada)\s+)?{_MONTH}\b)?",
    re.IGNORECASE,
)
# "quinto dia útil": repete, mas o dia muda a cada mês.
_WORKDAY_RE = re.compile(
    r"\b(?:no\s+)?(?P<every>tod[oa]s?\s+(?:o\s+)?)?(?:\w+[º°]?\s+)?dia\s+[úu]til\b"
    rf"(?P<of_month>\s+d[eo]\s+(?:(?:todo|cada)\s+)?{_MONTH}\b)?",
    re.IGNORECASE,
)
_NOT_MONTHLY_RE = re.compile(
    r"\btod[oa]s?\s+(?:[oa]s?\s+)?(?:dias?|semanas?|anos?)\b"
    r"|\b(?:por|cada)\s+(?:dia|semana|ano|hora)\b|\b(?:semanal|quinzenal)(?:mente)?\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class Recurring:
    # `None`: a frase diz que repete, mas não em que dia.
    day: int | None
    # "todo dia 10" fala da regra; só "dia 10", de quando caiu.
    is_rule: bool
    # "todo quinto dia útil": o dia muda, e a pessoa precisa escolher um.
    varies: bool
    rest: str
    span: tuple[int, int]


def find_recurring(text: str) -> Recurring | None:
    """`None` se a frase não diz que repete. `ValueError` se repete de um jeito que o app não
    tem (toda semana) ou se ficar em dúvida (dois dias, dia que não existe)."""
    workdays = list(_WORKDAY_RE.finditer(text))
    rest = _blank(text, workdays)
    # Com o nome do mês é uma data só, e quem lê é o leitor de datas.
    hidden = _blank(rest, list(MONTH_NAME_RE.finditer(rest)))
    days = list(_DAY_RE.finditer(hidden))
    every = [m for m in [*days, *workdays] if m["every"] or _says_every(m["of_month"])]
    rest = _blank(rest, days)
    monthly = list(_MONTHLY_RE.finditer(rest))
    rest = _blank(rest, monthly)
    if _NOT_MONTHLY_RE.search(rest):
        raise ValueError("repetição que não é por mês")
    if not every and not monthly:
        return None
    if len(days) + len(workdays) > 1:
        raise ValueError("mais de um dia")
    day = _number(days[0]) if days else None
    marks = days or workdays or monthly
    return Recurring(
        day=day,
        is_rule=bool(days and every),
        varies=bool(workdays),
        rest=rest,
        span=marks[0].span(),
    )


def _says_every(of_month: str | None) -> bool:
    return bool(of_month and re.search(r"todo|cada", of_month, re.IGNORECASE))


def _number(match: re.Match[str]) -> int:
    if match["number"]:
        day = int(match["number"])
    elif match["word"].lower() == "primeiro":
        day = 1
    else:
        day = parse_spelled(match["word"]) // 100
    if not 1 <= day <= 31:
        raise ValueError("dia que não existe")
    return day


def _blank(text: str, found: list[re.Match[str]]) -> str:
    for match in found:
        text = text[: match.start()] + " " * len(match.group()) + text[match.end() :]
    return text
