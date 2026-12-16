"""Tetos para números vindos do corpo das requisições (acima disso, 422 em vez de 500)."""

MAX_CENTS = 100_000_000_000  # R$ 1 bilhão: total x peso x pessoas ainda cabe em bigint
MAX_INSTALLMENTS = 48  # parcelas por compra
MAX_BILL_INSTALLMENTS = 600  # parcelas de conta fixa (financiamento longo); igual à tela
MAX_WEIGHT = 1000  # peso de uma pessoa na divisão
MAX_SHARES = 50  # pessoas numa divisão
