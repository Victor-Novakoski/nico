"""Valor por extenso em pt-BR ("doze e cinquenta") -> centavos inteiros (decisão 002).

Lógica pura, só stdlib. Lançar valor errado é pior que não lançar: na dúvida, recusa,
e a pessoa preenche no formulário.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import NamedTuple

_UNITS = {
    "um": 1,
    "uma": 1,
    "dois": 2,
    "duas": 2,
    "tres": 3,
    "quatro": 4,
    "cinco": 5,
    "seis": 6,
    "sete": 7,
    "oito": 8,
    "nove": 9,
}
_TEENS = {
    "dez": 10,
    "onze": 11,
    "doze": 12,
    "treze": 13,
    "quatorze": 14,
    "catorze": 14,
    "quinze": 15,
    "dezesseis": 16,
    "dezasseis": 16,
    "dezessete": 17,
    "dezassete": 17,
    "dezoito": 18,
    "dezenove": 19,
    "dezanove": 19,
}
_TENS = {
    "vinte": 20,
    "trinta": 30,
    "quarenta": 40,
    "cinquenta": 50,
    "sessenta": 60,
    "setenta": 70,
    "oitenta": 80,
    "noventa": 90,
}
_HUNDREDS = {
    "cento": 100,
    "duzentos": 200,
    "duzentas": 200,
    "trezentos": 300,
    "trezentas": 300,
    "quatrocentos": 400,
    "quatrocentas": 400,
    "quinhentos": 500,
    "quinhentas": 500,
    "seiscentos": 600,
    "seiscentas": 600,
    "setecentos": 700,
    "setecentas": 700,
    "oitocentos": 800,
    "oitocentas": 800,
    "novecentos": 900,
    "novecentas": 900,
}
# Palavras de número que não sabemos ler: entram na sequência e a invalidam, para que
# "dois milhões e quinhentos reais" nunca vire 500.
_UNREADABLE = {"zero", "meio", "meia", "milhao", "milhoes", "bilhao", "bilhoes"}
_NUMBER_WORDS = {*_UNITS, *_TEENS, *_TENS, *_HUNDREDS, "cem", "mil"} | _UNREADABLE
_REAIS = {"real", "reais"}
_CENTAVOS = {"centavo", "centavos"}

_PREPOSITIONS = {"de", "do", "da", "no", "na", "nos", "nas", "em", "com", "pelo", "pela"} | {
    "pra",
    "para",
}
_MONTHS = {
    "janeiro",
    "fevereiro",
    "marco",
    "abril",
    "maio",
    "junho",
    "julho",
    "agosto",
    "setembro",
    "outubro",
    "novembro",
    "dezembro",
}

# "doze reais e pouco": o valor é outro, maior.
_VAGUE = {"pouco", "poucos", "tanto", "tantos", "alguma", "quebrados"}

# Número em algarismos ou palavra (com acento composto ou decomposto).
_TOKEN_RE = re.compile(r"\d+(?:[.,]\d+)*|(?:[^\W\d_]|[\u0300-\u036f])+")


@dataclass(frozen=True)
class SpelledAmount:
    cents: int
    start: int
    end: int


@dataclass(frozen=True)
class SpelledTimes:
    count: int
    start: int
    end: int


class _Token(NamedTuple):
    word: str  # sem acento e em minúsculas
    kind: str  # "num", "digit", "money", "e" ou "other"
    start: int
    end: int


def _fold(word: str) -> str:
    decomposed = unicodedata.normalize("NFD", word.lower())
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def _tokens(text: str) -> list[_Token]:
    tokens = []
    for match in _TOKEN_RE.finditer(text):
        raw = match.group()
        word = _fold(raw)
        if raw[0].isdigit():
            kind = "digit"
        elif raw.lower() == "e":  # "é" não liga números
            kind = "e"
        elif word in _NUMBER_WORDS:
            kind = "num"
        elif word in _REAIS | _CENTAVOS:
            kind = "money"
        else:
            kind = "other"
        tokens.append(_Token(word, kind, match.start(), match.end()))
    return tokens


def _below_100(words: list[str]) -> int | None:
    if len(words) == 1:
        return _UNITS.get(words[0]) or _TEENS.get(words[0]) or _TENS.get(words[0])
    if len(words) == 3 and words[1] == "e" and words[0] in _TENS and words[2] in _UNITS:
        return _TENS[words[0]] + _UNITS[words[2]]
    return None


def _below_1000(words: list[str]) -> int | None:
    if words == ["cem"]:
        return 100
    if words and words[0] in _HUNDREDS:
        if len(words) == 1:
            return None if words[0] == "cento" else _HUNDREDS[words[0]]
        rest = _below_100(words[2:]) if words[1] == "e" else None
        return None if rest is None else _HUNDREDS[words[0]] + rest
    return _below_100(words)


def _integer(words: list[str]) -> int | None:
    """Inteiro de 1 a 999.999 na gramática normal, ou `None`."""
    if "mil" not in words:
        return _below_1000(words)
    at = words.index("mil")
    thousands = 1
    if at:
        thousands = _below_1000(words[:at])
        if thousands is None or thousands < 2:
            return None
    tail = words[at + 1 :]
    if not tail:
        return thousands * 1000
    with_e = tail[0] == "e"
    rest = _below_1000(tail[1:] if with_e else tail)
    if rest is None:
        return None
    # "mil e quinhentos" e "mil duzentos e cinquenta"; nunca "mil cinquenta".
    if with_e and not (rest < 100 or rest % 100 == 0):
        return None
    if not with_e and rest < 100:
        return None
    return thousands * 1000 + rest


def _joins(reais: int, cents: int) -> bool:
    """Os dois números poderiam ser um inteiro só ("cem e cinquenta" = 150?)."""
    if reais >= 100 and reais % 100 == 0:
        return True
    return reais % 100 >= 20 and reais % 10 == 0 and cents < 10


def _without_currency(words: list[str], said_centavos: bool) -> int | None:
    """Reais e centavos sem a palavra "reais": "doze e cinquenta"."""
    found = []
    for at, word in enumerate(words):
        if word != "e":
            continue
        reais, cents = _integer(words[:at]), _below_100(words[at + 1 :])
        if reais is None or cents is None or _joins(reais, cents):
            continue
        if cents >= 10 or said_centavos:
            found.append(reais * 100 + cents)
    return found[0] if len(found) == 1 else None


def _cents(words: list[str]) -> int | None:
    """Centavos que a sequência inteira diz, ou `None`."""
    currency = [i for i, w in enumerate(words) if w in _REAIS]
    if len(currency) > 1:
        return None
    said_centavos = bool(words) and words[-1] in _CENTAVOS
    if said_centavos:
        words = words[:-1]
    if currency:
        at = currency[0]
        reais, tail = _integer(words[:at]), words[at + 1 :]
        if reais is None:
            return None
        if not tail:
            return None if said_centavos else reais * 100
        cents = _below_100(tail[1:]) if tail[0] == "e" else None
        if cents is None or (cents < 10 and not said_centavos):
            return None
        return reais * 100 + cents
    if said_centavos:
        only_cents = _below_100(words)
        return only_cents if only_cents is not None else _without_currency(words, True)
    whole = _integer(words)
    return whole * 100 if whole is not None else _without_currency(words, False)


def parse_spelled(text: str) -> int:
    """O texto inteiro é o valor ("doze e cinquenta" -> 1250); senão `ValueError`."""
    words = []
    for piece in text.split():
        tokens = _tokens(piece)
        if len(tokens) != 1 or tokens[0].end - tokens[0].start != len(piece):
            raise ValueError(f"valor por extenso inválido: {text!r}")
        words.append("é" if piece.lower() == "é" else tokens[0].word)
    cents = _cents(words)
    if cents is None:
        raise ValueError(f"valor por extenso inválido: {text!r}")
    return cents


def _linked(text: str, left: _Token, right: _Token, rest: list[_Token]) -> bool:
    """Os dois tokens vizinhos fazem parte da mesma sequência de valor?"""
    gap = text[left.end : right.start]
    if "\n" in gap or ";" in gap:
        return False
    # Algarismo só se junta ao extenso por "e" ("12 e cinquenta") ou em "15 reais".
    if "digit" in (left.kind, right.kind) and "e" not in (left.kind, right.kind):
        return left.kind == "digit" and right.kind == "money"
    # "doze reais, dois cafés" são duas coisas; "doze reais, cinquenta centavos", não.
    if gap.strip() and left.kind == "money" and right.kind != "e":
        return any(t.word in _CENTAVOS for t in rest)
    return True


def _runs(text: str, tokens: list[_Token]) -> list[tuple[int, int]]:
    """Sequências mais longas de número, como índices `(primeiro, último)` inclusive."""
    runs = []
    i = 0
    while i < len(tokens):
        if tokens[i].kind not in ("num", "digit"):
            i += 1
            continue
        last = i
        while (
            last + 1 < len(tokens)
            and tokens[last + 1].kind != "other"
            and _linked(text, tokens[last], tokens[last + 1], tokens[last + 1 : last + 6])
        ):
            last += 1
        end = last
        while tokens[end].kind == "e":
            end -= 1
        runs.append((i, end))
        i = last + 1
    return runs


def _followed_well(text: str, tokens: list[_Token], last: int) -> bool:
    """Depois do número vem preposição, pontuação ou o fim do texto."""
    end = tokens[last].end
    if last + 1 == len(tokens):
        return text[end : end + 1] != "-"
    following = tokens[last + 1]
    gap = text[end : following.start]
    if gap == "-":  # "mil-folhas"
        return False
    return bool(gap.strip()) or "\n" in gap or following.word in _PREPOSITIONS


def _never_amount(tokens: list[_Token], first: int, last: int) -> bool:
    """Dia do mês, número de vezes, hora, ou valor incerto."""
    before = [t.word for t in tokens[max(first - 2, 0) : first]]
    if before[-1:] == ["dia"]:
        return True
    # "dois ou três reais": não dá para saber qual.
    if before[-1:] == ["ou"] and len(before) == 2 and tokens[first - 2].kind != "other":
        return True
    # "às doze e quinze" é hora.
    if before[-1:] == ["as"] and all(t.kind != "money" for t in tokens[first : last + 1]):
        return True
    following = [t.word for t in tokens[last + 1 : last + 3]]
    if following[:1] in (["vezes"], ["x"]):
        return True
    if following[:1] == ["e"] and following[1:] and following[1] in _VAGUE:
        return True
    return len(following) == 2 and following[0] == "de" and following[1] in _MONTHS


def find_spelled(text: str) -> list[SpelledAmount]:
    """Valores por extenso dentro da frase, sempre a sequência inteira ou nada."""
    tokens = _tokens(text)
    found = []
    for first, last in _runs(text, tokens):
        run = tokens[first : last + 1]
        if any(t.kind == "digit" for t in run):
            continue
        # Vírgula ou ponto no meio ("mil, duzentos reais") deixa a sequência em dúvida.
        if any(text[a.end : b.start].strip() for a, b in zip(run, run[1:], strict=False)):
            continue
        words = [t.word for t in run]
        if words in (["um"], ["uma"]) or _never_amount(tokens, first, last):
            continue
        cents = _cents(words)
        has_currency = any(t.kind == "money" for t in run)
        if cents is None or not (has_currency or _followed_well(text, tokens, last)):
            continue
        found.append(SpelledAmount(cents, run[0].start, run[-1].end))
    return found


def find_spelled_times(text: str, need_em: bool = True) -> list[SpelledTimes]:
    """ "em três vezes": de 1 a 99, com "em" antes (a não ser que `need_em` seja falso).
    O trecho não inclui o "em"."""
    tokens = _tokens(text)
    found = []
    for first, last in _runs(text, tokens):
        if last + 1 >= len(tokens) or tokens[last + 1].word != "vezes":
            continue
        has_em = first > 0 and tokens[first - 1].word == "em"
        if need_em and not has_em:
            continue
        span = tokens[first - 1 if has_em else first : last + 2]
        if any(text[a.end : b.start].strip() for a, b in zip(span, span[1:], strict=False)):
            continue
        count = _below_100([t.word for t in tokens[first : last + 1]])
        if count is not None:
            found.append(SpelledTimes(count, tokens[first].start, tokens[last + 1].end))
    return found


def has_spelled_day(text: str) -> bool:
    """ "dia dez": um dia do mês que o leitor de datas não entende."""
    tokens = _tokens(text)
    return any(
        a.word == "dia" and b.kind == "num" for a, b in zip(tokens, tokens[1:], strict=False)
    )


def _joined_digits(text: str, order: tuple[str, str, str]) -> list[_Token]:
    """Algarismos ligados por "e" a um número por extenso, na ordem pedida."""
    tokens = _tokens(text)
    found = []
    for first, last in _runs(text, tokens):
        run = [t for t in tokens[first : last + 1] if t.kind != "money"]
        for trio in zip(run, run[1:], run[2:], strict=False):
            if tuple(t.kind for t in trio) == order:
                found.extend(t for t in trio if t.kind == "digit")
    return found


def digit_goes_on_in_words(text: str) -> bool:
    """ "12 e cinquenta" ou "doze e 50": o algarismo é só um pedaço do valor."""
    orders = (("digit", "e", "num"), ("num", "e", "digit"))
    return any(_joined_digits(text, order) for order in orders)


def hide_digits_joined_to_words(text: str) -> str:
    """Troca por "#" o algarismo de "12 e cinquenta" e "doze reais e 50": sozinho, ele
    não é o valor que a frase diz."""
    joined = _joined_digits(text, ("digit", "e", "num")) + _joined_digits(
        text, ("num", "e", "digit")
    )
    for token in joined:
        size = token.end - token.start
        text = text[: token.start] + "#" * size + text[token.end :]
    return text
