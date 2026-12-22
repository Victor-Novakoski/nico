"""Validação única do e-mail de login (decisão 015). Não tenta saber se o e-mail existe."""

import unicodedata

MAX_EMAIL = 254
INVALID_EMAIL = "E-mail inválido"


def normalize_email(value: str) -> str | None:
    """E-mail aparado e em minúsculas, ou None se o formato não serve."""
    email = value.strip().lower()
    if len(email) > MAX_EMAIL or email.count("@") != 1:
        return None
    # "C": controle, surrogate e afins; "Z": espaços.
    if any(unicodedata.category(ch)[0] in "CZ" for ch in email):
        return None
    local, domain = email.split("@")
    if not local or "." not in domain or domain.startswith(".") or domain.endswith("."):
        return None
    return email
