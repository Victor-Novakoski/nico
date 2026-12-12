"""Gastos à vista (débito, Pix e dinheiro) de um mês, com total por pessoa (decisão 010)."""

from datetime import date
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel

from nico import billing, dates, scope, spending
from nico import bills as bills_core
from nico.auth import CurrentUser, current_user
from nico.db import Conn
from nico.routes.bill_payments import _month_items
from nico.routes.income_month import income_month
from nico.routes.invoices import _build, _card

router = APIRouter(prefix="/api/months")

User = Annotated[CurrentUser, Depends(current_user)]


class CashItem(BaseModel):
    purchase_id: UUID
    description: str
    purchase_date: date
    amount_cents: int
    status: str
    payment_method_id: UUID
    shares: dict[str, int]


class CashOut(BaseModel):
    year: int
    month: int
    total_cents: int
    per_person: dict[str, int]
    pending_count: int
    items: list[CashItem]


@router.get("/{year}/{month}/cash")
def cash_month(
    year: Annotated[int, Path(ge=2000, le=2100)],
    month: Annotated[int, Path(ge=1, le=12)],
    conn: Conn,
    user: User,
) -> CashOut:
    start = date(year, month, 1)
    end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    # O total do mês é meu: gasto pessoal de outra pessoa, visível só por show_expenses='todos',
    # é leitura e não entra na soma.
    rows = conn.execute(
        "select p.id, p.description, p.purchase_date, p.total_cents, p.status, p.payment_method_id"
        " from purchase p join payment_method m on m.id = p.payment_method_id"
        " where m.kind <> 'credito' and p.purchase_date >= %(start)s"
        f" and p.purchase_date < %(end)s and {scope.READABLE_PURCHASE}"
        " and (p.group_id is not null or p.created_by_person_id = %(me)s"
        " or m.owner_person_id = %(me)s)"
        " order by p.purchase_date, p.description, p.id",
        {"start": start, "end": end, "me": user.person_id},
    ).fetchall()
    shares: dict[UUID, dict[str, int]] = {}
    for purchase_id, person_id, weight in conn.execute(
        "select purchase_id, person_id, weight from purchase_share where purchase_id = any(%s)",
        ([r[0] for r in rows],),
    ):
        shares.setdefault(purchase_id, {})[str(person_id)] = weight
    items = [
        CashItem(
            purchase_id=r[0],
            description=r[1],
            purchase_date=r[2],
            amount_cents=r[3],
            status=r[4],
            payment_method_id=r[5],
            shares=shares[r[0]],
        )
        for r in rows
    ]
    return CashOut(
        year=year,
        month=month,
        total_cents=sum(i.amount_cents for i in items),
        per_person=billing.person_totals((i.amount_cents, i.shares) for i in items),
        pending_count=sum(1 for i in items if i.status == "pendente"),
        items=items,
    )


@router.get("/{year}/{month}/summary")
def month_summary(
    year: Annotated[int, Path(ge=2000, le=2100)],
    month: Annotated[int, Path(ge=1, le=12)],
    conn: Conn,
    user: User,
) -> dict[str, Any]:
    """O mês inteiro de quem pede: total (igual ao do `my_spending`), origens, cartões e contas."""
    me = UUID(user.person_id)
    by_source, estimated = spending.spending_by_source(conn, me, year, month)

    today = dates.today_sp()
    cards = []
    for method_id, name in conn.execute(
        "select id, name from payment_method"
        " where kind = 'credito' and owner_person_id = %s order by name, id",
        (me,),
    ).fetchall():
        invoice = _build(conn, method_id, _card(conn, method_id, user.person_id), year, month)
        cards.append(
            {
                "payment_method_id": method_id,
                "name": name,
                "total_cents": invoice.total_cents,
                "closing_date": invoice.closing_date,
                "due_date": invoice.due_date,
                "status": "fechada" if today >= invoice.closing_date else "aberta",
            }
        )

    items = _month_items(conn, me, year, month)
    income = income_month(year, month, conn, user)
    return {
        "year": year,
        "month": month,
        "total_cents": sum(by_source.values()),
        "estimated": estimated,
        "by_source": by_source,
        "cards": cards,
        "bills": {
            "paid_count": sum(1 for b in items if b["status"] == bills_core.PAID),
            "count": len(items),
            "total_cents": sum(b["amount_cents"] or 0 for b in items),
        },
        "income": {
            k: income[k]
            for k in (
                "received_cents",
                "expected_cents",
                "leftover_cents",
                "estimated",
                "people",
                "groups",
            )
        },
    }
