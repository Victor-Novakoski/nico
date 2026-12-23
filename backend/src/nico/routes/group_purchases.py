"""Gastos de um grupo num mês, com quem pagou (decisão 013).

Quem não é membro recebe 404. O meio de pagamento é do espaço pessoal de quem pagou: a resposta
traz só o dono (`paid_by`), nunca o id nem o nome do meio.
"""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel

from nico.auth import CurrentUser, current_user
from nico.db import Conn
from nico.routes.groups import _my_role

router = APIRouter(prefix="/api/groups")

User = Annotated[CurrentUser, Depends(current_user)]


class PersonRef(BaseModel):
    person_id: UUID
    name: str


class ShareOut(PersonRef):
    weight: int


class GroupPurchaseOut(BaseModel):
    id: UUID
    description: str
    purchase_date: date
    total_cents: int
    installments: int
    first_installment: int
    status: str
    paid_by: PersonRef
    shares: list[ShareOut]


@router.get("/{group_id}/purchases/{year}/{month}")
def group_purchases(
    group_id: UUID,
    year: Annotated[int, Path(ge=2000, le=2100)],
    month: Annotated[int, Path(ge=1, le=12)],
    conn: Conn,
    user: User,
) -> list[GroupPurchaseOut]:
    _my_role(conn, group_id, user.person_id)
    start = date(year, month, 1)
    end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    rows = conn.execute(
        "select p.id, p.description, p.purchase_date, p.total_cents, p.installments, p.status,"
        " p.first_installment, o.id, o.name,"
        " coalesce((select json_agg(json_build_object('person_id', sp.id, 'name', sp.name,"
        " 'weight', s.weight) order by lower(sp.name), sp.name, sp.id)"
        " from purchase_share s join person sp on sp.id = s.person_id"
        " where s.purchase_id = p.id), '[]'::json)"
        " from purchase p join payment_method m on m.id = p.payment_method_id"
        " join person o on o.id = m.owner_person_id"
        " where p.group_id = %s and p.purchase_date >= %s and p.purchase_date < %s"
        " order by p.purchase_date desc, p.created_at desc, p.id",
        (group_id, start, end),
    ).fetchall()
    return [
        GroupPurchaseOut(
            id=r[0],
            description=r[1],
            purchase_date=r[2],
            total_cents=r[3],
            installments=r[4],
            status=r[5],
            first_installment=r[6],
            paid_by=PersonRef(person_id=r[7], name=r[8]),
            shares=[ShareOut(**s) for s in r[9]],
        )
        for r in rows
    ]
