"""Sua parte dos gastos de um mês: base da sobra (decisão 012) e do resumo do mês.

Soma três coisas, sempre a parte da pessoa pelos pesos de cada divisão:
- parcelas das faturas cuja competência é o mês (inclusive compra de grupo no cartão de outro);
- compras à vista (débito, Pix e dinheiro) com data no mês;
- contas fixas do mês ainda a pagar. Conta paga já vira compra e entra pelas duas somas acima,
  então nunca conta duas vezes.

Gasto pessoal de outra pessoa, visível só por `show_expenses = 'todos'`, é leitura e não entra.
Dinheiro sempre em centavos inteiros.
"""

from datetime import date
from uuid import UUID

import psycopg

from nico import billing, scope
from nico.bills import TO_PAY
from nico.routes.bill_payments import _month_items, _payment_shares

# A compra tem de ser legível pela pessoa e, se pessoal, dela (como em routes/month.py).
_MINE = (
    f"{scope.READABLE_PURCHASE} and (p.group_id is not null"
    " or p.created_by_person_id = %(me)s or m.owner_person_id = %(me)s)"
)


def _part(
    rows: list[tuple], shares: dict[UUID, dict[str, int]], me: UUID, amount_index: int, pid_index=0
) -> int:
    total = 0
    for row in rows:
        weights = shares.get(row[pid_index])
        if weights:
            total += billing.split_by_shares(row[amount_index], weights).get(str(me), 0)
    return total


def _shares_of(conn: psycopg.Connection, purchase_ids: list[UUID]) -> dict[UUID, dict[str, int]]:
    result: dict[UUID, dict[str, int]] = {}
    for purchase_id, person_id, weight in conn.execute(
        "select purchase_id, person_id, weight from purchase_share where purchase_id = any(%s)",
        (purchase_ids,),
    ):
        result.setdefault(purchase_id, {})[str(person_id)] = weight
    return result


def my_spending(
    conn: psycopg.Connection, person_id: UUID | str, year: int, month: int
) -> tuple[int, bool]:
    """(centavos, estimado): a parte da pessoa nos gastos do mês.

    `estimado` é verdadeiro se alguma conta "varia" a pagar entrou por estimativa; sem histórico
    ela conta 0 e também marca estimado.
    """
    me = UUID(str(person_id))
    start = date(year, month, 1)
    end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    params = {"me": me, "year": year, "month": month, "start": start, "end": end}

    installments = conn.execute(
        "select p.id, i.amount_cents from installment i"
        " join invoice inv on inv.id = i.invoice_id"
        " join purchase p on p.id = i.purchase_id"
        " join payment_method m on m.id = p.payment_method_id"
        " where inv.year = %(year)s and inv.month = %(month)s"
        f" and {_MINE}",  # noqa: S608
        params,
    ).fetchall()
    cash = conn.execute(
        "select p.id, p.total_cents from purchase p"
        " join payment_method m on m.id = p.payment_method_id"
        " where m.kind <> 'credito' and p.purchase_date >= %(start)s"
        f" and p.purchase_date < %(end)s and {_MINE}",  # noqa: S608
        params,
    ).fetchall()
    shares = _shares_of(conn, list({r[0] for r in installments + cash}))
    cents = _part(installments, shares, me, 1) + _part(cash, shares, me, 1)

    estimated = False
    for bill in _month_items(conn, me, year, month):
        if bill["status"] != TO_PAY:
            continue
        estimated = estimated or bill["estimated"]
        weights = _payment_shares(conn, {"id": bill["bill_id"], "group_id": bill["group_id"]})
        if not weights and bill["group_id"] is None:
            weights = {me: 1}  # conta pessoal sem divisão é toda da pessoa
        if me in weights:
            parts = billing.split_by_shares(
                bill["amount_cents"] or 0, {str(p): w for p, w in weights.items()}
            )
            cents += parts[str(me)]
    return cents, estimated
