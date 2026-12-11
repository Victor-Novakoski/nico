"""Saldo do grupo e acertos entre membros (decisão 013).

Quem não é membro recebe 404. O saldo mostra só nome e valor; renda, usuário e gasto pessoal
nunca saem aqui. Conferências de saldo e de membros são feitas DEPOIS de travar a linha do
grupo (como em `leave_group`), para dois acertos ao mesmo tempo não passarem da dívida.
"""

from datetime import date
from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, StrictInt

from nico import groups
from nico.auth import CurrentUser, current_user
from nico.dates import today_sp
from nico.db import Conn
from nico.money import format_brl
from nico.routes.groups import _my_role, group_balances

router = APIRouter(prefix="/api/groups")

User = Annotated[CurrentUser, Depends(current_user)]
MAX_CENTS = 2**63 - 1  # cabe em bigint


class SettlementIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    to_person_id: UUID
    amount_cents: Annotated[StrictInt, Field(gt=0, le=MAX_CENTS)]
    paid_on: date | None = None
    from_person_id: UUID | None = None


class MemberBalanceOut(BaseModel):
    person_id: UUID
    name: str
    balance_cents: int


class TransferOut(BaseModel):
    from_person_id: UUID
    from_name: str
    to_person_id: UUID
    to_name: str
    amount_cents: int


class SettlementOut(TransferOut):
    id: UUID
    paid_on: date
    can_delete: bool


class BalanceOut(BaseModel):
    members: list[MemberBalanceOut]
    transfers: list[TransferOut]
    settlements: list[SettlementOut]


def _lock_group(conn: psycopg.Connection, group_id: UUID) -> None:
    conn.execute("select 1 from expense_group where id = %s for update", (group_id,))


def _member_ids(conn: psycopg.Connection, group_id: UUID) -> set[str]:
    rows = conn.execute("select person_id from group_member where group_id = %s", (group_id,))
    return {str(r[0]) for r in rows}


def _settlement_out(conn: psycopg.Connection, group_id: UUID, me: str) -> list[SettlementOut]:
    members = _member_ids(conn, group_id)
    rows = conn.execute(
        "select s.id, s.from_person_id, f.name, s.to_person_id, t.name, s.amount_cents,"
        " s.paid_on, s.created_by_person_id"
        " from settlement s join person f on f.id = s.from_person_id"
        " join person t on t.id = s.to_person_id where s.group_id = %s"
        " order by s.paid_on desc, s.created_at desc, s.id",
        (group_id,),
    ).fetchall()
    return [
        SettlementOut(
            id=r[0],
            from_person_id=r[1],
            from_name=r[2],
            to_person_id=r[3],
            to_name=r[4],
            amount_cents=r[5],
            paid_on=r[6],
            can_delete=str(r[7]) == me and str(r[1]) in members and str(r[3]) in members,
        )
        for r in rows
    ]


@router.get("/{group_id}/balance")
def get_balance(group_id: UUID, conn: Conn, user: User) -> BalanceOut:
    _my_role(conn, group_id, user.person_id)
    balances = group_balances(conn, group_id)
    members = _member_ids(conn, group_id)
    shown = members | {p for p, v in balances.items() if v != 0}
    names = {
        str(r[0]): r[1]
        for r in conn.execute(
            "select id, name from person where id = any(%s)", ([UUID(p) for p in shown],)
        )
    }
    ordered = sorted(shown, key=lambda p: (names[p].lower(), names[p], p))
    return BalanceOut(
        members=[
            MemberBalanceOut(person_id=UUID(p), name=names[p], balance_cents=balances.get(p, 0))
            for p in ordered
        ],
        transfers=[
            TransferOut(
                from_person_id=UUID(a),
                from_name=names[a],
                to_person_id=UUID(b),
                to_name=names[b],
                amount_cents=cents,
            )
            for a, b, cents in groups.who_owes_whom(balances)
        ],
        settlements=_settlement_out(conn, group_id, user.person_id),
    )


@router.post("/{group_id}/settlements", status_code=201)
def create_settlement(group_id: UUID, body: SettlementIn, conn: Conn, user: User) -> SettlementOut:
    me = user.person_id
    _my_role(conn, group_id, me)
    _lock_group(conn, group_id)
    members = _member_ids(conn, group_id)
    payer = str(body.from_person_id) if body.from_person_id else me
    receiver = str(body.to_person_id)
    if payer != me:
        no_login = (
            payer in members
            and conn.execute("select 1 from app_user where person_id = %s", (payer,)).fetchone()
            is None
        )
        if not (no_login and receiver == me):
            raise HTTPException(
                status_code=403,
                detail="Você só registra pagamento em nome de membro sem login, feito a você",
            )
    if payer not in members or receiver not in members:
        raise HTTPException(status_code=422, detail="As duas pessoas precisam ser do grupo")
    if payer == receiver:
        raise HTTPException(status_code=422, detail="O acerto é entre pessoas diferentes")
    paid_on = body.paid_on or today_sp()
    if paid_on > today_sp():
        raise HTTPException(status_code=422, detail="A data do acerto não pode ser futura")
    balances = group_balances(conn, group_id)
    owed = max(-balances.get(payer, 0), 0)
    to_receive = max(balances.get(receiver, 0), 0)
    if body.amount_cents > owed:
        raise HTTPException(
            status_code=422,
            detail=f"O acerto é maior que a dívida de quem paga neste grupo ({format_brl(owed)})",
        )
    if body.amount_cents > to_receive:
        raise HTTPException(
            status_code=422,
            detail=f"O acerto é maior do que quem recebe tem a receber ({format_brl(to_receive)})",
        )
    settlement_id = conn.execute(
        "insert into settlement (group_id, from_person_id, to_person_id, amount_cents, paid_on,"
        " created_by_person_id) values (%s, %s, %s, %s, %s, %s) returning id",
        (group_id, payer, receiver, body.amount_cents, paid_on, me),
    ).fetchone()[0]
    return next(s for s in _settlement_out(conn, group_id, me) if s.id == settlement_id)


@router.delete("/{group_id}/settlements/{settlement_id}", status_code=204)
def delete_settlement(group_id: UUID, settlement_id: UUID, conn: Conn, user: User) -> Response:
    me = user.person_id
    _my_role(conn, group_id, me)
    row = conn.execute(
        "select from_person_id, to_person_id, created_by_person_id from settlement"
        " where id = %s and group_id = %s",
        (settlement_id, group_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Acerto não encontrado")
    if str(row[2]) != me:
        raise HTTPException(status_code=403, detail="Só quem registrou o acerto pode desfazer")
    _lock_group(conn, group_id)
    members = _member_ids(conn, group_id)
    if str(row[0]) not in members or str(row[1]) not in members:
        raise HTTPException(
            status_code=409,
            detail="Uma das pessoas já saiu do grupo; o acerto não pode ser desfeito",
        )
    deleted = conn.execute(
        "delete from settlement where id = %s and group_id = %s", (settlement_id, group_id)
    )
    if deleted.rowcount == 0:
        raise HTTPException(status_code=404, detail="Acerto não encontrado")
    return Response(status_code=204)
