"""Confere o cálculo de fatura contra a fatura do banco (decisão 014, issue #279).

Uso: `python -m nico.invoice_check <pasta>`, com um `<cartão>-<AAAA-MM>.json` por fatura.
Os arquivos têm dados reais (decisão 005): a saída só mostra o nome da fatura, a diferença
em centavos e a causa provável, nunca descrição nem valor de linha, nem em erro de arquivo.

Cada arquivo (AAAA-MM é o mês do vencimento; valores em centavos inteiros):

    {"closing_date": "2026-10-10", "due_date": "2026-10-17", "total_cents": 9999,
     "lines": [{"date": "2026-09-20", "description": "...", "amount_cents": 9999,
                "installment": "1/3"}]}

`date` é a data da compra (nas parcelas, a da compra original) e `installment` só existe
em compra parcelada. Não inclua pagamento da fatura anterior nem saldo anterior.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, StrictInt, ValidationError

from nico import billing

_FILE_RE = re.compile(r"^(?P<card>.+)-(?P<year>\d{4})-(?P<month>0[1-9]|1[0-2])\.json$")
_INSTALLMENT_RE = re.compile(r"^\s*(\d{1,2})\s*/\s*(\d{1,2})\s*$")
_INSTALLMENT_IN_TEXT_RE = re.compile(r"(parc(ela)?\.?\s*)?\b\d{1,2}\s*(/|de)\s*\d{1,2}\b")
_CHARGE_RE = re.compile(r"\b(iof|anuidade|juros|multa|encargos?)\b")

CLOSING_DAY = "compra no dia do fechamento"
CENT = "centavo da parcela"
CHARGE = "encargo que o Nico não modela"
CREDIT = "estorno ou crédito que o Nico não modela"
OTHER_INVOICE = "linha em fatura diferente da calculada"
CLOSING_DATE = "data de fechamento impressa diferente da calculada pelo dia do cartão"
MISSING = "parcela que o Nico calcula e não está na fatura"
AMOUNTS = "parcelas da mesma compra com valores que não fecham"
PRINTED = "total impresso não é a soma das linhas (linha faltando ou encargo sem linha)"
UNKNOWN = "não identificada"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Line(_Strict):
    date: date
    description: str
    amount_cents: StrictInt
    installment: str | None = None


class _File(_Strict):
    closing_date: date
    due_date: date
    total_cents: StrictInt = Field(ge=0)
    lines: list[_Line]


class InvalidFile(Exception):
    """Mensagem sempre segura: sem conteúdo do arquivo."""


@dataclass(frozen=True)
class _Statement:
    card: str
    competence: tuple[int, int]
    data: _File

    @property
    def name(self) -> str:
        return f"{self.card}-{self.competence[0]:04d}-{self.competence[1]:02d}"


@dataclass(frozen=True)
class _Seen:
    competence: tuple[int, int]
    amount: int


def _plain(text: str) -> str:
    decomposed = unicodedata.normalize("NFKD", text.casefold())
    return "".join(ch for ch in decomposed if not unicodedata.combining(ch))


def _parse_installment(text: str | None) -> tuple[int, int]:
    if text is None:
        return 1, 1
    match = _INSTALLMENT_RE.match(text)
    if match is None:
        raise ValueError
    number, count = int(match[1]), int(match[2])
    if not 1 <= number <= count:
        raise ValueError
    return number, count


def _safe_location(loc: tuple) -> str:
    """Só nomes de campo conhecidos e posições: uma chave estranha pode ser um dado real."""
    known = set(_File.model_fields) | set(_Line.model_fields)
    parts = []
    for part in loc:
        if isinstance(part, int):
            parts.append(f"item {part + 1}")
        else:
            parts.append(part if part in known else "campo desconhecido")
    return ", ".join(parts) or "arquivo"


def _load(path: Path) -> _Statement:
    name = _FILE_RE.match(path.name)
    if name is None:
        raise InvalidFile("nome fora do padrão <cartão>-AAAA-MM.json")
    # `from None` em tudo: o erro original carrega trechos do arquivo.
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, RecursionError):
        raise InvalidFile("não foi possível ler como JSON em UTF-8") from None
    try:
        data = _File.model_validate(raw)
    except ValidationError as error:
        where = "; ".join(sorted({_safe_location(e["loc"]) for e in error.errors()}))
        raise InvalidFile(f"campo ausente ou inválido em: {where}") from None
    for position, line in enumerate(data.lines, start=1):
        try:
            _parse_installment(line.installment)
        except ValueError:
            raise InvalidFile(f'installment fora do formato "n/N" no item {position}') from None
    competence = (int(name["year"]), int(name["month"]))
    if (data.due_date.year, data.due_date.month) != competence:
        raise InvalidFile("o AAAA-MM do nome tem que ser o mês do vencimento (due_date)")
    return _Statement(name["card"], competence, data)


def _usual_day(days: list[int]) -> int:
    """Dia mais comum entre as faturas; no empate, o maior (mês curto puxa o dia para baixo)."""
    counts = Counter(days)
    return max(counts, key=lambda day: (counts[day], day))


def _is_closing_date(card: billing.Card, day: date) -> bool:
    return billing.invoice_for(card, day - timedelta(days=1)).closing_date == day


def _check_card(statements: list[_Statement]) -> list[tuple[str, int, list[str]]]:
    """(nome da fatura, calculado - impresso, causas prováveis) por fatura de um cartão."""
    card = billing.Card(
        _usual_day([s.data.closing_date.day for s in statements]),
        _usual_day([s.data.due_date.day for s in statements]),
    )
    by_competence = {s.competence: s for s in statements}
    calculated: dict[tuple[int, int], int] = defaultdict(int)
    causes: dict[tuple[int, int], set[str]] = defaultdict(set)

    # A mesma compra aparece em várias faturas: junta as linhas "n/N" numa compra só.
    purchases: dict[tuple, dict[int, _Seen]] = defaultdict(dict)
    for statement in statements:
        repeated: Counter = Counter()
        for line in sorted(statement.data.lines, key=lambda line: line.amount_cents):
            description = _plain(line.description)
            charge = _CHARGE_RE.search(description)
            if charge:
                causes[statement.competence].add(f"{CHARGE} ({charge[1].upper()})")
                continue
            if line.amount_cents < 0:
                causes[statement.competence].add(CREDIT)
                continue
            number, count = _parse_installment(line.installment)
            if line.installment is not None:
                description = _INSTALLMENT_IN_TEXT_RE.sub(" ", description)
            key = (line.date, count, " ".join(description.split()), number)
            repeated[key] += 1
            purchases[(*key[:3], repeated[key])][number] = _Seen(
                statement.competence, line.amount_cents
            )

    for (day, count, _, _), seen in purchases.items():
        # Parcelas não vistas valem a menor das seguintes (a 1ª leva a sobra do centavo).
        later = [s.amount for number, s in seen.items() if number > 1]
        base = min(later) if later else seen[1].amount
        total = sum(s.amount for s in seen.values()) + base * (count - len(seen))
        schedule = billing.installment_schedule(card, day, total, count)
        for number, (invoice, amount) in enumerate(schedule, start=1):
            expected = (invoice.year, invoice.month)
            calculated[expected] += amount
            line = seen.get(number)
            if line is None:
                causes[expected].add(MISSING)
                continue
            if line.competence != expected:
                cause = CLOSING_DAY if _is_closing_date(card, day) else OTHER_INVOICE
                causes[expected].add(cause)
                causes[line.competence].add(cause)
            if line.amount != amount:
                cause = CENT if abs(line.amount - amount) < count else AMOUNTS
                causes[expected].add(cause)
                causes[line.competence].add(cause)

    results = []
    for competence, statement in sorted(by_competence.items()):
        difference = calculated[competence] - statement.data.total_cents
        found = causes[competence]
        if statement.data.total_cents != sum(line.amount_cents for line in statement.data.lines):
            found.add(PRINTED)
        closing = statement.data.closing_date
        if not _is_closing_date(card, closing):
            found.add(CLOSING_DATE)
        results.append((statement.name, difference, sorted(found) or [UNKNOWN]))
    return results


def check_folder(folder: Path) -> tuple[list[str], bool]:
    """Linhas do relatório e se tudo bateu."""
    lines: list[str] = []
    cards: dict[str, list[_Statement]] = defaultdict(list)
    ok = True
    for path in sorted(folder.glob("*.json")):
        try:
            statement = _load(path)
        except InvalidFile as error:
            lines.append(f"{path.name}: arquivo inválido: {error}")
            ok = False
            continue
        cards[statement.card].append(statement)
    for card in sorted(cards):
        for name, difference, causes in _check_card(cards[card]):
            if difference == 0:
                lines.append(f"{name}: ok")
                continue
            ok = False
            side = "a mais" if difference > 0 else "a menos"
            unit = "centavo" if abs(difference) == 1 else "centavos"
            lines.append(
                f"{name}: diferença de {abs(difference)} {unit} (Nico {side});"
                f" causa provável: {', '.join(causes)}"
            )
    if not lines:
        return ["nenhuma fatura .json na pasta"], False
    return lines, ok


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m nico.invoice_check",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("folder", type=Path, help="pasta com <cartão>-AAAA-MM.json")
    args = parser.parse_args(argv)
    if not args.folder.is_dir():
        print("pasta não encontrada", file=sys.stderr)
        return 2
    lines, ok = check_folder(args.folder)
    print("\n".join(lines))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
