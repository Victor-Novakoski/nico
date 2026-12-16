"""Contas fixas do mês e marcar como paga (decisão 012).

Ver o mês não grava nada: as contas são calculadas na hora por `bills.month_bills`. Marcar como
paga cria uma compra comum (conferida, no meio da conta, com a divisão da conta) e o vínculo em
`bill_payment`, na mesma transação. O valor mostrado de um mês pago é o da compra, que pode ter
sido editada depois. Desmarcar apaga a compra (o vínculo vai junto, por cascade).
"""

from datetime import date
from typing import Annotated, Any
from uuid import UUID, uuid4

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Path, Response
from pydantic import BaseModel, ConfigDict

from nico import bills as bills_core
from nico import dates, purchases, scope
from nico.auth import CurrentUser, current_user
from nico.db import Conn
from nico.routes.bills import FIELDS, Cents, _not_found, _readable

router = APIRouter(prefix="/api/bills")

User = Annotated[CurrentUser, Depends(current_user)]

# Na URL o número chega como texto, então aqui não pode ser StrictInt.
Year = Annotated[int, Path(ge=2000, le=2100)]
Month = Annotated[int, Path(ge=1, le=12)]

_KEYS = FIELDS.replace(" ", "").split(",")


class PaymentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    amount_cents: Cents
    paid_on: date | None = None


def _can_edit(row: dict[str, Any], owner: UUID, me: UUID) -> bool:
    """Regra do `patch_bill`: pessoal, quem cadastrou; de grupo, ele ou o dono do meio."""
    if row["group_id"] is None:
        return row["created_by_person_id"] == me
    return me in (row["created_by_person_id"], owner)


def _month_items(
    conn: psycopg.Connection, me: UUID, year: int, month: int, only: UUID | None = None
) -> list[dict[str, Any]]:
    rows = conn.execute(
        f"select {', '.join('b.' + k for k in _KEYS)}, pm.owner_person_id"  # noqa: S608
        " from recurring_bill b join payment_method pm on pm.id = b.payment_method_id"
        f" where {_readable()} and (%(only)s::uuid is null or b.id = %(only)s::uuid)",
        {"me": me, "only": only},
    ).fetchall()
    bills = {r[0]: dict(zip(_KEYS, r[:-1], strict=True)) | {"owner": r[-1]} for r in rows}
    payments = conn.execute(
        "select bp.bill_id, bp.year, bp.month, bp.purchase_id, p.total_cents"
        " from bill_payment bp join purchase p on p.id = bp.purchase_id"
        " where bp.bill_id = any(%s)",
        (list(bills),),
    ).fetchall()
    purchase_of = {(str(b), y, m): pid for b, y, m, pid, _ in payments}
    core_payments = [bills_core.Payment(str(b), y, m, cents) for b, y, m, _, cents in payments]
    core_bills = [
        bills_core.Bill(
            id=str(b["id"]),
            name=b["name"],
            due_day=b["due_day"],
            amount_cents=b["amount_cents"],
            method_id=str(b["payment_method_id"]),
            installments_total=b["installments_total"],
            start_year=b["start_year"],
            start_month=b["start_month"],
            # Conta encerrada continua no mês em que foi paga, e só nele.
            active=b["active"] or (str(b["id"]), year, month) in purchase_of,
        )
        for b in bills.values()
    ]
    items = []
    for item in bills_core.month_bills(core_bills, core_payments, year, month):
        bill = bills[UUID(item.bill_id)]
        items.append(
            {
                "bill_id": bill["id"],
                "name": item.name,
                "due_date": item.due_date,
                "status": item.status,
                "amount_cents": item.amount_cents,
                "estimated": item.estimated,
                "installment_number": item.installment_number,
                "installment_total": item.installment_total,
                "payment_method_id": bill["payment_method_id"],
                "group_id": bill["group_id"],
                "purchase_id": purchase_of.get((item.bill_id, year, month)),
                "can_edit": _can_edit(bill, bill["owner"], me),
            }
        )
    return items


def _locked_bill(conn: psycopg.Connection, bill_id: UUID, me: UUID) -> dict[str, Any]:
    """Trava a linha da conta e confere a permissão de alterar; senão, 404."""
    row = conn.execute(
        f"select {', '.join('b.' + k for k in _KEYS)}, pm.owner_person_id"  # noqa: S608
        " from recurring_bill b join payment_method pm on pm.id = b.payment_method_id"
        f" where b.id = %(id)s and {_readable()} for update of b",
        {"id": bill_id, "me": me},
    ).fetchone()
    if row is None:
        raise _not_found()
    bill = dict(zip(_KEYS, row[:-1], strict=True))
    if not _can_edit(bill, row[-1], me):
        raise _not_found()
    return bill


def _payment_shares(conn: psycopg.Connection, bill: dict[str, Any]) -> dict[UUID, int]:
    shares = dict(
        conn.execute(
            "select person_id, weight from recurring_bill_share where bill_id = %s",
            (bill["id"],),
        ).fetchall()
    )
    if bill["group_id"] is None:
        return shares
    members = scope.group_members(conn, bill["group_id"])
    shares = {p: w for p, w in shares.items() if p in members}
    return shares or dict.fromkeys(members, 1)


def _lock_and_check_member(conn: psycopg.Connection, bill: dict[str, Any], me: UUID) -> None:
    """Conta de grupo: trava o grupo e recusa (404) quem já não é membro."""
    if bill["group_id"] is None:
        return
    scope.lock_group(conn, bill["group_id"])
    if me not in scope.group_members(conn, bill["group_id"]):
        raise _not_found()


@router.get("/month/{year}/{month}")
def get_month(year: Year, month: Month, conn: Conn, user: User) -> list[dict]:
    return _month_items(conn, UUID(user.person_id), year, month)


@router.put("/{bill_id}/payments/{year}/{month}")
def mark_paid(
    bill_id: UUID,
    year: Year,
    month: Month,
    body: PaymentIn,
    response: Response,
    conn: Conn,
    user: User,
) -> dict:
    me = UUID(user.person_id)
    bill = _locked_bill(conn, bill_id, me)
    _lock_and_check_member(conn, bill, me)
    existing = conn.execute(
        "select 1 from bill_payment where bill_id = %s and year = %s and month = %s",
        (bill_id, year, month),
    ).fetchone()
    if existing is None:
        if not bill["active"]:
            raise HTTPException(status_code=409, detail="Conta fixa encerrada")
        if bill["installments_total"] is not None and (
            bills_core.installment_of(
                bill["start_year"],
                bill["start_month"],
                bill["installments_total"],
                year,
                month,
            )
            is None
        ):
            raise HTTPException(status_code=422, detail="Mês fora das parcelas da conta")
        purchase_id = purchases.create_purchase(
            conn,
            id=uuid4(),
            payment_method_id=bill["payment_method_id"],
            description=bill["name"],
            total_cents=body.amount_cents,
            purchase_date=body.paid_on or dates.today_sp(),
            installments=1,
            created_by_person_id=me,
            shares=_payment_shares(conn, bill),
            status="conferido",
            group_id=bill["group_id"],
        )
        conn.execute(
            "insert into bill_payment (bill_id, year, month, purchase_id, amount_cents)"
            " values (%s, %s, %s, %s, %s)",
            (bill_id, year, month, purchase_id, body.amount_cents),
        )
        response.status_code = 201
    items = _month_items(conn, me, year, month, only=bill_id)
    if not items:  # pagamento antigo de um mês que a edição da conta tirou das parcelas
        raise HTTPException(status_code=422, detail="Mês fora das parcelas da conta")
    return items[0]


@router.delete("/{bill_id}/payments/{year}/{month}", status_code=204)
def unmark_paid(bill_id: UUID, year: Year, month: Month, conn: Conn, user: User) -> Response:
    me = UUID(user.person_id)
    _lock_and_check_member(conn, _locked_bill(conn, bill_id, me), me)
    row = conn.execute(
        "select purchase_id from bill_payment where bill_id = %s and year = %s and month = %s",
        (bill_id, year, month),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Pagamento não encontrado")
    conn.execute("delete from purchase where id = %s", (row[0],))
    return Response(status_code=204)
