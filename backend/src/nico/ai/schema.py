"""O que a IA devolve e a conferência no código (decisão 002).

Sem rede, sem banco, sem provedor: só recebe uma `Extraction` já pronta. A IA só
extrai trechos; valor, data, meio e pessoa saem daqui, de listas fechadas.

O `Draft` de `rules.py` não serve: exige valor e data e não guarda origem por campo
nem pessoa. Por isso `AiDraft` é próprio e deixa o valor ausente quando não valida.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from typing import Literal

from pydantic import BaseModel, Field

from nico.aliases import match_card, normalize
from nico.dates import parse_date_pt
from nico.money import parse_brl
from nico.per_parcel import find_per_parcel
from nico.spelled import find_spelled, find_spelled_times, hide_digits_joined_to_words
from nico.thousands import expand_thousands

MethodType = Literal["credito", "debito", "pix", "dinheiro"]
Source = Literal["frase", "padrao", "ia"]


class ExtractedItem(BaseModel):
    """Um gasto como a IA leu na frase. Qualquer campo pode vir vazio."""

    description: str | None = Field(None, description="O que foi comprado, em poucas palavras")
    amount_text: str | None = Field(
        None, description="Trecho literal da frase com o valor, exatamente como escrito"
    )
    method: str | None = Field(
        None, description="Meio de pagamento como a frase diz; vazio se a frase não diz"
    )
    installments: int | None = Field(None, description="Número de parcelas, se a frase diz")
    date_text: str | None = Field(
        None, description="Trecho literal da frase com a data (hoje, ontem, dia 10, 10/11)"
    )
    person: str | None = Field(None, description="De quem é o gasto, se a frase diz")
    category: str | None = Field(
        None, description="Categoria do gasto, um nome da lista; vazio se nenhuma serve"
    )


class Extraction(BaseModel):
    """Resposta da IA: sempre uma lista, mesmo com um gasto só."""

    items: list[ExtractedItem] = Field(default_factory=list)


@dataclass(frozen=True)
class Method:
    """Meio de pagamento da casa (lista fechada)."""

    id: str
    aliases: list[str]
    type: MethodType


@dataclass(frozen=True)
class Person:
    """Pessoa da casa (lista fechada)."""

    id: str
    names: list[str]


@dataclass(frozen=True)
class Category:
    """Categoria que a pessoa enxerga (lista fechada, decisão 013)."""

    id: str
    name: str


@dataclass
class AiDraft:
    description: str | None
    amount_cents: int | None
    method_id: str | None
    method_type: MethodType | None
    purchase_date: date | None
    installments: int
    person_id: str | None
    category_id: str | None = None
    sources: dict[str, Source] = field(default_factory=dict)
    missing: list[str] = field(default_factory=list)


# Modelo pequeno às vezes escreve null como texto ("null"): conta como vazio.
NULL_WORDS = {"", "null", "none"}


def _blank(text: str | None) -> bool:
    return text is None or text.strip().lower() in NULL_WORDS


def _digit_amounts(text: str) -> list[int]:
    """Valores em algarismos, pedaço a pedaço. Extenso não entra: um pedaço solto
    ("vinte" de "cento e vinte") nunca vale."""
    found = []
    for piece in hide_digits_joined_to_words(text).split():
        if not any(c.isdigit() for c in piece):
            continue
        try:
            found.append(parse_brl(piece.strip(".,;:!?")))
        except ValueError:
            continue
    return found


def _in_digits(text: str) -> str:
    """ "50 mil" em algarismos. Em dúvida ("50 milhões"), fica sem valor nenhum."""
    try:
        return expand_thousands(text, one_value=True)
    except ValueError:
        return ""


def _first_amount(text: str) -> int | None:
    """O valor dentro do trecho: o modelo às vezes copia "15 de sorvete". Algarismo e
    extenso juntos, ou dois por extenso, ficam sem valor."""
    text = _in_digits(text)
    digits = [cents for cents in _digit_amounts(text) if cents]
    spelled = [amount.cents for amount in find_spelled(text)]
    if not spelled:
        return digits[0] if digits else None
    return spelled[0] if len(spelled) == 1 and not digits else None


def _amounts_in(sentence: str) -> set[int]:
    """Todos os valores que a frase diz, em algarismos ou por extenso."""
    sentence = _in_digits(sentence)
    return {*_digit_amounts(sentence), *(amount.cents for amount in find_spelled(sentence))}


def _total_from_parcel(cents: int, asked: int | None, sentence: str) -> int | None:
    """O modelo copia o "40" de "3x de 40", que é a parcela: o total é o código que acha.
    `None` se a frase deixar dúvida."""
    try:
        parcel = find_per_parcel(sentence)
    except ValueError:
        return cents if (asked or 1) == 1 else None
    if parcel is None or asked != parcel.count or parcel.matches(cents):
        return cents
    return parcel.total_cents if cents == parcel.cents else None


def _safe_date(text: str, today: date) -> date | None:
    try:
        return parse_date_pt(text, today)
    except ValueError:
        return None


def _date_from_sentence(
    date_text: str, sentence: str, today: date, item_count: int
) -> tuple[date | None, Source | None]:
    """Data quando o `date_text` do modelo não lê, decidida pela frase (decisão 002).

    "10" com "dia 10" na frase vale dia 10; frase sem data nenhuma fica hoje (padrão);
    frase com data e um item só usa a data da frase; senão, fica para conferir.
    """
    number = date_text.strip()
    if number.isdigit() and re.search(rf"\bdia\s+{int(number)}\b", sentence.lower()):
        return _safe_date(f"dia {int(number)}", today), "frase"
    in_sentence = _safe_date(sentence, today)
    if in_sentence is None:
        return today, "padrao"
    if item_count == 1:
        return in_sentence, "frase"
    return None, None


_INSTALLMENTS_RE = re.compile(r"\b(\d{1,2})\s*x\b", re.IGNORECASE)


def _installments_from_sentence(
    date_text: str | None, sentence: str, item_count: int
) -> int | None:
    """Parcelas que o modelo pôs no lugar errado ("10x" em `date_text`) ou deixou de fora.

    `date_text` só com "Nx" vale para o próprio item; senão, com um item só, vale o
    único "Nx" ou "em três vezes" da frase. Mais de um ou mais de um item: não adivinha.
    """
    if date_text is not None:
        own = re.fullmatch(r"\s*(\d{1,2})\s*x\s*", date_text, re.IGNORECASE)
        if own:
            return int(own.group(1))
    found = [int(n) for n in _INSTALLMENTS_RE.findall(sentence)]
    found += [times.count for times in find_spelled_times(sentence)]
    if item_count == 1 and not found:
        try:
            parcel = find_per_parcel(sentence)  # "3 vezes de 40", sem "em" ou em algarismo
        except ValueError:
            return None
        return parcel.count if parcel else None
    if item_count == 1 and len(found) == 1:
        return found[0]
    return None


def _closed_id(
    text: str | None, aliases: dict[str, str], sentence: str | None = None
) -> str | None:
    if _blank(text):
        return None
    found = match_card(text, aliases)
    if found is None or sentence is None:
        return found
    # O modelo pode escolher um nome da lista que a frase não cita: só vale se algum
    # apelido desse mesmo id aparece na frase (decisão 002, o código decide).
    own = {alias: id_ for alias, id_ in aliases.items() if id_ == found}
    return found if match_card(sentence, own) == found else None


def validate(
    extraction: Extraction,
    methods: list[Method],
    people: list[Person],
    today: date,
    text: str | None = None,
    categories: list[Category] | None = None,
) -> list[AiDraft]:
    """Confere cada item no código. O que não validar fica vazio e vai em `missing`.

    Com `text` (a frase), meio e pessoa só valem se a frase cita um apelido deles.
    Categoria vale se o nome está na lista `categories` (sem exigir a frase: ela é
    inferida, "posto" vira Combustível); fora da lista fica vazia, a IA não cria categoria.
    """
    method_aliases = {a: m.id for m in methods for a in m.aliases if normalize(a)}
    method_types = {m.id: m.type for m in methods}
    person_aliases = {n: p.id for p in people for n in p.names if normalize(n)}
    category_names: dict[str, str] = {}
    for c in categories or []:
        category_names.setdefault(normalize(c.name), c.id)
    return [
        _validate_item(
            item,
            method_aliases,
            method_types,
            person_aliases,
            today,
            text,
            len(extraction.items),
            category_names,
        )
        for item in extraction.items
    ]


def _validate_item(
    item: ExtractedItem,
    method_aliases: dict[str, str],
    method_types: dict[str, MethodType],
    person_aliases: dict[str, str],
    today: date,
    text: str | None = None,
    item_count: int = 1,
    category_names: dict[str, str] | None = None,
) -> AiDraft:
    missing: list[str] = []
    sources: dict[str, Source] = {}

    description = None if _blank(item.description) else item.description.strip()
    if description is None:
        missing.append("description")

    amount_cents = None
    if not _blank(item.amount_text):
        try:
            amount_cents = parse_brl(item.amount_text) or None
        except ValueError:
            amount_cents = _first_amount(item.amount_text) if text is not None else None
    if amount_cents is not None and text is not None and amount_cents not in _amounts_in(text):
        amount_cents = None  # valor que a frase não diz: o modelo inventou ou converteu
    if amount_cents is None:
        missing.append("amount")

    method_id = _closed_id(item.method, method_aliases, text)
    method_type = method_types.get(method_id) if method_id is not None else None
    if method_id is None:
        missing.append("method_id")

    purchase_date: date | None
    if _blank(item.date_text):
        purchase_date = today
        sources["purchase_date"] = "padrao"
    else:
        try:
            purchase_date = parse_date_pt(item.date_text, today)
        except ValueError:
            purchase_date = None
        if purchase_date is None and text is not None:
            purchase_date, fallback_source = _date_from_sentence(
                item.date_text, text, today, item_count
            )
            if fallback_source is not None:
                sources["purchase_date"] = fallback_source
        if purchase_date is None:
            missing.append("purchase_date")

    installments = 1
    asked = item.installments
    if asked is None and text is not None:
        asked = _installments_from_sentence(item.date_text, text, item_count)
        if asked is not None:
            sources["installments"] = "frase"
    if amount_cents is not None and text is not None:
        amount_cents = _total_from_parcel(amount_cents, asked, text)
        if amount_cents is None:
            missing.append("amount")
    if asked is not None:
        if asked < 1:
            missing.append("installments")
        elif asked > 1 and method_type in ("debito", "pix", "dinheiro"):
            missing.append("installments")  # decisão 010: "Nx" à vista não vira parcelas
        else:
            installments = asked
    else:
        sources["installments"] = "padrao"

    person_id = _closed_id(item.person, person_aliases, text)
    if person_id is None:
        missing.append("person_id")

    category_id = None
    if not _blank(item.category):
        category_id = (category_names or {}).get(normalize(item.category))

    for name in (
        "description",
        "amount",
        "method_id",
        "method_type",
        "purchase_date",
        "installments",
        "person_id",
    ):
        sources.setdefault(name, "ia")
    return AiDraft(
        description=description,
        amount_cents=amount_cents,
        method_id=method_id,
        method_type=method_type,
        purchase_date=purchase_date,
        installments=installments,
        person_id=person_id,
        category_id=category_id,
        sources=sources,
        missing=missing,
    )
