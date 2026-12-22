"""Endereço de quem fez a requisição, para os limites de tentativas."""

import ipaddress

from fastapi import Request

from nico import config

UNKNOWN = "desconhecido"


def client_ip(request: Request) -> str:
    """IP do cliente, usado como chave dos limites.

    Na Vercel (`VERCEL=1`, posta pela plataforma) vem do `X-Forwarded-For`, que ela sobrescreve
    para o cliente não forjar (https://vercel.com/docs/headers/request-headers). Fora dali,
    cabeçalho nenhum vale: é o IP direto da conexão.

    IPv6 vira a rede /64, que costuma ser de um assinante só: senão bastaria trocar de endereço
    a cada tentativa.
    """
    direct = request.client.host if request.client else UNKNOWN
    if config.optional("VERCEL", "") != "1":
        return _key(direct) or direct
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return _key(forwarded) or _key(direct) or direct


def _key(text: str) -> str | None:
    """Forma única do endereço; None se o texto não for um IP."""
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return None
    if address.version == 4:
        return str(address)
    if address.ipv4_mapped:
        return str(address.ipv4_mapped)
    return str(ipaddress.ip_network((int(address), 64), strict=False))
