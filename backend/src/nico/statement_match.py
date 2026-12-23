"""Casa as linhas do arquivo do banco com as parcelas da fatura do Nico (decisão 017).

Lógica pura, só stdlib (mais os módulos puros do Nico).
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import astuple, dataclass
from datetime import date
from difflib import SequenceMatcher
from uuid import UUID

from nico.aliases import normalize
from nico.statement import StatementLine

MAX_DAYS_APART = 3
# A descrição só desempata. Com candidatos demais (centenas de compras idênticas), compará-las
# todas levaria minutos; aí o desempate fica pela ordem das linhas.
_MAX_COMPARED = 20_000


@dataclass(frozen=True)
class InvoiceEntry:
    """Uma parcela da fatura do Nico."""

    purchase_id: UUID
    description: str
    purchase_date: date
    amount_cents: int
    installment_number: int = 1
    installments: int = 1


@dataclass(frozen=True)
class Match:
    line: StatementLine
    entry: InvoiceEntry
    exact: bool  # False: parcela com poucos centavos de diferença


@dataclass(frozen=True)
class MatchResult:
    matched: list[Match]
    missing: list[StatementLine]  # só no banco
    extra: list[InvoiceEntry]  # só no Nico


# (índice da linha, índice da parcela, diferença em centavos, dias de distância)
_Candidate = tuple[int, int, int, int]


def launch_date(line: StatementLine, window: tuple[date, date]) -> date:
    """Data para lançar a linha de modo que ela caia na fatura (`window`: primeiro e último dia).

    A parcelada vai para o último dia, porque o banco mostra a data original. A à vista fica na
    própria data ou, se o banco a pôs nesta fatura mesmo assim, no dia mais perto.
    """
    first, last = window
    return last if line.installments > 1 else min(max(line.date, first), last)


def match_lines(
    lines: Iterable[StatementLine],
    entries: Iterable[InvoiceEntry],
    window: tuple[date, date] | None = None,
) -> MatchResult:
    """Cada linha e cada parcela em no máximo um par, seja qual for a ordem de entrada.

    Com `window`, a linha à vista casa também pela data com que foi lançada (`launch_date`).
    """
    lines = sorted(lines, key=_line_order)
    entries = sorted(entries, key=_entry_order)
    candidates = _candidates(lines, entries, window)

    pairs: dict[int, int] = {}  # linha -> parcela
    used: set[int] = set()
    # Primeiro todos os de valor igual; só o que sobrar casa com diferença de centavos.
    for exact in (True, False):
        stage = [
            c for c in candidates if (c[2] == 0) is exact and c[0] not in pairs and c[1] not in used
        ]
        pairs.update(_best_pairs(stage, lines, entries))
        used = set(pairs.values())

    return MatchResult(
        matched=[
            Match(lines[i], entries[j], lines[i].amount_cents == entries[j].amount_cents)
            for i, j in sorted(pairs.items())
        ],
        missing=[line for i, line in enumerate(lines) if i not in pairs],
        extra=[entry for j, entry in enumerate(entries) if j not in used],
    )


def _line_order(line: StatementLine) -> tuple:
    return astuple(line)


def _entry_order(entry: InvoiceEntry) -> tuple:
    return (
        entry.purchase_date,
        entry.description,
        entry.amount_cents,
        entry.installment_number,
        entry.installments,
        str(entry.purchase_id),
    )


def _candidates(
    lines: list[StatementLine], entries: list[InvoiceEntry], window: tuple[date, date] | None
) -> list[_Candidate]:
    """Pares que as regras permitem."""
    single: dict[int, list[int]] = {}  # à vista, por valor
    split: dict[tuple[int, int], list[int]] = {}  # parceladas, por (número, total)
    for j, entry in enumerate(entries):
        if entry.installments == 1:
            single.setdefault(entry.amount_cents, []).append(j)
        else:
            split.setdefault((entry.installment_number, entry.installments), []).append(j)

    found: list[_Candidate] = []
    for i, line in enumerate(lines):
        if line.installments == 1:
            dates = {line.date, launch_date(line, window) if window else line.date}
            for j in single.get(line.amount_cents, ()):
                days = min(abs((d - entries[j].purchase_date).days) for d in dates)
                if days <= MAX_DAYS_APART:
                    found.append((i, j, 0, days))
        else:
            # A data não conta: o banco mostra a da compra original.
            for j in split.get((line.installment_number, line.installments), ()):
                difference = abs(line.amount_cents - entries[j].amount_cents)
                if difference < line.installments:
                    found.append((i, j, difference, 0))
    return found


def _best_pairs(
    candidates: list[_Candidate], lines: list[StatementLine], entries: list[InvoiceEntry]
) -> dict[int, int]:
    """Os melhores pares primeiro; depois rearranja se isso deixar mais linhas casadas.

    Sem o rearranjo, compras iguais em dias seguidos (o pão de todo dia) podiam sobrar uma de
    cada lado, e a pessoa lançaria de novo uma compra que já está no Nico.
    """
    compare = len(candidates) <= _MAX_COMPARED
    similarity: dict[tuple[str, str], float] = {}

    def likeness(i: int, j: int) -> float:
        if not compare:
            return 0.0
        key = (normalize(lines[i].description), normalize(entries[j].description))
        if key not in similarity:
            similarity[key] = SequenceMatcher(None, *key, autojunk=False).ratio()
        return similarity[key]

    ordered = sorted(candidates, key=lambda c: (c[2], c[3], -likeness(c[0], c[1]), c[0], c[1]))
    options: dict[int, list[int]] = {}
    line_of: dict[int, int] = {}  # parcela -> linha
    entry_of: dict[int, int] = {}  # linha -> parcela
    for i, j, _, _ in ordered:
        options.setdefault(i, []).append(j)
        if i not in entry_of and j not in line_of:
            entry_of[i], line_of[j] = j, i

    visited: set[int] = set()
    for start in sorted(options):
        if start not in entry_of and _augment(start, options, entry_of, line_of, visited):
            visited = set()
    return entry_of


def _augment(
    start: int,
    options: dict[int, list[int]],
    entry_of: dict[int, int],
    line_of: dict[int, int],
    visited: set[int],
) -> bool:
    """Caminho aumentante (em largura, sem recursão) a partir de uma linha sem par."""
    reached_by: dict[int, int] = {}  # parcela -> linha que chegou nela
    queue = [start]
    for i in queue:  # a fila cresce durante o laço
        for j in options[i]:
            if j in visited:
                continue
            visited.add(j)
            reached_by[j] = i
            if j in line_of:
                queue.append(line_of[j])
                continue
            while j is not None:  # troca os pares ao longo do caminho
                i = reached_by[j]
                previous = entry_of.get(i)
                entry_of[i], line_of[j] = j, i
                j = previous
            return True
    return False
