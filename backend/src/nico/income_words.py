"""As palavras que dizem que a frase fala de dinheiro que entrou, e não de um gasto.

Lógica pura, só stdlib. Quem lê valor, data e descrição é `rules.parse_income`; aqui só se
decide o que a frase é, para um salário nunca virar gasto.
"""

from __future__ import annotations

import re
from typing import Literal

from nico.aliases import normalize

_EDGE_CHARS = ".,;:!?-_\"'()[]{}"

# Sozinhos já dizem que entrou.
_RECEIVED = {
    *("recebi", "recebo", "recebemos", "receberei", "recebido", "recebida"),
    *("ganhei", "ganho", "ganhamos"),
}
# "me pagaram 200", "a loja me pagou": sem o "me", quem pagou foi outra pessoa.
PAID_ME_RE = re.compile(
    r"\bme\s+(?:pag(?:ou|aram|am?)|deposit(?:ou|aram)|transferi(?:u|ram))\b", re.IGNORECASE
)
# "vou receber 500" é entrada; "taxa para receber a encomenda" não é.
_WILL = {"vou", "vamos", "irei", "a"}
# Dizem que entrou só se ninguém gastou: "comprei outro porque o meu caiu".
_CAME_IN = {"entrou", "entra", "caiu", "cai"}
_SALARY = {"salario", "salarios"}
_SPENT = {
    *("gastei", "gastamos", "gasto", "paguei", "pagamos", "pago", "pagar", "comprei"),
    *("compramos", "dei", "mandei", "transferi", "depositei", "adiantei"),
}
# "salário da empresa" é meu; "salário da Fulana" pode ser o que eu pago a ela.
_OF_WHOM = {"do", "da", "dos", "das", "pro", "pra", "para", "ao", "a"}
_MY_JOB = {
    *("mes", "ano", "dia", "empresa", "firma", "trabalho", "emprego", "servico", "loja"),
    *("prefeitura", "estado", "escola"),
}

# Verbos que somem da descrição de uma entrada.
INCOME_VERBS = _RECEIVED | _CAME_IN


def _words(text: str) -> list[str]:
    return [w for t in text.split() if (w := normalize(t.strip(_EDGE_CHARS)))]


def says_received(text: str) -> bool:
    """Tem um verbo que só quem recebe usa ("recebi", "ganhei", "me pagaram")."""
    return bool(set(_words(text)) & _RECEIVED or PAID_ME_RE.search(text))


def says_spent(text: str) -> bool:
    """Tem um verbo de quem gastou ou mandou dinheiro."""
    return bool(set(_words(text)) & _SPENT)


def income_kind(text: str) -> Literal["entrada", "duvida"] | None:
    """`None`: nada na frase fala de entrada. "duvida": fala, mas pode ser um gasto."""
    words = _words(text)
    said = set(words)
    pairs = list(zip(words, words[1:], strict=False))
    received = (
        said & _RECEIVED
        or PAID_ME_RE.search(text)
        or words[:1] == ["receber"]
        or any(a in _WILL and b == "receber" for a, b in pairs)
    )
    if received:
        return "duvida" if said & _SPENT else "entrada"
    if ("vai", "receber") in pairs:  # quem vai receber pode ser outra pessoa
        return "duvida"
    if not said & (_CAME_IN | _SALARY) or said & _SPENT:
        return None
    if not said & _CAME_IN and _of_someone(words):
        return "duvida"
    return "entrada"


def _of_someone(words: list[str]) -> bool:
    """O salário é de outra pessoa ("salário da Fulana"), ou não dá para saber."""
    if "meu" in words:
        return False
    after = words[next(i for i, w in enumerate(words) if w in _SALARY) + 1 :]
    return any(
        a in _OF_WHOM and b not in _MY_JOB and not b[:1].isdigit() and b != "r$"
        for a, b in zip(after, after[1:], strict=False)
    )
