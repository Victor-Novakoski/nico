"""Tira o prefixo de maquininha do nome da loja.

Lógica pura, só stdlib.
"""

import re

# Só no começo, um prefixo só. As formas com "*" vêm antes: "SumUp *Loja" perde o "*" junto.
_PREFIX_RE = re.compile(
    r"""
    (?: [a-z]{2,3}
      | sumup | stone | ton | pagseguro | pagbank | mercado\ ?pago | picpay
      | infinitepay | cielo | getnet | ifood
    ) \ ? \* \s*
    # Sem "*", só nomes que não se confundem com loja ("Stone Pub" fica).
    | (?: sumup | pagseguro | infinitepay ) \s+ (?= [^\s*] )
    """,
    re.IGNORECASE | re.VERBOSE,
)


def clean_merchant(description: str) -> str:
    """ "PAG*Padaria Sol" vira "Padaria Sol".

    O resultado é sempre um trecho contínuo do original (a tela o sublinha na frase).
    Se não sobrar letra nem número, devolve o original.
    """
    match = _PREFIX_RE.match(description)
    if match is None:
        return description
    rest = description[match.end() :]
    return rest if any(char.isalnum() for char in rest) else description
