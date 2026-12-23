"""Lê as linhas de uma fatura de cartão em CSV ou OFX (decisão 017).

Lógica pura, só stdlib. O arquivo fica só na memória e as mensagens de erro são fixas:
nunca levam trecho do conteúdo. Dinheiro em centavos inteiros, nunca float.
"""

from __future__ import annotations

import csv
import html
import io
import re
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date

from nico.aliases import normalize
from nico.limits import MAX_CENTS, MAX_INSTALLMENTS

MAX_LINES = 2000
_HEADER_SEARCH_ROWS = 30
_MAX_DESCRIPTION = 200

UNKNOWN_FORMAT = "Formato de arquivo não reconhecido: envie a fatura em CSV ou OFX"
BAD_COLUMNS = "O CSV precisa de uma coluna de data, uma de descrição e uma de valor, sem repetir"
NO_LINES = "Nenhum lançamento encontrado no arquivo"
TOO_MANY_LINES = "O arquivo tem lançamentos demais (o limite é 2.000)"


class StatementError(Exception):
    """Arquivo que não dá para ler; a mensagem pode ir para a tela."""


@dataclass(frozen=True)
class StatementLine:
    date: date
    description: str
    amount_cents: int  # sempre positivo
    installment_number: int = 1
    installments: int = 1


@dataclass(frozen=True)
class Statement:
    purchases: list[StatementLine]
    credits: list[StatementLine]  # pagamento, estorno: o sinal contrário ao das compras


@dataclass(frozen=True)
class _Raw:
    line: StatementLine
    negative: bool


def parse_statement(data: bytes) -> Statement:
    text = _decode(data)
    is_ofx = re.search(r"<(?:OFX|STMTTRN)>", text, re.IGNORECASE) is not None
    raws = _read_ofx(text) if is_ofx else _read_csv(text)
    if not raws:
        raise StatementError(NO_LINES)

    negatives = sum(r.negative for r in raws)
    positives = len(raws) - negatives
    # Cada banco escolhe um sinal; o da maioria é o de compra.
    if negatives == positives:
        purchase_is_negative = is_ofx
    else:
        purchase_is_negative = negatives > positives
    return Statement(
        purchases=[r.line for r in raws if r.negative == purchase_is_negative],
        credits=[r.line for r in raws if r.negative != purchase_is_negative],
    )


def _decode(data: bytes) -> str:
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            text = data.decode(encoding)
        except UnicodeDecodeError:
            continue
        if "\x00" in text:
            break
        return text
    raise StatementError(UNKNOWN_FORMAT)


# --- CSV ---

_COLUMNS = {
    "date": {"data", "date", "data da compra", "data de compra"},
    "description": {"descricao", "title", "estabelecimento", "lancamento", "historico"},
    "amount": {"valor", "amount", "valor (r$)", "valor (em r$)"},
    "installment": {"parcela", "parcelas"},
}
_REQUIRED = ("date", "description", "amount")


def _rows(text: str, delimiter: str) -> Iterator[tuple[int, list[str]]]:
    """(número da linha onde o registro começa, células), sem os registros vazios."""
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter)
    start = 1
    for row in reader:
        if any(cell.strip() for cell in row):
            yield start, row
        start = reader.line_num + 1


def _find_header(text: str) -> tuple[str, int, int, dict[str, int]]:
    """(separador, linha do cabeçalho, número de colunas, posição de cada coluna)."""
    almost = False
    for delimiter in (",", ";", "\t"):
        try:
            for seen, (number, row) in enumerate(_rows(text, delimiter)):
                if seen >= _HEADER_SEARCH_ROWS:
                    break
                found: dict[str, list[int]] = {}
                for index, cell in enumerate(row):
                    name = _header_name(cell)
                    for column, names in _COLUMNS.items():
                        if name in names:
                            found.setdefault(column, []).append(index)
                present = [c for c in _REQUIRED if c in found]
                if len(present) == len(_REQUIRED) and all(len(found[c]) == 1 for c in present):
                    positions = {c: at[0] for c, at in found.items()}
                    return delimiter, number, len(row), positions
                if len(present) >= 2:
                    almost = True
        except csv.Error:
            continue
    raise StatementError(BAD_COLUMNS if almost else UNKNOWN_FORMAT)


def _header_name(cell: str) -> str:
    # `normalize` tira a pontuação das pontas, o que comeria o ")" de "valor (r$)".
    name = normalize(cell)
    return f"{name})" if name.count("(") > name.count(")") else name


def _read_csv(text: str) -> list[_Raw]:
    delimiter, header, width, columns = _find_header(text)
    raws: list[_Raw] = []
    count = 0
    try:
        for number, row in _rows(text, delimiter):
            if number <= header:
                continue
            count += 1
            if count > MAX_LINES:
                raise StatementError(TOO_MANY_LINES)
            # "12,50" sem aspas num CSV de vírgulas viraria 12: melhor recusar.
            if any(extra.strip() for extra in row[width:]):
                raise StatementError(f"Colunas a mais na linha {number} do arquivo")

            def cell(column: str, row: list[str] = row) -> str:
                index = columns.get(column)
                return row[index] if index is not None and index < len(row) else ""

            raw = _raw_line(
                cell("date"),
                cell("description"),
                cell("amount"),
                cell("installment"),
                number,
            )
            if raw is not None:
                raws.append(raw)
    except csv.Error:
        raise StatementError(UNKNOWN_FORMAT) from None
    return raws


# --- OFX (SGML ou XML, sem biblioteca de XML) ---

_TRANSACTION_RE = re.compile(r"<STMTTRN>", re.IGNORECASE)
_TRANSACTION_END_RE = re.compile(r"</STMTTRN>|</BANKTRANLIST>", re.IGNORECASE)
_FIELD_RES = {
    tag: re.compile(rf"<{tag}>([^<\r\n]*)", re.IGNORECASE)
    for tag in ("DTPOSTED", "TRNAMT", "MEMO", "NAME")
}


def _field(block: str, tag: str) -> str:
    match = _FIELD_RES[tag].search(block)
    if match is None:
        return ""
    try:
        return html.unescape(match[1]).replace("\x00", "").strip()
    except ValueError:  # entidade numérica gigante
        return ""


def _read_ofx(text: str) -> list[_Raw]:
    starts = [match.span() for match in _TRANSACTION_RE.finditer(text)]
    if len(starts) > MAX_LINES:
        raise StatementError(TOO_MANY_LINES)
    raws: list[_Raw] = []
    for position, (start, content) in enumerate(starts):
        limit = starts[position + 1][0] if position + 1 < len(starts) else len(text)
        end = _TRANSACTION_END_RE.search(text, content, limit)
        block = text[content : end.start() if end else limit]
        try:
            raw = _raw_line(
                _field(block, "DTPOSTED"),
                _field(block, "MEMO") or _field(block, "NAME"),
                _field(block, "TRNAMT"),
                "",
                0,
            )
        except StatementError as error:
            number = text.count("\n", 0, start) + 1
            message = str(error).replace("linha 0", f"linha {number}")
            raise StatementError(message) from None
        if raw is not None:
            raws.append(raw)
    return raws


# --- campos ---


def _raw_line(
    date_text: str,
    description: str,
    amount_text: str,
    installment_text: str,
    number: int,
) -> _Raw | None:
    """Uma linha do arquivo; `None` quando o valor é zero."""
    day = _parse_date(date_text)
    if day is None:
        raise StatementError(f"Data ilegível na linha {number} do arquivo")
    amount = _parse_amount(amount_text)
    if amount is None:
        raise StatementError(f"Valor ilegível na linha {number} do arquivo")
    cents, negative = amount
    if cents == 0:
        return None
    description, installment_number, installments = _split_installment(
        description, installment_text
    )
    line = StatementLine(day, description, cents, installment_number, installments)
    return _Raw(line, negative)


_ISO_DATE_RE = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})")
_BR_DATE_RE = re.compile(r"([0-9]{1,2})/([0-9]{1,2})/([0-9]{4}|[0-9]{2})")
_OFX_DATE_RE = re.compile(
    r"([0-9]{4})([0-9]{2})([0-9]{2})(?:[0-9]{6}(?:\.[0-9]+)?)?(?:\[[^\]]*\])?"
)


def _parse_date(text: str) -> date | None:
    text = text.strip()
    if match := _ISO_DATE_RE.fullmatch(text) or _OFX_DATE_RE.fullmatch(text):
        year, month, day = (int(g) for g in match.groups())
    elif match := _BR_DATE_RE.fullmatch(text):
        day, month, year = (int(g) for g in match.groups())
        if len(match[3]) == 2:
            year += 2000
    else:
        return None
    if not 2000 <= year <= 2100:  # o mesmo intervalo das rotas de fatura
        return None
    try:
        return date(year, month, day)
    except ValueError:
        return None


_AMOUNT_RE = re.compile(r"([+-]?)(?:R\$)?([+-]?)([0-9.,]+)", re.IGNORECASE)
_BR_AMOUNT_RE = re.compile(r"([0-9]{1,3}(?:\.[0-9]{3})+|[0-9]+),([0-9]{1,2})")
_DOT_AMOUNT_RE = re.compile(r"([0-9]+)(?:\.([0-9]{1,2}))?")


def _parse_amount(text: str) -> tuple[int, bool] | None:
    """(centavos, é negativo). "1.234" sem centavos pode ser mil ou um: recusado."""
    compact = "".join(text.split())
    if len(compact) > 30:
        return None
    match = _AMOUNT_RE.fullmatch(compact)
    if match is None or (match[1] and match[2]):
        return None
    number = match[3]
    parts = _BR_AMOUNT_RE.fullmatch(number) or _DOT_AMOUNT_RE.fullmatch(number)
    if parts is None:
        return None
    cents = int(parts[1].replace(".", "")) * 100 + int((parts[2] or "").ljust(2, "0"))
    if cents > MAX_CENTS:
        return None
    return cents, "-" in (match[1], match[2])


_SUFFIX_RE = re.compile(
    r"""
    (?: \( \ ? | (?<![^\s\-–]) )
    (?: parcela \ ? ([0-9]{1,2}) \ ? (?:/|de) \ ? ([0-9]{1,2})
      | ([0-9]{1,2}) \ ? / \ ? ([0-9]{1,2}) )
    (?: \ ? \) )? $
    """,
    re.IGNORECASE | re.VERBOSE,
)
_COLUMN_RE = re.compile(
    r"\(? ?(?:parcela ?)?([0-9]{1,2}) ?(?:/|de) ?([0-9]{1,2}) ?\)?", re.IGNORECASE
)
_SUFFIX_WINDOW = 30


def _valid(number: str, total: str) -> tuple[int, int] | None:
    n, of = int(number), int(total)
    return (n, of) if 1 <= n <= of and 2 <= of <= MAX_INSTALLMENTS else None


def _split_installment(description: str, column: str) -> tuple[str, int, int]:
    """(descrição sem a parcela, número, total); 1 e 1 se não é parcelada."""
    description = " ".join(description.split())
    installment = None
    if match := _COLUMN_RE.fullmatch(" ".join(column.split())):
        installment = _valid(match[1], match[2])

    # Só o fim do texto é olhado, para a expressão nunca varrer um campo enorme.
    cut = max(len(description) - _SUFFIX_WINDOW, 0)
    if match := _SUFFIX_RE.search(description, cut):
        suffix = _valid(match[1] or match[3], match[2] or match[4])
        if suffix and installment in (None, suffix):
            installment = suffix
            description = description[: match.start()].rstrip(" -–") or description

    number, total = installment or (1, 1)
    return description[:_MAX_DESCRIPTION].rstrip() or "Sem descrição", number, total
