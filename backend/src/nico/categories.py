"""Sugere a categoria de um gasto pelo histórico de regras, sem IA (decisão 007).

Lógica pura, só stdlib.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime

from nico.aliases import normalize
from nico.rules import FILLERS

_MIN_WORD_LENGTH = 3


def words_for_rule(description: str) -> list[str]:
    """Palavras úteis da descrição, normalizadas, sem repetição, na ordem em que aparecem.

    Ficam de fora palavras de preenchimento, com menos de 3 letras e números puros.
    """
    words: list[str] = []
    for token in normalize(description).split():
        word = normalize(token)
        if len(word) < _MIN_WORD_LENGTH or word in FILLERS:
            continue
        if word.replace(",", "").replace(".", "").isdigit():
            continue
        if word not in words:
            words.append(word)
    return words


def suggest(description: str, rules: Mapping[str, tuple[str, datetime]]) -> str | None:
    """Id da categoria sugerida para a descrição, ou None se nenhuma regra serve.

    `rules` mapeia a palavra normalizada para (id da categoria, updated_at); é o
    formato que a tabela `category_rule` entrega. Se as palavras com regra apontam
    para a mesma categoria, ela vence. Se divergem, vale a regra com `updated_at`
    mais recente; em empate, a menor id, para o resultado ser determinístico.
    """
    matches = [rules[word] for word in words_for_rule(description) if word in rules]
    if not matches:
        return None
    latest = max(updated_at for _, updated_at in matches)
    return min(category_id for category_id, updated_at in matches if updated_at == latest)
