"""Gastos à vista (débito, Pix e dinheiro) de um mês, com total por pessoa (decisão 010)."""

from datetime import date
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path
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


def _month_bounds(year: int, month: int) -> tuple[date, date]:
    """Primeiro dia do mês e primeiro dia do mês seguinte."""
    start = date(year, month, 1)
    end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    return start, end


@router.get("/{year}/{month}/cash")
def cash_month(
    year: Annotated[int, Path(ge=2000, le=2100)],
    month: Annotated[int, Path(ge=1, le=12)],
    conn: Conn,
    user: User,
) -> CashOut:
    start, end = _month_bounds(year, month)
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
    """O mês inteiro de quem pede: total (igual ao do `my_spending`), origens, cartões e contas.

    `bought_later` lista, sem somar no mês, o comprado nele cuja 1ª parcela vence depois.
    """
    me = UUID(user.person_id)
    by_source, estimated = spending.spending_by_source(conn, me, year, month)

    today = dates.today_sp()
    cards = []
    for method_id, name, archived in conn.execute(
        "select id, name, archived_at is not null from payment_method"
        " where kind = 'credito' and owner_person_id = %s order by name, id",
        (me,),
    ).fetchall():
        invoice = _build(conn, method_id, _card(conn, method_id, user.person_id), year, month)
        if archived and not invoice.total_cents:
            continue  # cartão arquivado só aparece no mês em que ainda tem fatura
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

    start, end = _month_bounds(year, month)
    bought_later = [
        {
            "payment_method_id": r[0],
            "name": r[1],
            "year": r[2],
            "month": r[3],
            "due_date": r[4],
            "count": r[5],
            "total_cents": r[6],
        }
        for r in conn.execute(
            "select m.id, m.name, inv.year, inv.month, inv.due_date, count(*),"
            " sum(p.total_cents)::bigint"
            " from purchase p join payment_method m on m.id = p.payment_method_id"
            " join lateral (select v.id from installment i join invoice v on v.id = i.invoice_id"
            " where i.purchase_id = p.id order by v.year, v.month limit 1) f on true"
            " join invoice inv on inv.id = f.id"
            " where m.kind = 'credito' and m.owner_person_id = %(me)s"
            " and p.purchase_date >= %(start)s and p.purchase_date < %(end)s"
            " and (inv.year, inv.month) > (%(year)s, %(month)s)"
            " group by m.id, inv.id order by inv.due_date, m.name, m.id",
            {"me": me, "start": start, "end": end, "year": year, "month": month},
        ).fetchall()
    ]

    items = _month_items(conn, me, year, month)
    income = income_month(year, month, conn, user)
    return {
        "year": year,
        "month": month,
        "total_cents": sum(by_source.values()),
        "estimated": estimated,
        "by_source": by_source,
        "cards": cards,
        "bought_later": bought_later,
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


@router.get("/{year}/{month}/categories")
def month_categories(
    year: Annotated[int, Path(ge=2000, le=2100)],
    month: Annotated[int, Path(ge=1, le=12)],
    conn: Conn,
    user: User,
    person_id: UUID | None = None,
) -> dict[str, Any]:
    """Para onde foi o dinheiro do mês (decisão 011), por categoria e subcategoria.

    Mesma competência e visibilidade do resumo: parcela conta no mês da fatura, à vista no mês
    da compra. Sem `person_id`, o valor cheio das compras que a pessoa vê; com ele, só a parte
    daquela pessoa. Contas fixas a pagar ainda não são compra e ficam de fora.
    """
    if person_id is not None and person_id not in scope.visible_people(conn, user.person_id):
        raise HTTPException(status_code=404, detail="Pessoa não encontrada")
    start, end = _month_bounds(year, month)
    params = {"me": UUID(user.person_id), "year": year, "month": month, "start": start, "end": end}
    select = "select p.id, {amount}, p.category_id, c.parent_id, c.name, pc.name"
    joins = (
        " join payment_method m on m.id = p.payment_method_id"
        " left join category c on c.id = p.category_id"
        " left join category pc on pc.id = c.parent_id"
    )
    rows = conn.execute(
        select.format(amount="i.amount_cents")
        + " from installment i join invoice inv on inv.id = i.invoice_id"
        " join purchase p on p.id = i.purchase_id"
        + joins
        + " where inv.year = %(year)s and inv.month = %(month)s"
        f" and {spending._MINE}",  # noqa: S608
        params,
    ).fetchall()
    rows += conn.execute(
        select.format(amount="p.total_cents")
        + " from purchase p"
        + joins
        + " where m.kind <> 'credito' and p.purchase_date >= %(start)s"
        f" and p.purchase_date < %(end)s and {spending._MINE}",  # noqa: S608
        params,
    ).fetchall()
    shares = spending._shares_of(conn, list({r[0] for r in rows}))

    total = uncategorized = 0
    roots: dict[UUID, dict[str, Any]] = {}
    for purchase_id, amount, cat_id, parent_id, cat_name, parent_name in rows:
        if person_id is not None:
            weights = shares.get(purchase_id)
            amount = (
                billing.split_by_shares(amount, weights).get(str(person_id), 0) if weights else 0
            )
        if amount == 0:
            continue
        total += amount
        if cat_id is None:
            uncategorized += amount
            continue
        root_id, root_name = (parent_id, parent_name) if parent_id else (cat_id, cat_name)
        root = roots.setdefault(
            root_id, {"id": root_id, "name": root_name, "total_cents": 0, "subs": {}}
        )
        root["total_cents"] += amount
        if parent_id:
            sub = root["subs"].setdefault(
                cat_id, {"id": cat_id, "name": cat_name, "total_cents": 0}
            )
            sub["total_cents"] += amount

    def ordered(items) -> list[dict[str, Any]]:
        return sorted(items, key=lambda c: (-c["total_cents"], c["name"], str(c["id"])))

    categories = []
    for root in ordered(roots.values()):
        subs = ordered(root.pop("subs").values())
        categories.append({**root, "subcategories": subs})
    return {"total_cents": total, "categories": categories, "uncategorized_cents": uncategorized}
