"""Leitura de datas relativas em pt-BR, no fuso de São Paulo (decisão 002).

Lógica pura, só stdlib. A data sai daqui, nunca do modelo de IA.
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

_SP = ZoneInfo("America/Sao_Paulo")

_WORDS = {"hoje": 0, "ontem": 1, "anteontem": 2}
_WORD_RE = re.compile(r"\b(hoje|ontem|anteontem)\b")
_NUMERIC_RE = re.compile(r"(?<![\d/])(\d{1,2})/(\d{1,2})(?:/(\d{4}|\d{2}))?(?![\d/])")
_DAY_RE = re.compile(r"\bdia\s+(\d{1,2})\b")
_MONTHS = (
    *("janeiro", "fevereiro", "mar[çc]o", "abril", "maio", "junho", "julho", "agosto"),
    *("setembro", "outubro", "novembro", "dezembro"),
)
# "14 de dezembro", com ou sem "dia" antes e o ano depois.
MONTH_NAME_RE = re.compile(
    r"(?<![\d/.,])(?:\bdia\s+)?\b(?P<day>\d{1,2})[ºo°]?\s+de\s+"
    rf"(?P<month>{'|'.join(_MONTHS)})\b(?:\s+de\s+(?P<year>\d{{4}})\b)?",
    re.IGNORECASE,
)

# Dia da semana, com o "na" antes e o "-feira"/"passada" depois, que saem junto.
_WEEKDAY_RE = re.compile(
    r"(?<![\w-])(?P<prefix>(?:(?:n[ao]|nest[ae]|ness[ae])\s+)?(?:[úu]ltim[ao]\s+)?)"
    r"(?P<name>segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)"
    r"(?P<feira>(?:-|\s+)feira\b)?(?P<last>\s+passad[ao]\b)?(?![\w-])",
    re.IGNORECASE,
)
_WEEKDAYS = ("seg", "ter", "qua", "qui", "sex", "s", "d")  # começo do nome, na ordem de `weekday()`
# "toda sexta" repete, "próxima sexta" e "sexta que vem" ainda não chegaram.
_NEVER_AFTER = {"toda", "todo", "todas", "todos", "próxima", "proxima", "próximo", "proximo"}
_COMING_RE = re.compile(r"\s+que\s+vem\b", re.IGNORECASE)
# "carne de segunda", "a segunda": ordinal ou qualidade, se não houver "-feira" ou "passada".
_NOT_A_DAY_AFTER = {"de", "da", "do", "a", "uma", "as", "às", "nas"}
_NOT_A_WEEKEND_AFTER = {"do", "seu"}  # "bar do Domingo": nome
# "segunda parcela", "quinta vez", "Quinta da Boa Vista".
_NOT_A_DAY_BEFORE_RE = re.compile(
    r"\s+(?:(?:parcela|presta[çc][ãa]o|via|vez|m[ãa]o|etapa|dose|unidade|rodada|temporada|aula"
    r"|sess[ãa]o)\b|d[aeo]s?\s+(?!(?:manh[ãa]|tarde|noite|semana|m[êe]s)\b))",
    re.IGNORECASE,
)
_DAY_THEN_RE = re.compile(
    r"\s*(?:$|[.,;:!?)]|r\$|\d)|\s+(?:n[ao]|em|com|pel[ao]|foi|deu|cedo)\b", re.IGNORECASE
)

# Dia que ainda não chegou: a data fica em dúvida.
TOMORROW_RE = re.compile(
    r"\b(?:(?:para|pra)\s+)?(?P<after>depois\s+de\s+)?amanh[ãa]\b", re.IGNORECASE
)
_ANY_WEEKDAY = r"(?:segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo)(?:[-\s]feira)?"
# Diz mais ou menos quando, sem dar o dia.
VAGUE_DATE_RE = re.compile(
    r"\b(?:(?:n[ao]|nest[ae]|ness[ae]|em|d[ao]|de)\s+)?"
    r"(?:(?:semana|m[êe]s)\s+(?:passad[ao]|que\s+vem)|outro\s+dia|esses\s+dias"
    rf"|pr[óo]xim[ao]\s+{_ANY_WEEKDAY}|{_ANY_WEEKDAY}\s+que\s+vem)\b",
    re.IGNORECASE,
)


def _is_weekday_date(match: re.Match[str]) -> bool:
    before = match.string[: match.start()]
    after = match.string[match.end() :]
    words = re.findall(r"\w+", before.lower())
    previous = words[-1] if words else ""
    if previous in _NEVER_AFTER or _COMING_RE.match(after):
        return False
    if match["feira"] or match["last"]:
        return True
    if match["name"].lower() in ("sábado", "sabado", "domingo"):
        return previous not in _NOT_A_WEEKEND_AFTER
    if _NOT_A_DAY_BEFORE_RE.match(after):
        return False
    prefix = match["prefix"].lower().split()
    if prefix and prefix[0] != "no":
        return True
    if previous in _NOT_A_DAY_AFTER:
        return False
    # Sem mais nada que diga que é dia: no começo, no fim ou antes do valor, do meio ou do lugar
    # ("cinema sexta 40", "cinema sexta no azul").
    return not words or _DAY_THEN_RE.match(after) is not None


def take_weekdays(text: str) -> tuple[int, str]:
    """Quantos dias da semana o texto diz como data e o texto sem eles."""
    hits = 0

    def remove(match: re.Match[str]) -> str:
        nonlocal hits
        if not _is_weekday_date(match):
            return match.group()
        hits += 1
        return " "

    rest = _WEEKDAY_RE.sub(remove, text)
    return hits, rest


def today_sp() -> date:
    """Data de hoje em São Paulo (independe do fuso da máquina)."""
    return datetime.now(_SP).date()


def _previous_month(year: int, month: int) -> tuple[int, int]:
    return (year - 1, 12) if month == 1 else (year, month - 1)


def parse_date_pt(text: str, today: date) -> date | None:
    """Converte uma data escrita em pt-BR em `date`; `None` se o texto não tem data.

    Aceita `hoje`, `ontem`, `anteontem`, `dia 10`, `14 de dezembro` (com ou sem ano),
    `10/11`, `10/11/2026`, `10/11/26` e dia da semana (`sexta`, `sábado passado`), que é o
    último que passou, nunca hoje. "Amanhã" e "semana passada" ficam com quem chama
    (`TOMORROW_RE`, `VAGUE_DATE_RE`), porque a data fica em dúvida.
    Datas sem ano e `dia N` nunca caem no futuro: voltam ao mês ou ao ano anterior.
    Data inexistente (31/02) levanta `ValueError`.
    """
    text = text.lower()

    match = _NUMERIC_RE.search(text)
    if match:
        day, month = int(match.group(1)), int(match.group(2))
        year_text = match.group(3)
        if year_text is not None:
            year = int(year_text)
            if len(year_text) == 2:
                year += 2000
            return date(year, month, day)
        result = date(today.year, month, day)
        if result > today:
            result = date(today.year - 1, month, day)
        return result

    match = _WORD_RE.search(text)
    if match:
        return today - timedelta(days=_WORDS[match.group(1)])

    match = MONTH_NAME_RE.search(text)
    if match:
        said = match["month"].lower()
        month = next(i for i, name in enumerate(_MONTHS, 1) if re.fullmatch(name, said))
        if match["year"]:
            return date(int(match["year"]), month, int(match["day"]))
        result = date(today.year, month, int(match["day"]))
        return result if result <= today else date(today.year - 1, month, int(match["day"]))

    match = _DAY_RE.search(text)
    if match:
        day = int(match.group(1))
        year, month = today.year, today.month
        if day > today.day:
            year, month = _previous_month(year, month)
        return date(year, month, day)

    for match in _WEEKDAY_RE.finditer(text):
        if _is_weekday_date(match):
            name = match["name"].replace("á", "a")
            weekday = next(i for i, start in enumerate(_WEEKDAYS) if name.startswith(start))
            return today - timedelta(days=(today.weekday() - weekday) % 7 or 7)

    return None
