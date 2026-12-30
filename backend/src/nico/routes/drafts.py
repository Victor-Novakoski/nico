"""Rascunhos a partir de uma frase: regras primeiro, IA depois (decisões 006 e 007).

Não grava nada. As regras tentam sozinhas; só se não entenderem e a pessoa tiver a IA
ligada a cascata é chamada (nunca para frase que as regras resolvem). Sem IA, ou se
todos os provedores falharem, volta `fallback: "form"` para a tela abrir o formulário.
A IA só extrai trechos: valor, data, parcelas, meio e pessoa saem de `ai.schema.validate`.
"""

import logging
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal

import psycopg
from fastapi import APIRouter, Depends, HTTPException, UploadFile
from pydantic import AfterValidator, BaseModel, StringConstraints

from nico import categories, config, dates, rules, scope
from nico.ai.audio import MAX_AUDIO_BYTES, AudioRejected, check_audio
from nico.ai.base import AllProvidersFailed, ProviderConfigError
from nico.ai.cascade import Cascade, build_cascade
from nico.ai.prompt import ExtractionContext
from nico.ai.registry import provider_registry
from nico.ai.schema import AiDraft, Category, Method, Person, validate
from nico.aliases import normalize
from nico.auth import CurrentUser, current_user
from nico.dates import MONTH_NAME_RE
from nico.db import Conn
from nico.merchants import clean_merchant
from nico.money import parse_brl
from nico.ongoing import blank, find_ongoing
from nico.per_parcel import PerParcel, find_per_parcel
from nico.routes import categories as categories_route
from nico.spelled import (
    find_spelled,
    find_spelled_times,
    fold,
)
from nico.text import check_text
from nico.thousands import expand_thousands

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/drafts")


def get_cascade() -> Cascade | None:
    """Cascata de `AI_PROVIDERS`; `None` se vazia ou mal configurada (cai no formulário)."""
    names = config.optional("AI_PROVIDERS", "")
    if not names.strip():
        return None
    try:
        return build_cascade(names, provider_registry())
    except (ValueError, RuntimeError):
        logger.warning("AI_PROVIDERS inválido ou provedor sem configuração")
        return None


User = Annotated[CurrentUser, Depends(current_user)]
Ai = Annotated[Cascade | None, Depends(get_cascade)]
Text = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=500),
    AfterValidator(check_text),
]
Kind = Literal["credito", "debito", "pix", "dinheiro"]
CASH_KINDS = {"debito", "pix", "dinheiro"}

_MONEY_TOKEN_RE = re.compile(r"(?:r\$\s*)?\d+(?:\.\d+)*(?:,\d+)?", re.IGNORECASE)
# Número que não é valor: data, parcelas ("3x", "em 3 vezes"), hora e porcentagem.
_NOT_VALUE_RE = re.compile(
    r"(?<![\d/])\d{1,2}/\d{1,2}(?:/(?:\d{4}|\d{2}))?(?![\d/])"
    r"|\bdia\s+\d{1,2}\b"
    r"|(?<![\w.,/])\d{1,2}(?:\s*x(?![^\W\d_])|\s+(?:vezes|parcelas)\b)"
    r"|\d{1,2}:\d{2}|\d+(?:[.,]\d+)?\s*%",
    re.IGNORECASE,
)
# Vírgula ou ponto dentro de número não separa trechos.
_PIECE_END_RE = re.compile(r"(?<!\d)[,.]|[,.](?!\d)|[;\n]|\s+e\s+", re.IGNORECASE)
_CURRENCY_AFTER_RE = re.compile(r"\s*(?:reais|real|centavos?)\b", re.IGNORECASE)
# "2kg", "10h": número grudado numa palavra que não é a moeda.
_GLUED_WORD_RE = re.compile(r"(?!(?:reais|real)\b)[^\W\d_]", re.IGNORECASE)


class ParseIn(BaseModel):
    text: Text
    # A tela pinta a frase enquanto a pessoa escreve: cada pausa não pode custar uma ida à IA.
    rules_only: bool = False


class SpanOut(BaseModel):
    """Trecho da frase original que virou um campo: posições em caracteres, `end` exclusivo."""

    field: str
    start: int
    end: int


class DraftOut(BaseModel):
    # "entrada" é dinheiro recebido; método e parcelas ficam neutros (None / 1).
    kind: Literal["gasto", "entrada"] = "gasto"
    description: str
    amount_cents: int
    method_id: str | None
    method_type: Kind | None
    person_id: str
    purchase_date: str
    installments: int
    # Compra em andamento (decisão 016): a parcela atual; nulo é compra nova. Com
    # "first_installment" em `missing`, a frase disse que está em andamento e falta qual é.
    # O valor é o de cada parcela.
    first_installment: int | None = None
    # Sugerida pelo histórico da pessoa e dos grupos dela; sources["category_id"] = "historico".
    category_id: str | None = None
    # Só de entrada: o dia em que se repete todo mês; nulo é uma vez só.
    recurring_day: int | None = None
    missing: list[str]
    # A frase diz que se repete: a tela só avisa, nada é criado.
    looks_recurring: bool = False
    # Campo -> "frase" (veio do texto) ou "padrao" (as regras assumiram o valor).
    # Campo sem valor (descrição vazia, meio não reconhecido, sem principal) não aparece.
    sources: dict[str, str]
    # Onde na frase cada campo apareceu. Campo do padrão ou não achado fica sem trecho.
    spans: list[SpanOut] = []


class ParseOut(BaseModel):
    understood: bool
    drafts: list[DraftOut]
    # "rules" ou o nome do provedor que respondeu; None quando ninguém entendeu.
    origin: str | None = None
    # "form": a tela abre o formulário manual. Campos duvidosos de cada rascunho: `missing`.
    fallback: Literal["form"] | None = None
    # Com `fallback`, o que o formulário deve abrir: a frase fala de dinheiro que entrou.
    fallback_kind: Literal["gasto", "entrada"] = "gasto"
    # "estorno": a tela explica, em vez de abrir o formulário de gasto com a frase.
    fallback_reason: Literal["estorno"] | None = None
    # Trechos da frase com um valor que não está em nenhum rascunho da IA.
    left_out: list[str] = []


class AudioOut(BaseModel):
    # O que foi ouvido, para a pessoa corrigir e mandar a `/parse`; None se ninguém transcreveu.
    transcript: str | None = None


def _load_aliases(
    conn: psycopg.Connection, person_id: str
) -> tuple[dict[str, str], dict[str, str]]:
    """({apelido: id do meio}, {id do meio: tipo}).

    Além dos apelidos cadastrados, o próprio nome de cada meio vale como apelido
    (normalizado). Apelido cadastrado vence nome; nome repetido entre meios fica
    com o primeiro (os apelidos são únicos no banco, os nomes não).
    Só os meios de que a pessoa é dona (decisão 013): compra só entra com meio
    próprio, então apelido de meio alheio nem é reconhecido. Meio arquivado também não.
    """
    kinds: dict[str, str] = {}
    names: dict[str, str] = {}
    for method_id, name, kind in conn.execute(
        "select id::text, name, kind from payment_method"
        " where owner_person_id = %s and archived_at is null order by name, id",
        (person_id,),
    ):
        kinds[method_id] = kind
        names.setdefault(normalize(name), method_id)
    aliases: dict[str, str] = {}
    for alias, method_id in conn.execute(
        "select a.alias, a.payment_method_id::text from payment_method_alias a"
        " join payment_method pm on pm.id = a.payment_method_id"
        " where pm.owner_person_id = %s and pm.archived_at is null",
        (person_id,),
    ):
        aliases[normalize(alias)] = method_id
    for name, method_id in names.items():
        if name:
            aliases.setdefault(name, method_id)
    return aliases, kinds


def _load_category_rules(
    conn: psycopg.Connection, person_id: str
) -> dict[str, tuple[str, datetime]]:
    """{palavra: (id da categoria, updated_at)} das regras da pessoa e dos grupos dela.

    Só esses escopos (decisão 013). Na mesma palavra, vale a regra mais recente.
    """
    rules_by_word: dict[str, tuple[str, datetime]] = {}
    for word, category_id, updated_at in conn.execute(
        "select word, category_id::text, updated_at from category_rule"
        " where person_id = %(me)s or group_id in"
        " (select group_id from group_member where person_id = %(me)s)"
        " order by updated_at, category_id",
        {"me": person_id},
    ):
        rules_by_word[word] = (category_id, updated_at)
    return rules_by_word


def _suggest_categories(drafts: list[DraftOut], conn: psycopg.Connection, person_id: str) -> None:
    rule_map = _load_category_rules(conn, person_id)
    if not rule_map:
        return
    for draft in drafts:
        if draft.kind != "gasto" or draft.category_id is not None:
            continue
        suggested = categories.suggest(draft.description, rule_map)
        if suggested is not None:
            draft.category_id = suggested
            draft.sources["category_id"] = "historico"


def _fold(text: str) -> str:
    """Minúsculas e sem acento, mantendo o tamanho (posições valem no texto original)."""
    out = []
    for char in text:
        base = unicodedata.normalize("NFD", char)[0].lower()
        out.append(base if len(base) == 1 else char)
    return "".join(out)


def _find_alias(segment: str, aliases: dict[str, str], method_id: str) -> tuple[int, int] | None:
    folded = _fold(segment)
    candidates = sorted((a for a, m in aliases.items() if m == method_id and a), key=len)
    for alias in reversed(candidates):  # o mais longo primeiro
        words = r"\s+".join(re.escape(w) for w in _fold(alias).split())
        found = re.search(rf"(?<!\w){words}(?!\w)", folded)
        if found:
            return found.span()
    return None


def _find_amount(segment: str, amount_cents: int) -> tuple[int, int] | None:
    try:
        segment = expand_thousands(segment, one_value=True)  # as posições não mudam
    except ValueError:
        pass
    for found in _MONEY_TOKEN_RE.finditer(segment):
        try:
            if parse_brl(found.group()) == amount_cents:
                return found.span()
        except ValueError:
            continue
    for spelled in find_spelled(segment):
        if spelled.cents == amount_cents:
            return spelled.start, spelled.end
    parcel = _per_parcel(segment)  # "3x de 40": o total não está escrito, só a parcela
    if parcel and parcel.total_cents == amount_cents:
        return parcel.value
    return None


def _per_parcel(segment: str) -> PerParcel | None:
    try:
        return find_per_parcel(segment)
    except ValueError:
        return None


def _find_times(segment: str) -> tuple[int, int] | None:
    """Onde a frase diz as parcelas: "3x" ou "três vezes" (depois de "em")."""
    match = rules.INSTALLMENT_RE.search(segment)
    if match:
        return match.span()
    for spelled in find_spelled_times(segment):
        return spelled.start, spelled.end
    parcel = _per_parcel(segment)
    return parcel.times if parcel else None


def _find_spans(
    segment: str,
    offset: int,
    draft: DraftOut,
    aliases: dict[str, str],
) -> list[SpanOut]:
    """Procura no segmento (que começa em `offset` da frase) o texto de cada campo.

    Só campos que vieram da frase; o que não for achado fica sem trecho.
    """
    found: dict[str, tuple[int, int] | None] = {}
    sources = draft.sources
    if sources.get("amount_cents") not in (None, "padrao"):
        found["amount_cents"] = _find_amount(segment, draft.amount_cents)
    if sources.get("description") not in (None, "padrao") and draft.description:
        start = _fold(segment).find(_fold(draft.description))
        found["description"] = (start, start + len(draft.description)) if start >= 0 else None
    if sources.get("method_id") not in (None, "padrao") and draft.method_id:
        found["method_id"] = _find_alias(segment, aliases, draft.method_id)
    if sources.get("installments") not in (None, "padrao") and draft.installments > 1:
        found["installments"] = _find_times(segment)
    return [
        SpanOut(field=f, start=offset + a, end=offset + b)
        for f, p in found.items()
        if p
        for a, b in [p]
    ]


@dataclass
class _Value:
    """Um valor escrito na frase. `weak`: número pequeno sem moeda, pode ser quantidade."""

    cents: set[int]
    start: int
    end: int
    weak: bool
    used: bool = False


def _value(cents: int, start: int, end: int, currency: bool) -> _Value:
    return _Value({cents}, start, end, weak=cents < 1000 and not currency)


def _said_values(text: str) -> list[_Value]:
    """Os valores da frase, sem datas nem parcelas. As posições valem no texto original."""
    said = rules.keep_last_said(text) or text
    try:
        said = expand_thousands(said)
    except ValueError:
        pass
    said = blank(said, find_ongoing(said))
    for pattern in (MONTH_NAME_RE, _NOT_VALUE_RE):
        said = pattern.sub(lambda m: " " * len(m.group()), said)
    values = []
    for found in _MONEY_TOKEN_RE.finditer(said):
        start, end = found.span()
        if said[:start][-1:].isalnum() or _GLUED_WORD_RE.match(said, end):
            continue
        try:
            cents = parse_brl(found.group())
        except ValueError:
            continue
        token = found.group().lower()
        currency = "r$" in token or "," in token or _CURRENCY_AFTER_RE.match(said, end)
        if cents:
            values.append(_value(cents, start, end, bool(currency)))
    for spelled in find_spelled(said):
        words = fold(said[spelled.start : spelled.end]).split()
        currency = any(w in ("real", "reais", "centavo", "centavos") for w in words)
        values.append(_value(spelled.cents, spelled.start, spelled.end, currency))
    for times in find_spelled_times(said, need_em=False):
        values = [v for v in values if v.end <= times.start or v.start >= times.end]
    return sorted(values, key=lambda v: v.start)


def _pieces(text: str) -> list[tuple[int, int]]:
    """Trechos da frase entre vírgulas, pontos, ";", quebras de linha e " e "."""
    spelled = find_spelled(text)  # o "e" de "vinte e cinco" não separa
    pieces, at = [], 0
    for cut in _PIECE_END_RE.finditer(text):
        if any(a.start < cut.end() and cut.start() < a.end for a in spelled):
            continue
        pieces.append((at, cut.start()))
        at = cut.end()
    return [*pieces, (at, len(text))]


def _find_left_out(text: str, drafts: list[DraftOut]) -> list[str]:
    """Trechos com valor que nenhum rascunho usou; cada rascunho usa um valor só."""
    values = _said_values(text)
    pieces = _pieces(text)
    for start, end in pieces:
        parcel = _per_parcel(text[start:end])
        if parcel is None:
            continue
        inside = [v for v in values if start <= v.start < end]
        for value in list(inside):
            if value.start >= start + parcel.value[1] or value.end <= start + parcel.value[0]:
                continue
            if any(v is not value and any(map(parcel.matches, v.cents)) for v in inside):
                values.remove(value)  # "120 em 3x de 40": o total já está escrito
            else:
                value.cents.add(parcel.total_cents)
                value.weak = False
    for draft in drafts:
        matching = [v for v in values if not v.used and draft.amount_cents in v.cents]
        if matching:
            min(matching, key=lambda v: v.weak).used = True
    left_out = [
        text[start:end].strip(" .,;:!?")
        for value in values
        if not value.used and not value.weak
        for start, end in pieces
        if start <= value.start < end
    ]
    return list(dict.fromkeys(left_out))


@router.post("/parse")
def parse_drafts(body: ParseIn, conn: Conn, user: User, cascade: Ai) -> ParseOut:
    return _parse_text(body.text, conn, user, None if body.rules_only else cascade)


@router.post("/audio")
def transcribe_audio(file: UploadFile, conn: Conn, user: User, cascade: Ai) -> AudioOut:
    """Só transcreve: quem lê os gastos é `/parse`, depois que a pessoa confere o texto.

    Nada é guardado nem logado.
    """
    audio = file.file.read(MAX_AUDIO_BYTES + 1)
    try:
        mime = check_audio(audio, file.content_type or "")
    except AudioRejected as error:
        too_big = len(audio) > MAX_AUDIO_BYTES
        messages = {
            "formato de áudio não aceito": "Formato de áudio não aceito.",
            "áudio vazio": "O áudio veio vazio.",
        }
        message = (
            "O áudio passa de 4 MB." if too_big else messages.get(str(error), "Áudio inválido.")
        )
        status = 413 if too_big else 422
        raise HTTPException(status_code=status, detail=message) from error
    row = conn.execute("select ai_enabled from app_user where id = %s", (user.id,)).fetchone()
    if not (row and row[0]) or cascade is None:
        return AudioOut()
    try:
        _, transcript = cascade.transcribe(audio, mime, _hint(conn, user.person_id))
    except AllProvidersFailed:
        return AudioOut()
    except ProviderConfigError:
        logger.error("provedor de IA com configuração inválida")
        return AudioOut()
    return AudioOut(transcript=transcript.strip()[:500])


def _hint(conn: psycopg.Connection, person_id: str) -> str:
    """Palavras prováveis: o transcritor acerta mais os nomes que já viu.

    Só nomes, com a grafia de quem cadastrou. Frase, verbo ou valor de exemplo vazavam para
    o texto, e o transcritor chegava a inventar um gasto quando ninguém falava.
    """
    aliases, _ = _load_aliases(conn, person_id)
    rows = conn.execute(
        "select name from payment_method"
        " where owner_person_id = %s and archived_at is null order by name, id",
        (person_id,),
    )
    words = {normalize(w): w for w in ("Crédito", "débito", "Pix")}
    for word in [*(name for (name,) in rows), *sorted(aliases)]:
        words.setdefault(normalize(word), word)
    return ", ".join(words.values())[:300] + "."


def _income_draft(
    income: rules.ParsedIncome,
    segment: str,
    offset: int,
    user: CurrentUser,
    aliases: dict[str, str],
) -> DraftOut:
    """O rascunho de uma entrada lida em `segment`, que começa em `offset` da frase."""
    draft = DraftOut(
        kind="entrada",
        description=income.description,
        amount_cents=income.amount_cents,
        method_id=None,
        method_type=None,
        person_id=user.person_id,
        purchase_date=income.received_date.isoformat(),
        installments=1,
        recurring_day=income.recurring_day,
        missing=[
            *([] if income.amount_cents else ["amount_cents"]),
            *([] if income.description else ["description"]),
            *(["recurring_day"] if income.day_source == "varia" else []),
        ],
        sources={
            **({"amount_cents": "frase"} if income.amount_cents else {}),
            "person_id": "padrao",
            "purchase_date": "frase" if income.date_said else "padrao",
            **({"description": "frase"} if income.description else {}),
            **(
                {"recurring_day": income.day_source}
                if income.day_source in ("frase", "padrao")
                else {}
            ),
        },
    )
    draft.spans = _find_spans(segment, offset, draft, aliases)
    if income.recurring_span:
        start, end = income.recurring_span
        draft.spans.append(SpanOut(field="recurring_day", start=offset + start, end=offset + end))
    return draft


def _expense_draft(
    draft: rules.Draft,
    aliases: dict[str, str],
    kinds: dict[str, str],
    default_method_id: str | None,
    user: CurrentUser,
) -> DraftOut:
    segment = draft.segment
    method_id = draft.card_id
    from_default = False
    ongoing = draft.ongoing_span is not None
    # Parcela é do crédito: principal à vista não serve, a pessoa escolhe o cartão.
    fits = not ongoing or kinds.get(default_method_id) == "credito"
    if method_id is None and default_method_id in kinds and fits:
        method_id = default_method_id
        from_default = True
    kind = kinds.get(method_id) if method_id else None
    installments = draft.installments
    missing = list(draft.missing)
    if "card_id" in missing:
        if from_default:
            missing.remove("card_id")
        else:
            missing[missing.index("card_id")] = "method_id"
    # Decisão 010: meio à vista não parcela; "Nx" na frase fica como dúvida.
    if kind in CASH_KINDS and installments > 1:
        installments = 1
        ongoing = False
        missing = [m for m in missing if m != "first_installment"] + ["installments"]
    sources = {"amount_cents": "frase"} if draft.amount_cents else {}
    if draft.description:
        sources["description"] = "frase"
    if method_id:
        sources["method_id"] = "padrao" if from_default else "frase"
    sources["person_id"] = "padrao"
    sources["purchase_date"] = "frase" if draft.date_said else "padrao"
    has_times = ongoing or _find_times(segment) is not None
    sources["installments"] = "frase" if has_times and installments > 1 else "padrao"
    out = DraftOut(
        description=clean_merchant(draft.description),
        amount_cents=draft.amount_cents,
        method_id=method_id,
        method_type=kind,
        person_id=user.person_id,
        purchase_date=draft.purchase_date.isoformat(),
        installments=installments,
        first_installment=draft.first_installment if ongoing else None,
        missing=missing,
        looks_recurring=draft.looks_recurring,
        sources=sources,
    )
    out.spans = _find_spans(segment, draft.offset, out, aliases)
    if ongoing:
        start, end = draft.ongoing_span
        out.spans.append(SpanOut(field="installments", start=start, end=end))
    return out


def _parse_text(
    text: str, conn: psycopg.Connection, user: CurrentUser, cascade: Cascade | None
) -> ParseOut:
    aliases, kinds = _load_aliases(conn, user.person_id)
    row = conn.execute(
        "select default_method_id::text, ai_enabled from app_user where id = %s", (user.id,)
    ).fetchone()
    default_method_id = row[0] if row else None
    ai_enabled = bool(row[1]) if row else False
    today = dates.today_sp()
    income = rules.parse_income(text, today)
    if income is not None:
        draft = _income_draft(income, text, 0, user, aliases)
        return ParseOut(understood=True, drafts=[draft], origin="rules")
    mixed = rules.parse_mixed(text, aliases, today)
    if mixed is not None:
        drafts = [
            _income_draft(part, part.segment, part.offset, user, aliases)
            if isinstance(part, rules.ParsedIncome)
            else _expense_draft(part, aliases, kinds, default_method_id, user)
            for part in mixed
        ]
        _suggest_categories(drafts, conn, user.person_id)
        return ParseOut(understood=True, drafts=drafts, origin="rules")
    parsed = rules.parse_simple(text, aliases, today)
    if parsed is None and rules.says_income(text):
        # A IA só conhece gasto: leria o salário como um. Quem decide é a pessoa.
        return ParseOut(understood=False, drafts=[], fallback="form", fallback_kind="entrada")
    if parsed is None and rules.says_refund(text):
        # Também não vai para a IA: ela leria um gasto, e a fatura aumentaria.
        return ParseOut(understood=False, drafts=[], fallback="form", fallback_reason="estorno")
    if parsed is None:
        if ai_enabled and cascade is not None:
            by_ai = _parse_with_ai(
                text, cascade, conn, aliases, kinds, default_method_id, user, today
            )
            if by_ai.understood:
                return by_ai
        # Ninguém leu a frase toda: aproveita o que as regras leram.
        parsed = rules.parse_simple(text, aliases, today, partly=True)
    if parsed is None:
        return ParseOut(understood=False, drafts=[], fallback="form")
    drafts = [_expense_draft(d, aliases, kinds, default_method_id, user) for d in parsed]
    _suggest_categories(drafts, conn, user.person_id)
    return ParseOut(understood=True, drafts=drafts, origin="rules")


def _parse_with_ai(
    text: str,
    cascade: Cascade,
    conn: psycopg.Connection,
    aliases: dict[str, str],
    kinds: dict[str, str],
    default_method_id: str | None,
    user: CurrentUser,
    today,
) -> ParseOut:
    failed = ParseOut(understood=False, drafts=[], fallback="form")
    by_method: dict[str, list[str]] = {}
    for alias, method_id in aliases.items():
        by_method.setdefault(method_id, []).append(alias)
    methods = [Method(mid, by_method.get(mid, []), kind) for mid, kind in kinds.items()]
    # Só a própria pessoa e quem divide grupo com ela (decisão 013).
    visible = list(scope.visible_people(conn, user.person_id))
    people = [
        Person(str(pid), [name])
        for pid, name in conn.execute("select id, name from person where id = any(%s)", (visible,))
    ]
    category_list = [
        Category(str(cid), name)
        for cid, name in conn.execute(
            "select c.id, c.name from category c where "
            + categories_route.VISIBLE
            + " order by c.name, c.id",
            {"me": user.person_id},
        )
    ]
    context = ExtractionContext(
        today=today, methods=methods, people=people, categories=category_list
    )
    try:
        origin, extraction = cascade.extract(text, context)
    except AllProvidersFailed:
        return failed
    except ProviderConfigError:
        logger.error("provedor de IA com configuração inválida")
        return failed
    ai_drafts = validate(extraction, methods, people, today, text, category_list)
    if not ai_drafts:
        return failed
    drafts = [_ai_draft_out(d, kinds, default_method_id, user) for d in ai_drafts]
    for out in drafts:
        out.spans = _find_spans(text, 0, out, aliases)
    _suggest_categories(drafts, conn, user.person_id)
    # O histórico vence: a categoria da IA só entra onde ele não sugeriu nada.
    for out, ai_draft in zip(drafts, ai_drafts, strict=True):
        if out.category_id is None and ai_draft.category_id is not None:
            out.category_id = ai_draft.category_id
            out.sources["category_id"] = "ia"
    left_out = _find_left_out(text, drafts)
    return ParseOut(understood=True, drafts=drafts, origin=origin, left_out=left_out)


def _ai_draft_out(
    draft: AiDraft, kinds: dict[str, str], default_method_id: str | None, user: CurrentUser
) -> DraftOut:
    missing = [{"amount": "amount_cents"}.get(m, m) for m in draft.missing]
    sources = {
        {"amount": "amount_cents"}.get(k, k): v
        for k, v in draft.sources.items()
        if k != "method_type"
    }
    method_id = draft.method_id
    if method_id is None and default_method_id in kinds:
        # Decisões 009/010: sem meio na frase, entra o principal, marcado como padrão.
        method_id = default_method_id
        missing = [m for m in missing if m != "method_id"]
        sources["method_id"] = "padrao"
    kind = kinds.get(method_id) if method_id else None
    installments = draft.installments
    if kind in CASH_KINDS and installments > 1:
        installments = 1
        missing.append("installments")
    person_id = draft.person_id
    if person_id is None:
        person_id = user.person_id
        missing = [m for m in missing if m != "person_id"]
        sources["person_id"] = "padrao"
    for field, value in (
        ("description", draft.description),
        ("amount_cents", draft.amount_cents),
        ("method_id", method_id),
        ("purchase_date", draft.purchase_date),
    ):
        if value is None:
            sources.pop(field, None)
    return DraftOut(
        description=clean_merchant(draft.description or ""),
        amount_cents=draft.amount_cents or 0,
        method_id=method_id,
        method_type=kind,
        person_id=person_id,
        purchase_date=(draft.purchase_date or dates.today_sp()).isoformat(),
        installments=installments,
        missing=missing,
        sources=sources,
    )
