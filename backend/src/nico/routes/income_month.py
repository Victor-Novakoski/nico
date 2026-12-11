"""Entradas do mês e a sobra, respeitando quem não compartilha a renda (decisões 012 e 013).

A renda de outra pessoa só aparece (o total do mês dela, nunca a lista de entradas) se ela tem
`group_member.show_income` em um grupo em comum com quem pede. O total de um grupo só aparece
se todos os membros com login, quem pede incluído, compartilham a renda naquele grupo: assim
nem o total deixa deduzir o valor de quem escondeu. Nenhuma flag ou valor da resposta depende
da renda de quem não compartilha.
"""

from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, Path

from nico import bills as bills_core
from nico import spending
from nico.auth import CurrentUser, current_user
from nico.db import Conn

router = APIRouter(prefix="/api/incomes")

User = Annotated[CurrentUser, Depends(current_user)]

# Na URL o número chega como texto, então aqui não pode ser StrictInt.
Year = Annotated[int, Path(ge=2000, le=2100)]
Month = Annotated[int, Path(ge=1, le=12)]


def _recurring(conn: psycopg.Connection, person: UUID, year: int, month: int) -> list[dict]:
    """Rendas fixas da pessoa no mês, pelas mesmas regras das contas fixas."""
    rows = conn.execute(
        "select id, name, day, amount_cents, active from recurring_income where person_id = %s",
        (person,),
    ).fetchall()
    receipts = conn.execute(
        "select id, recurring_income_id, year, month, amount_cents from income"
        " where recurring_income_id = any(%s)",
        ([r[0] for r in rows],),
    ).fetchall()
    income_of = {(str(rid), y, m): iid for iid, rid, y, m, _ in receipts}
    payments = [bills_core.Payment(str(rid), y, m, cents) for _, rid, y, m, cents in receipts]
    bills = [
        bills_core.Bill(
            id=str(rid),
            name=name,
            due_day=day,
            amount_cents=cents,
            method_id="",
            # Renda encerrada continua no mês em que foi recebida, e só nele.
            active=active or (str(rid), year, month) in income_of,
        )
        for rid, name, day, cents, active in rows
    ]
    return [
        {
            "recurring_income_id": UUID(item.bill_id),
            "name": item.name,
            "due_date": item.due_date,
            "status": "recebida" if item.status == bills_core.PAID else "a_receber",
            "amount_cents": item.amount_cents,
            "estimated": item.estimated,
            "income_id": income_of.get((item.bill_id, year, month)),
        }
        for item in bills_core.month_bills(bills, payments, year, month)
    ]


def _extras(conn: psycopg.Connection, person: UUID, year: int, month: int) -> list[dict]:
    rows = conn.execute(
        "select id, description, amount_cents, received_on, status from income"
        " where person_id = %(me)s and recurring_income_id is null"
        " and extract(year from received_on) = %(year)s"
        " and extract(month from received_on) = %(month)s"
        " order by received_on, description, id",
        {"me": person, "year": year, "month": month},
    ).fetchall()
    keys = ("id", "description", "amount_cents", "received_on", "status")
    return [dict(zip(keys, r, strict=True)) for r in rows]


def _totals(recurring: list[dict], extras: list[dict]) -> tuple[int, int, bool]:
    """(recebido, previsto, estimado) do mês; "varia" sem histórico conta 0 e marca estimado."""
    extra_cents = sum(e["amount_cents"] for e in extras)
    received = extra_cents + sum(r["amount_cents"] for r in recurring if r["status"] == "recebida")
    expected = extra_cents + sum(r["amount_cents"] or 0 for r in recurring)
    return received, expected, any(r["estimated"] for r in recurring)


def _expected_of(conn: psycopg.Connection, person: UUID, year: int, month: int) -> int:
    return _totals(_recurring(conn, person, year, month), _extras(conn, person, year, month))[1]


@router.get("/month/{year}/{month}")
def income_month(year: Year, month: Month, conn: Conn, user: User) -> dict[str, Any]:
    me = UUID(user.person_id)
    recurring = _recurring(conn, me, year, month)
    extras = _extras(conn, me, year, month)
    received, expected, income_estimated = _totals(recurring, extras)
    spent, spent_estimated = spending.my_spending(conn, me, year, month)

    cache: dict[UUID, int] = {me: expected}

    def expected_of(person: UUID) -> int:
        if person not in cache:
            cache[person] = _expected_of(conn, person, year, month)
        return cache[person]

    others = conn.execute(
        "select p.id, p.name, bool_or(theirs.show_income) from group_member mine"
        " join group_member theirs on theirs.group_id = mine.group_id"
        " join person p on p.id = theirs.person_id"
        " where mine.person_id = %s and theirs.person_id <> %s"
        " group by p.id, p.name order by p.name, p.id",
        (me, me),
    ).fetchall()
    people = [
        {
            "person_id": pid,
            "name": name,
            "shared": shared,
            "total_cents": expected_of(pid) if shared else None,
        }
        for pid, name, shared in others
    ]

    groups = []
    for gid, name in conn.execute(
        "select g.id, g.name from expense_group g join group_member gm on gm.group_id = g.id"
        " where gm.person_id = %s order by g.name, g.id",
        (me,),
    ).fetchall():
        # Só membros com login entram na conta; sem login (sem app_user) é ignorado.
        members = conn.execute(
            "select gm.person_id, gm.show_income from group_member gm"
            " where gm.group_id = %s and exists (select 1 from app_user u"
            " where u.person_id = gm.person_id)",
            (gid,),
        ).fetchall()
        everyone = bool(members) and all(shows for _, shows in members)
        groups.append(
            {
                "group_id": gid,
                "name": name,
                "total_cents": sum(expected_of(pid) for pid, _ in members) if everyone else None,
            }
        )

    return {
        "year": year,
        "month": month,
        "recurring": recurring,
        "extras": extras,
        "received_cents": received,
        "expected_cents": expected,
        "spending_cents": spent,
        "leftover_cents": expected - spent,
        "estimated": income_estimated or spent_estimated,
        "people": people,
        "groups": groups,
    }
