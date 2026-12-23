"""Entende frases curtas de gasto sem IA (decisão 007).

Lógica pura, só stdlib. Reutiliza `parse_brl`, `parse_date_pt`, `match_card` e a leitura de
valor por extenso (`spelled`).
Na dúvida (valor ausente ou ambíguo, data inválida), devolve `None`: a frase vai
para o formulário ou para a IA.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field, replace
from datetime import date, timedelta

from nico.aliases import match_card, normalize
from nico.bills import due_date
from nico.dates import (
    MONTH_NAME_RE,
    TOMORROW_RE,
    VAGUE_DATE_RE,
    parse_date_pt,
    take_weekdays,
)
from nico.income_words import (
    INCOME_VERBS,
    PAID_ME_RE,
    income_kind,
    says_received,
    says_spent,
)
from nico.money import parse_brl
from nico.ongoing import Ongoing, blank, find_ongoing
from nico.per_parcel import find_per_parcel
from nico.recurring import Recurring, find_recurring
from nico.spelled import (
    digit_goes_on_in_words,
    find_spelled,
    find_spelled_times,
    has_spelled_day,
)
from nico.thousands import expand_thousands

# "3x" ou "em 3 vezes" (como a transcrição escreve a fala). Sem o "em", "2 vezes" pode ser conta;
# "em 3 vezes de 40" fala do valor da parcela (ver `per_parcel`).
INSTALLMENT_RE = re.compile(
    r"\b(\d{1,2})(?:\s*x\b|(?:(?<=\bem \d)|(?<=\bem \d\d))\s+vezes\b(?!\s+de\b))",
    re.IGNORECASE,
)
_PARCEL_RE = re.compile(r"\bparcela\s+(\d{1,2})\s*/\s*(\d{1,2})(?![\d/])", re.IGNORECASE)
_SLASH_RE = re.compile(r"(?<![\d/])(\d{1,2})/(\d{1,2})(?:/(?:\d{4}|\d{2}))?(?![\d/])")
_WORD_DATE_RE = re.compile(r"\b(?:hoje|ontem|anteontem)\b", re.IGNORECASE)
_DAY_RE = re.compile(r"\bdia\s+\d{1,2}\b", re.IGNORECASE)
_LOOSE_TIMES_RE = re.compile(r"\bvezes\b", re.IGNORECASE)
_TRAILING_EM_RE = re.compile(r"\bem\s+$", re.IGNORECASE)
_MONEY_RE = re.compile(r"^(?:r\$)?\d[\d.]*(?:,\d+)?$", re.IGNORECASE)
_EDGE_CHARS = ".,;:!?-_\"'()[]{}"
FILLERS = {"de", "do", "da", "no", "na", "em", "com", "pelo", "pela", "a", "o", "e"}
# Verbos com que a pessoa costuma começar a frase ("gastei 120 no mercado").
_LEADING_VERBS = {"gastei", "paguei", "comprei", "mais"}

# Diz como foi pago, não o que foi comprado. "a vista", sem crase, só no fim ou antes do meio:
# "ingresso para a vista chinesa" fica.
_PAYMENT_RE = re.compile(
    r"\bsem\s+juros\b|(?<!\w)à\s+vista\b|(?<!\bpara )(?<!\bpra )\ba\s+vista\b"
    r"(?=(?:[\s,.!]+(?:no|na|de|em|com))*[\s,.!]*$|\s*,|\s+n[oa]\s+(?:pix|d[ée]bito|dinheiro)\b)",
    re.IGNORECASE,
)
# Jeitos de dizer que o gasto se repete. "mensalidade" sozinha é o que foi pago: fica.
_MONTHLY_RE = re.compile(
    r"\bmensalidade\s+fix[oa]\b|\b(?:(?:por|todo|ao)\s+m[êe]s|todos\s+os\s+meses"
    r"|mensal(?:mente)?)\b",
    re.IGNORECASE,
)
_FEE_RE = re.compile(r"\bmensalidade\b", re.IGNORECASE)
_EVERY_DAY_RE = re.compile(r"\btodo\s+(?=dia\s+\d{1,2}\b)", re.IGNORECASE)
_OF_MONTH_RE = re.compile(r"\bd[eo]\s+m[êe]s\b", re.IGNORECASE)
_FIXED = {"fixo", "fixa"}
_FIXED_AFTER_VALUE_RE = re.compile(r"(?:\d|\breais)\s+fix[oa]\b", re.IGNORECASE)
_NOT_A_BILL = {"telefone", "fone"}  # "telefone fixo" é o nome do que foi pago
_PERSON = (
    r"(?:(?:o|a|os|as)\s+)?(?:(?:meu|minha|meus|minhas)\s+)?"
    r"(?!(?:no|na|em|de|do|da|e|cart[ãa]o)\b)[^\W\d_]+"
)
# Divisão entre pessoas. "dividido em 3x" é parcela e não entra aqui.
_SHARE_RE = re.compile(
    r"\b(?:(?:dividid[oa]s?|dividir|dividi|rachad[oa]s?|rachar|rachei)\s+com"
    r"|metade\s+(?:(?:é|e)\s+d[oa]|com))"
    rf"\s+{_PERSON}(?:\s+e\s+(?:[oa]\s+)?(?-i:[A-ZÀ-Ý])[^\W\d_]*)*",
    re.IGNORECASE,
)

# Dinheiro de compra que volta (issue #382). Ainda não há como guardar: nunca vira gasto.
# "devolvi" sozinho não conta: pode ser dinheiro emprestado.
_REFUND_RE = re.compile(
    r"\b(?:estornos?|estornad[oa]s?|estornaram|estornou|devolucao|devolucoes|devolvid[oa]s?"
    r"|reembolsos?|reembolsad[oa]s?|reembolsou|reembolsaram|chargeback)\b"
)

# Onde uma linha pode ter outro gasto: ",", "." ou " e ", desde que venha um valor depois.
_JOIN_RE = re.compile(r"[,.]\s+(?:e\s+)?|\s+e\s+", re.IGNORECASE)
# "…, tudo no dia 14, no cartão azul" no fim da linha: vale para todos os gastos dela.
_ALL_WITH_RE = re.compile(
    r"[\s,.]*(?:\be\s+)?\btudo\s+(?P<said>(?:(?!\btudo\b).)+)$", re.IGNORECASE
)
# "R$ 354 vezes": a transcrição grudou o valor e as parcelas ("350, 4 vezes").
_GLUED_RE = re.compile(r"(?<![\w.,])r\$\s*\d{3,}\s+vezes\b(?!\s+de\b)", re.IGNORECASE)
# Valor em algarismos no começo do pedaço. "3x", "10/11", "15 de maio" e "50 centavos" não são.
_NEXT_AMOUNT_RE = re.compile(
    r"(?P<symbol>r\$\s*)?(?P<number>\d+(?:[.,]\d+)*)(?=(?:reais|real)?(?![\w/])(?![.,]\d))"
    r"(?!\s*(?:x|vezes|centavos?)\b)"
    r"(?!\s+de\s+(?:janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro"
    r"|novembro|dezembro)\b)",
    re.IGNORECASE,
)
# Algarismo no fim do pedaço anterior (não vale o de "dia 10" nem o de "10/11").
_ENDS_IN_NUMBER_RE = re.compile(r"(?<![\w/.,])(?<!dia )\d+(?:[.,]\d+)*$", re.IGNORECASE)
_SAYS_CURRENCY_RE = re.compile(r"r\$|\breais\b|\breal\b|\bcentavos?\b|\d,\d", re.IGNORECASE)
# Num gasto separado por "e" ou vírgula, mostram que o número não é outro valor a lançar.
_NOT_AN_EXPENSE = {"total", "todo", "troco", "desconto", "cada"}
_UNIT_WORDS = {
    *("l", "litro", "litros", "g", "gramas", "kg", "kilo", "kilos", "quilo", "quilos", "km"),
    *("h", "horas", "dias", "meses", "pessoas", "un", "unidades"),
}

# "11 e 25" é como se fala 11,25.
_SPOKEN_CENTS_RE = re.compile(
    r"(?<![\w.,/$])(?<!\bdia )(?<!\bx de )(?<!\dx de )(?<!\bvezes de )(?<!\bparcelas de )"
    r"(?P<reais>[1-9]\d?)\s+e\s+(?P<cents>\d{2})(?![\w/]|[.,]\d|\s*(?:x|vezes|mil|centavos?)\b"
    r"|\s+de\s+\d)",
    re.IGNORECASE,
)
# "Cartão Azul, 50 de pão, 30 de uber": o que vem antes do primeiro sinal.
_HEADER_RE = re.compile(r"\s*(?P<said>[^,.:]*[^\s,.:])\s*[,.:]\s+")

# A pessoa se corrige falando: "em três vezes, quatro vezes, perdão", "R$ 30, não, R$ 40".
_SORRY = r"\b(?:perd[ãa]o|desculp[ae]|ali[áa]s|digo|minto|corrigindo|quer\s+dizer|ou\s+melhor)\b"
# Sobrou uma correção que não sabemos do que é. "Não" só conta solto, entre pontuação.
_SORRY_LEFT_RE = re.compile(rf"{_SORRY}|[,.]\s*n[ãa]o\s*(?:[,.]|$)", re.IGNORECASE)
_COUNT = (
    r"(?:\d{1,2}|(?:vinte\s+e\s+)?(?:uma|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove)|dez|onze"
    r"|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte)"
)
_TIMES = rf"\b(?:{_COUNT}\s+vezes|\d{{1,2}}\s*x)\b"
_AMOUNT = r"(?<![\w.,/])(?:r\$\s*)?\d+(?:[.,]\d+)*(?:\s+reais\b)?(?![\w/]|[.,]\d|\s*(?:x|vezes)\b)"


def _corrected(what: str, before: str = "") -> re.Pattern[str]:
    """O que foi dito e a versão nova (`new`), com a palavra de correção entre as duas ou no
    fim. No fim, "não" não vale: pode ser o começo de outra coisa."""
    return re.compile(
        rf"{before}{what}[\s,.]+(?:"
        rf"(?:(?:{_SORRY}|\bn[ãa]o\b)[\s,.]*)+{before}(?P<a>{what})(?:[\s,.]+{_SORRY})*"
        rf"|{before}(?P<b>{what})(?:[\s,.]+{_SORRY})+)",
        re.IGNORECASE,
    )


_TIMES_FIX_RE = _corrected(_TIMES, r"(?:\bem\s+)?")
_AMOUNT_FIX_RE = _corrected(_AMOUNT)
# "parcelado em 3x" diz como foi pago, não o que foi comprado.
_SPLIT_WORD_RE = re.compile(
    rf"\b(?:parcelad[oa]s?|dividid[oa]s?)\s+(?=(?:em\s+)?{_TIMES})", re.IGNORECASE
)


def keep_last_said(text: str) -> str | None:
    """Apaga com espaços o que a pessoa corrigiu; o tamanho não muda, e as posições valem.

    `None` se ela corrigiu algo que não sabemos o que é."""

    def fix(match: re.Match[str]) -> str:
        start, end = match.span("a" if match["a"] else "b")
        kept = match.string[start:end]
        if kept.lower().endswith("vezes"):  # só é parcela com "em" antes
            kept = "em " + kept
        return kept.rjust(end - match.start()) + " " * (match.end() - end)

    text = _AMOUNT_FIX_RE.sub(fix, _TIMES_FIX_RE.sub(fix, text))
    if _SORRY_LEFT_RE.search(text):
        return None
    return _SPLIT_WORD_RE.sub(lambda m: " " * len(m.group()), text)


@dataclass
class Draft:
    description: str
    amount_cents: int
    card_id: str | None
    purchase_date: date
    installments: int = 1
    missing: list[str] = field(default_factory=list)
    # O trecho da frase que virou este gasto e onde ele começa.
    segment: str = field(default="", compare=False)
    offset: int = field(default=0, compare=False)
    # A data foi dita (neste trecho ou num anterior da mesma linha), não é o padrão.
    date_said: bool = field(default=False, compare=False)
    # Compra em andamento: a parcela atual (`None` com `ongoing_span`: disse e não deu para ler).
    first_installment: int | None = None
    ongoing_span: tuple[int, int] | None = field(default=None, compare=False)
    # A frase diz que se repete ("por mês", "fixo"): é só um aviso, nada é criado.
    looks_recurring: bool = False


def _join_spoken_cents(text: str) -> str:
    """ "11 e 25" vira "0011,25", do mesmo tamanho. "uber 30 e 25 de pão" fica como está:
    pode ser outro gasto."""

    def join(match: re.Match[str]) -> str:
        before = re.split(r"[\n;,.]", text[: match.start()])[-1]
        words = {normalize(w) for w in _take_dates(before)[1].split()} - {""}  # "sexta 11 e 25"
        after = text[match.end() :]
        if words - _LEADING_VERBS - FILLERS and not re.match(r"\s*(?:$|[\n;,.])", after):
            return match.group()
        return f"{match['reais']},{match['cents']}".zfill(len(match.group()))

    return _SPOKEN_CENTS_RE.sub(join, text)


def says_refund(text: str) -> bool:
    """A frase fala de estorno, devolução ou reembolso."""
    return _REFUND_RE.search(normalize(text)) is not None


def parse_simple(
    text: str, aliases: dict[str, str], today: date, partly: bool = False
) -> list[Draft] | None:
    """Um gasto por linha, por `;` ou ligados por "e" e vírgula. `None` se alguma parte não
    for entendida.

    Com `partly`, basta entender um gasto: o pedaço que não deu para ler vira um rascunho sem
    valor, com o texto dele na descrição, para a pessoa completar."""
    if says_refund(text):
        return None
    drafts: list[Draft] = []
    try:
        said = keep_last_said(expand_thousands(text))
    except ValueError:
        return None
    if said is None:
        return None
    said = _join_spoken_cents(said)
    for line in re.finditer(r"[^\n;]+", said):
        if not line.group().strip():
            continue
        found = _parse_line(line.group(), line.start(), aliases, today, partly)
        if found is None:
            if not partly or income_kind(line.group()):
                return None
            found = [_unread(line.group(), line.start(), aliases, today)]
        drafts.extend(found)
    if partly and not any(d.amount_cents and d.description for d in drafts):
        return None
    return drafts or None


def _unread(piece: str, offset: int, aliases: dict[str, str], today: date) -> Draft:
    """O pedaço que não deu para ler, sem valor, para a pessoa completar."""
    draft = _parse_segment(piece, aliases, today, no_amount=True)
    if draft is None:
        try:
            card_id = match_card(piece, aliases)
        except ValueError:
            card_id = None
        said = " ".join(piece.split()).strip(_EDGE_CHARS + " ")
        missing = ["amount_cents", *([] if card_id else ["card_id"])]
        draft = Draft(said, 0, card_id, today, missing=missing)
    draft.segment, draft.offset = piece, offset
    return draft


def split_segments(line: str) -> list[tuple[int, str]]:
    """Divide a linha em "e" ou vírgula seguidos de valor: `(posição, trecho)` de cada um.

    Não divide o que pode ser um valor só ("doze e cinquenta", "12 e 50")."""
    spelled = find_spelled(line)
    cuts = [(0, 0)]
    for join in _JOIN_RE.finditer(line):
        if any(a.start < join.start() < a.end for a in spelled):
            continue
        rest = line[join.end() :]
        digits = _NEXT_AMOUNT_RE.match(rest)
        if _GLUED_RE.match(rest):
            small = False
        elif digits:
            number = digits["number"]
            small = not digits["symbol"] and number.isdigit() and int(number) < 100
        else:
            words = find_spelled(rest)
            if not words or words[0].start != 0:
                continue
            small = words[0].cents < 10_000
        if small and _ends_in_number(line[: join.start()]):
            continue
        cuts.append((join.start(), join.end()))
    ends = [end for end, _ in cuts[1:]] + [len(line)]
    pieces = []
    for (_, start), end in zip(cuts, ends, strict=True):
        piece = line[start:end]
        pieces.append((start + len(piece) - len(piece.lstrip()), piece.strip()))
    return pieces


def _ends_in_number(text: str) -> bool:
    """O texto acaba num valor, que o que vem depois pode estar completando."""
    text = text.rstrip()
    if _ENDS_IN_NUMBER_RE.search(text) or normalize(text).endswith((" reais", " real")):
        return True
    return any(a.end == len(text) for a in find_spelled(text))


def _parse_line(
    line: str, offset: int, aliases: dict[str, str], today: date, partly: bool
) -> list[Draft] | None:
    header = _HEADER_RE.match(line)
    said = _method_and_date(header["said"], aliases, today) if header else None
    if header and said and said[0]:
        rest = line[header.end() :]
        drafts = _parse_line(rest, offset + header.end(), aliases, today, partly)
        if drafts is None:
            return None
        for draft in drafts:
            if draft.card_id is None:  # quem diz o seu próprio meio fica com ele
                draft.card_id = said[0]
                draft.missing = [m for m in draft.missing if m != "card_id"]
            if said[1] and not draft.date_said:
                draft.purchase_date, draft.date_said = said[1], True
                if said[2]:
                    _doubt_date(draft)
        # O trecho do primeiro começa no meio, para ele ser achado lá.
        first = drafts[0]
        first.segment = line[: first.offset - offset] + first.segment
        first.offset = offset
        return drafts
    shared = _ALL_WITH_RE.search(line)
    said = _method_and_date(shared["said"], aliases, today) if shared else None
    if shared is None or said is None:
        return _parse_ongoing(line, offset, aliases, today, partly)
    card_id, said_date, doubt = said
    drafts = _parse_ongoing(line[: shared.start()], offset, aliases, today, partly)
    if not drafts:
        return None
    for draft in drafts:
        # "20 no débito e 30 de pão, tudo no azul": não dá para saber.
        if card_id and draft.card_id not in (None, card_id):
            return None
        if said_date and draft.date_said and draft.purchase_date != said_date:
            return None
        if card_id:
            draft.card_id = card_id
            draft.missing = [m for m in draft.missing if m != "card_id"]
        if said_date:
            draft.purchase_date, draft.date_said = said_date, True
            if doubt:
                _doubt_date(draft)
    # O que vale para todos está no fim da linha: entra no trecho do último, para ser achado lá.
    drafts[-1].segment = line[drafts[-1].offset - offset :]
    return drafts


def _method_and_date(
    text: str, aliases: dict[str, str], today: date
) -> tuple[str | None, date | None, bool] | None:
    """O meio, a data e se ela está em dúvida, de "no dia 14, no cartão azul", se o texto for
    só isso."""
    try:
        hits, said_date, doubt, rest = _read_date(text, today)
    except ValueError:
        return None
    if hits > 1:
        return None
    words = [w for w in rest.split() if w.strip(_EDGE_CHARS)]
    while words and normalize(words[0]) in FILLERS:
        words.pop(0)
    while words and normalize(words[-1]) in FILLERS:
        words.pop()
    card_id = _only_a_method(" ".join(words), aliases) if words else None
    if (words and card_id is None) or (card_id is None and said_date is None):
        return None
    return card_id, said_date, doubt


def _read_date(text: str, today: date) -> tuple[int, date | None, bool, str]:
    """Para um gasto: quantas datas, qual, se está em dúvida e o texto sem elas. "Amanhã" conta
    como data; "semana passada" fica hoje. As duas ficam para a pessoa conferir."""
    vague = VAGUE_DATE_RE.search(text) is not None
    text = VAGUE_DATE_RE.sub(" ", text)
    tomorrows = list(TOMORROW_RE.finditer(text))
    text = TOMORROW_RE.sub(" ", text)
    hits, rest = _take_dates(text)
    said = parse_date_pt(text, today)
    if tomorrows:
        said = today + timedelta(days=2 if tomorrows[0]["after"] else 1)
    elif vague and said is None:
        said = today
    return hits + len(tomorrows), said, vague or bool(tomorrows), rest


def _doubt_date(draft: Draft) -> None:
    if "purchase_date" not in draft.missing:
        draft.missing = [*draft.missing, "purchase_date"]


def _take_dates(text: str) -> tuple[int, str]:
    """Quantas datas o texto diz e o texto sem elas."""
    # O dia da semana vem antes, com o texto inteiro: o lugar dele na frase conta.
    hits, text = take_weekdays(text)
    text = re.sub(r"\bdia\s+(?=\d{1,2}/\d)", " ", text, flags=re.IGNORECASE)  # "dia 14/12"
    # O nome do mês vem antes: "dia 14 de dezembro" é uma data só.
    for pattern in (MONTH_NAME_RE, _SLASH_RE, _WORD_DATE_RE, _DAY_RE):
        text, found = pattern.subn(" ", text)
        hits += found
    return hits, text


def _only_a_method(text: str, aliases: dict[str, str]) -> str | None:
    """O meio, se o texto for só o nome dele ("cartão azul"), sem data nem outra coisa junto."""
    said = re.sub(r"^cartao\s+(?:de\s+credito\s+)?", "", normalize(text))
    found = {card for alias, card in aliases.items() if normalize(alias) in (said, normalize(text))}
    return found.pop() if len(found) == 1 else None


def _parse_ongoing(
    line: str, offset: int, aliases: dict[str, str], today: date, partly: bool
) -> list[Draft] | None:
    """Os gastos da linha, com as parcelas já iniciadas ("jogo 11,25, 9 de 10")."""
    found = find_ongoing(line)
    clean = blank(line, found)
    pieces = _split_ongoing(clean, found, aliases)
    # "2 de 10" sozinho, sem valor nem a palavra "parcela", pode ser quantidade.
    if not any(m and (m.says_parcel or _amounts(clean[a:b])) for a, b, m in pieces):
        return _parse_expenses(line, offset, aliases, today, partly)
    drafts = []
    for start, end, mark in pieces:
        piece = clean[start:end]
        if income_kind(piece):
            return None
        if mark is None:
            read = _parse_expenses(piece, offset + start, aliases, today, True)
            drafts.extend(read or [_unread(piece, offset + start, aliases, today)])
            continue
        draft = _parse_segment(piece, aliases, today)
        if draft is None or draft.installments > 1:  # "em 3x" e "9 de 10": não combinam
            draft = _unread(piece, offset + start, aliases, today)
        draft.segment, draft.offset = piece, offset + start
        draft.installments, draft.first_installment = mark.count, mark.current
        draft.ongoing_span = (offset + mark.start, offset + mark.end)
        draft.looks_recurring = False
        draft.missing = [m for m in draft.missing if m != "installments"]
        if mark.current is None:
            draft.missing.append("first_installment")
        drafts.append(draft)
    return drafts


def _split_ongoing(
    clean: str, found: list[Ongoing], aliases: dict[str, str]
) -> list[tuple[int, int, Ongoing | None]]:
    """Os pedaços `(começo, fim, parcela)` da linha, um por parcela dita. O que sobra antes e
    depois (`None`) é lido como gasto comum. `clean` é a linha sem as parcelas."""
    pieces: list[tuple[int, int, Ongoing | None]] = []
    spelled = find_spelled(clean)  # o "e" de "quatrocentos e cinquenta" não separa gastos
    joins = [
        j for j in _JOIN_RE.finditer(clean) if not any(a.start < j.start() < a.end for a in spelled)
    ]
    start = 0
    for n, mark in enumerate(found):
        left = found[n + 1 :]
        stop = left[0].start if left else len(clean)
        cut = None
        for join in (j for j in joins if mark.end <= j.start() and j.end() <= stop):
            rest = clean[join.end() :]
            clause = re.split(r"[,.]\s", clean[join.end() : stop])[0]
            if join.group()[0] != "." and _just_the_method(clause, aliases):
                continue  # "9 de 10, no azul, ...": o meio ainda é deste gasto
            if _amounts(clean[start : join.start()]) or mark.current is None:
                more = bool(left) or _amounts(rest) > 0
            else:  # "parcela 9 de 10, tênis 450": o valor pode vir depois
                more = bool(left) and _amounts(rest) <= sum(m.current is not None for m in left)
            if more:
                cut = join
                break
        end = cut.start() if cut else (stop if left else len(clean))
        # "30 de pão, tênis 450, 9 de 10": só o último gasto tem parcela.
        for join in [j for j in reversed(joins) if start <= j.start() and j.end() <= mark.start]:
            if _amounts(clean[start : join.start()]) and (
                _amounts(clean[join.end() : end]) or mark.current is None
            ):
                pieces.append((start, join.start(), None))
                start = join.end()
                break
        pieces.append((start, end, mark))
        start = cut.end() if cut else end
    if clean[start:].strip(_EDGE_CHARS + " "):
        pieces.append((start, len(clean), None))
    return pieces


def _just_the_method(clause: str, aliases: dict[str, str]) -> bool:
    words = clause.strip(_EDGE_CHARS + " ").split()
    while words and normalize(words[0]) in FILLERS:
        words.pop(0)
    return bool(words) and _only_a_method(" ".join(words), aliases) is not None


def _amounts(piece: str) -> int:
    """Quantos valores o pedaço diz."""
    for pattern in (MONTH_NAME_RE, _SLASH_RE, _DAY_RE, INSTALLMENT_RE):
        piece = pattern.sub(" ", piece)
    return len(re.findall(r"(?<![\w.,])\d+(?:[.,]\d+)*", piece)) + len(find_spelled(piece))


def _parse_expenses(
    line: str, offset: int, aliases: dict[str, str], today: date, partly: bool = False
) -> list[Draft] | None:
    pieces = [p for piece in split_segments(line) for p in _split_methods(*piece, aliases)]
    drafts = [_parse_segment(piece, aliases, today) for _, piece in pieces]
    # "R$ 110 no cartão azul. R$ 17 estacionamento": diz valor e meio, só falta o quê.
    all_ok = all(
        d
        and (
            d.description
            or (d.card_id and _SAYS_CURRENCY_RE.search(piece))
            or (d.card_id and d.installments > 1)
            or (n > 0 and "amount_cents" in d.missing)
        )
        for n, (d, (_, piece)) in enumerate(zip(drafts, pieces, strict=True))
    )
    if len(pieces) > 1 and not all_ok:
        # "ontem, 70 de uber": antes da vírgula não há valor, então é um gasto só.
        if len(pieces) > 2 or _has_amount(pieces[0][1]):
            return _read_partly(pieces, drafts, offset, aliases, today) if partly else None
        pieces = [(len(line) - len(line.lstrip()), line.strip())]
        drafts = [_parse_segment(pieces[0][1], aliases, today)]
    if any(d is None for d in drafts):
        return None
    for draft, (start, piece) in zip(drafts, pieces, strict=True):
        draft.segment, draft.offset = piece, offset + start
        if income_kind(piece):  # dinheiro que entrou nunca vira gasto
            return None
    if len(drafts) > 1 and not _safe_together(drafts, aliases):
        return None
    return drafts


def _read_partly(
    pieces: list[tuple[int, str]],
    drafts: list[Draft | None],
    offset: int,
    aliases: dict[str, str],
    today: date,
) -> list[Draft] | None:
    """O que deu para ler da linha e, no lugar do que não deu, um rascunho para completar."""
    if any(income_kind(piece) for _, piece in pieces):
        return None
    read = []
    for (start, piece), draft in zip(pieces, drafts, strict=True):
        if draft is None:
            draft = _unread(piece, offset + start, aliases, today)
        draft.segment, draft.offset = piece, offset + start
        read.append(draft)
    good = [d for d in read if d.amount_cents]
    if not good or not _safe_together(good, aliases):
        return None
    return read


def _split_methods(start: int, piece: str, aliases: dict[str, str]) -> list[tuple[int, str]]:
    """Separa "200 no azul. Tênis em 4x de 50 no verde": dois meios, cada um com o seu valor,
    são dois gastos, mesmo que o segundo não comece pelo valor."""
    for join in _JOIN_RE.finditer(piece):
        left, right = piece[: join.start()], piece[join.end() :]
        one, other = _methods_in(left, aliases), _methods_in(right, aliases)
        if one and other and not one & other and _has_amount(left) and _has_amount(right):
            return [(start, left), *_split_methods(start + join.end(), right, aliases)]
    return [(start, piece)]


def _methods_in(piece: str, aliases: dict[str, str]) -> set[str]:
    text = normalize(piece)
    return {
        card
        for alias, card in aliases.items()
        if normalize(alias) and re.search(rf"(?<!\w){re.escape(normalize(alias))}(?!\w)", text)
    }


def _has_amount(piece: str) -> bool:
    for pattern in (MONTH_NAME_RE, _SLASH_RE, _DAY_RE, INSTALLMENT_RE):
        piece = pattern.sub(" ", piece)
    return bool(re.search(r"\d", piece) or find_spelled(piece))


def _safe_together(drafts: list[Draft], aliases: dict[str, str]) -> bool:
    """Confere os gastos separados por "e" ou vírgula e leva a data do primeiro adiante."""
    first, *others = drafts
    # Meio ou data ditos só depois podem valer para todos: não dá para saber.
    if not _names_method(first.segment, aliases):
        if any(_names_method(d.segment, aliases) for d in others):
            return False
    if not first.date_said and any(d.date_said for d in others):
        return False
    if any(has_spelled_day(d.segment) for d in others):  # "dia dez": data que não lemos
        return False
    for draft in drafts:
        words = [normalize(w) for w in draft.description.split()]
        if set(words[:1]) & _UNIT_WORDS or _NOT_AN_EXPENSE & set(words):
            return False
        # "2 pães e 3 de leite": número pequeno e solto pode ser quantidade.
        if draft.amount_cents < 1000 and not _SAYS_CURRENCY_RE.search(draft.segment):
            return False
        # "15 de pão e leite vinte": sobrou um segundo valor dentro do trecho.
        if re.search(r"\d", draft.segment) and find_spelled(draft.description):
            return False
    said = first
    for draft in others:
        if draft.date_said:
            said = draft
        elif said.date_said:
            draft.purchase_date, draft.date_said = said.purchase_date, True
            if "purchase_date" in said.missing:
                _doubt_date(draft)
    return True


def _names_method(piece: str, aliases: dict[str, str]) -> bool:
    return bool(_methods_in(piece, aliases))


def _parse_segment(
    segment: str, aliases: dict[str, str], today: date, no_amount: bool = False
) -> Draft | None:
    rest = segment
    installments = 1

    # "parcela N/M" que `find_ongoing` recusou ("parcela 1/1"): não chuta (decisão 002).
    if _PARCEL_RE.search(rest):
        return None

    # "R$ 354 vezes" pode ser 350 em 4 vezes: o gasto entra sem o valor, para a pessoa pôr.
    rest, glued = _GLUED_RE.subn(" ", rest)
    if (glued or no_amount) and (glued > 1 or _has_amount(rest)):
        return None

    # "3x de 40": o valor é o da parcela, e o código acha o total.
    try:
        parcel = find_per_parcel(rest)
    except ValueError:
        return None
    if parcel:
        installments = parcel.count
        # A vírgula não deixa juntar num valor só o que veio antes e depois.
        rest = f"{rest[: parcel.span[0]]} , {rest[parcel.span[1] :]}"

    times = INSTALLMENT_RE.findall(rest)
    spelled_times = find_spelled_times(rest)
    if parcel and (times or spelled_times or _LOOSE_TIMES_RE.search(rest)):
        return None
    if len(times) + len(spelled_times) > 1:
        return None
    if times:
        installments = int(times[0])
        if installments < 1:
            return None
        rest = INSTALLMENT_RE.sub(" ", rest)
    if spelled_times:
        [spoken] = spelled_times
        installments = spoken.count
        rest = _TRAILING_EM_RE.sub("", rest[: spoken.start]) + " " + rest[spoken.end :]
    if (times or spelled_times) and _LOOSE_TIMES_RE.search(rest):
        return None  # "em três vezes, quatro vezes": duas contagens

    # "50 de uber e 15 de novembro": pode ser outro gasto.
    if re.search(rf"\be\s+{MONTH_NAME_RE.pattern}", rest, re.IGNORECASE):
        if not re.search(r"\be\s+(?:n[oa]\s+)?dia\b", rest, re.IGNORECASE):
            return None
    # "todo dia 10": o "dia 10" continua sendo lido como data.
    rest, every_day = _EVERY_DAY_RE.subn(" ", rest)
    try:
        date_hits, parsed_date, doubt, without_dates = _read_date(rest, today)
    except ValueError:
        return None
    if date_hits > 1:
        return None
    rest = without_dates

    card_id = match_card(rest, aliases)
    card_words: set[str] = set()
    if card_id is not None:
        normalized_rest = normalize(rest)
        for alias, alias_card in aliases.items():
            alias_norm = normalize(alias)
            if alias_card == card_id and alias_norm:
                if re.search(rf"(?<!\w){re.escape(alias_norm)}(?!\w)", normalized_rest):
                    card_words.update(alias_norm.split())

    tokens = rest.split()
    spelled_text = _spelled_text(tokens, card_words)
    if digit_goes_on_in_words(spelled_text):
        return None
    tokens = [
        t
        for t, after in zip(tokens, [*tokens[1:], ""], strict=False)
        # O "cartão" de "cartão azul" é do meio, não do que foi comprado.
        if normalize(t) not in card_words
        and not (normalize(t) == "cartao" and normalize(after) in card_words)
    ]
    amount_cents = None
    description_tokens: list[str] = []
    index = 0
    while index < len(tokens):
        token = tokens[index].strip(_EDGE_CHARS.replace("$", ""))
        lowered = token.lower()
        if lowered == "r$" and index + 1 < len(tokens):
            token = "R$" + tokens[index + 1].strip(_EDGE_CHARS)
            index += 1
        if _MONEY_RE.match(token):
            if index + 1 < len(tokens) and normalize(tokens[index + 1]) in {"reais", "real"}:
                index += 1
            if amount_cents is not None:
                return None  # dois valores na mesma linha: ambíguo
            try:
                amount_cents = parse_brl(token)
            except ValueError:
                return None
        else:
            description_tokens.append(tokens[index])
        index += 1
    if glued or no_amount:
        amount_cents = 0
    elif amount_cents is None:
        # Sem valor em algarismos: tenta o valor por extenso.
        if _LOOSE_TIMES_RE.search(spelled_text) or (  # "cinquenta reais vezes dois"
            not date_hits and has_spelled_day(spelled_text)
        ):
            return None
        spelled = _spelled_amount(spelled_text)
        if spelled is not None:
            amount_cents, description_tokens = spelled
        elif parcel is None or find_spelled(spelled_text):
            return None
        else:
            amount_cents = parcel.total_cents
    if parcel and not parcel.matches(amount_cents):
        return None  # "100 em 3x de 40": qual dos dois está certo?
    if not amount_cents and not glued and not no_amount:
        return None

    said = " ".join(description_tokens)
    said = _PAYMENT_RE.sub(" ", said)
    said, monthly = _MONTHLY_RE.subn(" ", said)
    if every_day:
        said = _OF_MONTH_RE.sub(" ", said)
    said, shared = _SHARE_RE.subn(" ", said)
    looks_recurring = bool(every_day or monthly or _FEE_RE.search(said))
    description_tokens = _trim(said.split())
    after_value = _FIXED_AFTER_VALUE_RE.search(segment) is not None
    for n in reversed(range(len(description_tokens))):
        if normalize(description_tokens[n].strip(_EDGE_CHARS)) not in _FIXED:
            continue
        before = normalize(description_tokens[n - 1]) if n else ""
        if before not in _NOT_A_BILL and (after_value or n == len(description_tokens) - 1):
            del description_tokens[n]
            description_tokens = _trim(description_tokens)
            looks_recurring = True
        break
    # A vírgula solta é a que ficou no lugar de "3x de 40".
    description = " ".join(t for t in description_tokens if t != ",").strip(_EDGE_CHARS + " ")

    missing = ["amount_cents"] if glued or no_amount else []
    if glued:
        missing.append("installments")
    if not description:
        missing.append("description")
    if card_id is None:
        missing.append("card_id")
    if doubt:
        missing.append("purchase_date")
    if shared:
        missing.append("shares")
    return Draft(
        description=description,
        amount_cents=amount_cents,
        card_id=card_id,
        purchase_date=parsed_date or today,
        installments=installments,
        missing=missing,
        date_said=parsed_date is not None,
        # Compra parcelada acaba: não é conta fixa.
        looks_recurring=looks_recurring and installments == 1,
    )


def _trim(words: list[str]) -> list[str]:
    """Tira das pontas os conectivos e, do começo, o verbo."""
    # "" é pontuação solta, que sobra quando a pessoa se corrige.
    while words and normalize(words[0]) in _LEADING_VERBS | FILLERS | {""}:
        words.pop(0)
    while words and normalize(words[-1]) in FILLERS | {""}:
        words.pop()
    return words


def _spelled_text(tokens: list[str], card_words: set[str]) -> str:
    """A frase para ler valor por extenso. Nome de cartão vira vírgula: separa o que veio
    antes e depois, sem juntar os dois num número só."""
    return " ".join("," if normalize(t) in card_words else t for t in tokens)


def _spelled_amount(text: str) -> tuple[int, list[str]] | None:
    """O único valor por extenso e as palavras que sobram para a descrição."""
    found = find_spelled(text)
    if len(found) != 1:
        return None
    [amount] = found
    kept = [
        word.group()
        for word in re.finditer(r"\S+", text)
        if word.group() != "," and (word.end() <= amount.start or word.start() >= amount.end)
    ]
    return amount.cents, kept


def says_income(text: str) -> bool:
    """Algum pedaço da frase fala de dinheiro que entrou, mesmo que não dê para ler."""
    lines = re.split(r"[\n;]", text)
    return any(income_kind(p) for line in lines for _, p in split_segments(line))


# Entrada de dinheiro (renda): o que diz que entrou + valor + descrição, sem cartão nem
# parcelas. Somem das pontas da descrição, junto com os conectivos.
_INCOME_EDGES = {
    *("meu", "minha", "eu", "ele", "ela", "que", "sempre", "vem", "foi", "sera"),
    *("vou", "vamos", "irei", "receber", "um", "uma", "se", "repete"),
}
_LATER_RE = re.compile(r"\bamanh[ãa]\b|\bque\s+vem\b|\bpr[óo]xim[oa]\b", re.IGNORECASE)
_WILL_RECEIVE_RE = re.compile(r"\breceber(?:ei)?\b", re.IGNORECASE)
# Meios de recebimento: saem da descrição ("recebi 350 do cliente no pix" -> "cliente").
_INCOME_METHODS = {"pix", "ted", "doc", "transferencia", "dinheiro", "especie", "boleto"}


@dataclass
class ParsedIncome:
    description: str
    amount_cents: int
    received_date: date
    # Dia em que se repete todo mês; `None` é uma vez só.
    recurring_day: int | None = None
    # "frase"; "padrao" (a frase não diz o dia, vale o de quando caiu) ou "varia" (dia útil).
    day_source: str | None = None
    recurring_span: tuple[int, int] | None = field(default=None, compare=False)
    date_said: bool = field(default=False, compare=False)
    # O pedaço da frase e onde ele começa, quando a frase também tem outras coisas.
    segment: str = field(default="", compare=False)
    offset: int = field(default=0, compare=False)


_ALREADY_RE = re.compile(
    r"\b(?:recebi|recebemos|recebid[oa]|ganhei|ganhamos|caiu|entrou)\b", re.IGNORECASE
)


def _received_date(repeats: Recurring, already: bool, today: date) -> date:
    """Quando caiu (ou cai) neste mês a entrada que repete, se a frase não diz outra data."""
    if repeats.day is None:
        return today
    this_month = due_date(repeats.day, today.year, today.month)
    if this_month <= today or not already:
        return this_month
    # "recebi, cai todo dia 30": já entrou. "recebi dia 30": foi o do mês passado.
    if repeats.is_rule:
        return today
    before = (today.year - 1, 12) if today.month == 1 else (today.year, today.month - 1)
    return due_date(repeats.day, *before)


def parse_income(text: str, today: date) -> ParsedIncome | None:
    """Uma entrada de dinheiro ("recebi 350 do cliente no pix"). `None` se não for entrada
    ou se for ambíguo (sem valor, dois valores, duas datas). Só tira palavras de meio de
    recebimento (pix, ted...) e conectivos da descrição; o resto fica como a pessoa disse."""
    try:
        rest = (keep_last_said(expand_thousands(text, one_value=True)) or "").strip()
    except ValueError:
        return None
    if not rest or re.search(r"[\n;]", rest) or income_kind(rest) != "entrada":
        return None
    already = bool(_ALREADY_RE.search(rest)) or bool(re.search(r"\bme\s+\w+(?:ou|iu|ram)\b", rest))
    try:
        repeats = find_recurring(rest)
    except ValueError:
        return None
    if repeats:
        rest = repeats.rest
    # "vou receber 500 dia 30": a data está por vir, e o leitor de datas só olha para trás.
    if _WILL_RECEIVE_RE.search(rest) and (_take_dates(rest)[0] or _LATER_RE.search(rest)):
        return None
    rest = PAID_ME_RE.sub(" ", rest)
    date_hits, without_dates = _take_dates(rest)
    if date_hits > 1:
        return None
    try:
        parsed_date = parse_date_pt(rest, today)
    except ValueError:
        return None
    rest = without_dates

    tokens = rest.split()
    spelled_text = " ".join(tokens)
    if digit_goes_on_in_words(spelled_text):
        return None
    amount_cents = None
    description_tokens: list[str] = []
    index = 0
    while index < len(tokens):
        token = tokens[index].strip(_EDGE_CHARS.replace("$", ""))
        if token.lower() == "r$" and index + 1 < len(tokens):
            token = "R$" + tokens[index + 1].strip(_EDGE_CHARS)
            index += 1
        if _MONEY_RE.match(token):
            if index + 1 < len(tokens) and normalize(tokens[index + 1]) in {"reais", "real"}:
                index += 1
            if amount_cents is not None:
                return None  # dois valores: ambíguo
            try:
                amount_cents = parse_brl(token)
            except ValueError:
                return None
        else:
            description_tokens.append(tokens[index])
        index += 1
    if amount_cents is None:
        if not date_hits and has_spelled_day(spelled_text):
            return None
        spelled = _spelled_amount(spelled_text)
        if spelled is None:
            return None
        amount_cents, description_tokens = spelled
    if not amount_cents:
        return None

    # Tira o verbo e o meio ("no pix") de qualquer lugar; conectivos só das pontas,
    # como no parser de gastos ("venda de bolo" fica inteiro).
    kept: list[str] = []
    for token in description_tokens:
        word = normalize(token.strip(_EDGE_CHARS))
        if word in INCOME_VERBS or not word or token.lower() == "é":
            continue
        if word in _INCOME_METHODS:
            if kept and normalize(kept[-1]) in FILLERS:
                kept.pop()
            continue
        kept.append(token)
    description_tokens = kept
    edges = FILLERS | _INCOME_EDGES
    while description_tokens and normalize(description_tokens[0]) in edges:
        description_tokens.pop(0)
    while description_tokens and normalize(description_tokens[-1]) in edges:
        description_tokens.pop()
    description = " ".join(description_tokens).strip(_EDGE_CHARS + " ")
    income = ParsedIncome(
        description=description,
        amount_cents=amount_cents,
        received_date=parsed_date or today,
        date_said=parsed_date is not None,
    )
    if repeats:
        if parsed_date is None:
            income.received_date = _received_date(repeats, already, today)
            income.date_said = repeats.day is not None
        income.recurring_day = repeats.day or income.received_date.day
        income.day_source = "varia" if repeats.varies else "frase" if repeats.day else "padrao"
        income.recurring_span = repeats.span
    return income


# Entrada e gasto na mesma frase: onde um pedaço pode acabar. Vírgula ou ponto dentro de
# número não separa.
_CLAUSE_END_RE = re.compile(r"(?<!\d)[,.]|[,.](?!\d)|[;\n]|\s+e\s+", re.IGNORECASE)
# "20 do salário", "20 do que ganhei": diz de onde saiu o dinheiro, não que ele entrou.
_FROM_INCOME_RE = re.compile(
    r"\b(?:d[oa]|no|na|com|pro|pra|para|ao)\s+(?:(?:meu|minha|o|a)\s+)?"
    r"(?:sal[áa]rios?|que\s+(?:recebi|recebemos|ganhei|ganhamos))\b",
    re.IGNORECASE,
)

_LINK_RE = re.compile(
    r"(?:(?:mas|depois|a[íi]|tamb[ée]m)\s+)+(?=(?:gastei|paguei|comprei)\b)", re.IGNORECASE
)


@dataclass
class _Clause:
    start: int
    end: int
    # `None`: nenhum verbo ainda ("50 no mercado").
    kind: str | None
    has_value: bool


def parse_mixed(
    text: str, aliases: dict[str, str], today: date
) -> list[ParsedIncome | Draft] | None:
    """Entradas e gastos da mesma frase, na ordem. `None` se não for esse caso ou se ficar em
    dúvida; aí a frase segue o caminho de sempre.

    O pedaço que não deu para ler volta sem valor, para a pessoa completar: nada some."""
    if says_refund(text):
        return None
    clauses = _split_clauses(text, aliases, today)
    if clauses is None or len(clauses) < 2 or all(c.kind != "entrada" for c in clauses):
        return None
    said_date = _leading_date(text, aliases, today)
    if said_date and said_date[1]:
        return None  # data em dúvida para os dois tipos: não dá para marcar na entrada
    first_kind = clauses[0].kind or "gasto"
    parts: list[ParsedIncome | Draft] = []
    read = False
    for clause in clauses:
        piece = text[clause.start : clause.end]
        kind = clause.kind or "gasto"
        shared = said_date[0] if said_date and kind != first_kind else None
        if kind == "entrada":
            income = parse_income(re.sub(r"[\n;]", ",", piece), today)
            if income is None:
                said = " ".join(piece.split()).strip(_EDGE_CHARS + " ")
                income = ParsedIncome(said, 0, today)
            read = read or bool(income.amount_cents)
            if shared and not income.date_said:
                income.received_date, income.date_said = shared, True
                if income.day_source == "padrao":
                    income.recurring_day = shared.day
            income.segment, income.offset = piece, clause.start
            parts.append(income)
            continue
        # "e depois gastei 30": liga os pedaços, não é o que foi comprado.
        linked = _LINK_RE.match(piece)
        piece = " " * linked.end() + piece[linked.end() :] if linked else piece
        drafts = (
            parse_simple(piece, aliases, today)
            or parse_simple(piece, aliases, today, partly=True)
            or [_unread(piece, 0, aliases, today)]
        )
        for draft in drafts:
            read = read or bool(draft.amount_cents)
            span = draft.ongoing_span
            if span:
                span = (clause.start + span[0], clause.start + span[1])
            draft = replace(draft, offset=clause.start + draft.offset, ongoing_span=span)
            if shared and not draft.date_said:
                draft.purchase_date, draft.date_said = shared, True
            parts.append(draft)
    return parts if read else None


def _split_clauses(text: str, aliases: dict[str, str], today: date) -> list[_Clause] | None:
    """Os pedaços da frase, cada um de entrada ou de gasto; gastos seguidos ficam juntos.
    `None` se não der para saber o que algum deles é."""
    try:
        said = keep_last_said(expand_thousands(text, one_value=True))
    except ValueError:
        return None
    if said is None:
        return None
    said = _join_spoken_cents(said)  # as posições não mudam
    spelled = find_spelled(said)  # o "e" de "vinte e cinco" não separa
    atoms, at, before = [], 0, ""
    for cut in [*_CLAUSE_END_RE.finditer(said), None]:
        if cut and any(a.start < cut.end() and cut.start() < a.end for a in spelled):
            continue
        end = cut.start() if cut else len(said)
        piece = said[at:end]
        if piece.strip():
            atoms.append((at + len(piece) - len(piece.lstrip()), at + len(piece.rstrip()), before))
            before = ""
        if cut:
            at, before = cut.end(), before + cut.group()

    clauses: list[_Clause] = []
    held: int | None = None  # "ontem," solto, que é do pedaço seguinte
    for n, (start, end, joined_by) in enumerate(atoms):
        piece = said[start:end]
        found = income_kind(piece)
        if found == "duvida" or _FROM_INCOME_RE.search(piece):
            return None
        has_value = _amounts(piece) > 0
        strong = found == "entrada" and says_received(piece)
        kind = "entrada" if found else "gasto" if says_spent(piece) else None
        current = clauses[-1] if clauses else None
        if current and kind is None and not has_value and n + 1 < len(atoms):
            after = atoms[n + 1]
            date_only = _method_and_date(piece, aliases, today)
            if date_only and date_only[1] and after[2].strip() == ",":
                if says_received(said[after[0] : after[1]]) or says_spent(
                    said[after[0] : after[1]]
                ):
                    held = start
                    continue
        if held is not None:
            start, held = held, None
        joined_by_e = "e" in joined_by.lower().split()
        if current is None:
            clauses.append(_Clause(start, end, kind, has_value))
        elif kind == "entrada" and not has_value and not strong:
            # "cai todo dia 5" continua a entrada; depois de um gasto, "o meu caiu" é dúvida.
            if current.kind != "entrada":
                return None
            current.end = end
        elif kind == "entrada":
            if current.kind is None and current.has_value and not has_value:
                return None  # "3000, recebi do cliente": o 3000 não pode virar gasto
            waiting = current.kind == "entrada" and not joined_by_e  # "recebi hoje, ganhei 100"
            if not current.has_value and (current.kind is None or waiting):
                current.end, current.kind, current.has_value = end, kind, has_value
            else:
                clauses.append(_Clause(start, end, kind, has_value))
        elif kind == "gasto":
            if current.kind == "entrada":
                clauses.append(_Clause(start, end, kind, has_value))
            else:
                current.end, current.kind = end, kind
                current.has_value = current.has_value or has_value
        else:
            if current.kind == "entrada" and has_value:
                # "3000 de salário e 200 do cliente": entrada ou gasto? Não chuta.
                if current.has_value or joined_by_e:
                    return None
            current.end = end
            current.has_value = current.has_value or has_value
    return clauses


def _leading_date(text: str, aliases: dict[str, str], today: date) -> tuple[date, bool] | None:
    """A data dita antes de tudo ("ontem recebi ... e gastei ...") e se está em dúvida."""
    words = list(re.finditer(r"\S+", text))[:6]
    found = None
    for word in words:
        said = _method_and_date(text[: word.end()], aliases, today)
        if said and said[0] is None and said[1]:
            found = (said[1], said[2])
    return found
