"""Cadastro de contas fixas (decisões 012 e 013): criar, listar, editar e encerrar.

Conta pessoal (`group_id` nulo) só aparece para quem cadastrou; conta de grupo, para os membros.
Quem cadastrou (`created_by_person_id`) vem sempre do usuário logado. Encerrar não apaga: só
marca `active = false`, e os pagamentos antigos ficam; reabrir é o PATCH com `active: true`.
Apagar de vez (`/forever`) só vale para conta que nunca teve pagamento. Conta de grupo cujo criador
e cujo dono do meio saíram do grupo pode ser encerrada (não editada) por qualquer membro.
"""

from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StringConstraints,
    model_validator,
)

from nico import scope
from nico.auth import CurrentUser, current_user
from nico.bills import Bill
from nico.db import Conn
from nico.limits import MAX_BILL_INSTALLMENTS, MAX_CENTS, MAX_SHARES, MAX_WEIGHT
from nico.text import check_text

router = APIRouter(prefix="/api/bills")

User = Annotated[CurrentUser, Depends(current_user)]
Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=120),
    AfterValidator(check_text),
]
Day = Annotated[StrictInt, Field(ge=1, le=31)]
Cents = Annotated[StrictInt, Field(ge=0, le=MAX_CENTS)]
Total = Annotated[StrictInt, Field(ge=1, le=MAX_BILL_INSTALLMENTS)]
Year = Annotated[StrictInt, Field(ge=2000, le=2100)]
Month = Annotated[StrictInt, Field(ge=1, le=12)]

FIELDS = (
    "id, name, due_day, amount_cents, payment_method_id, group_id, created_by_person_id,"
    " installments_total, start_year, start_month, active"
)


class ShareIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_id: UUID
    weight: Annotated[StrictInt, Field(gt=0, le=MAX_WEIGHT)]


def _check_installments(total: int | None, year: int | None, month: int | None) -> None:
    if (total is None) != (year is None) or (total is None) != (month is None):
        raise ValueError("Parcelas exigem total, ano e mês de início juntos")


class BillIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    due_day: Day
    amount_cents: Cents | None = None  # nulo = "varia": o valor entra a cada mês
    payment_method_id: UUID
    group_id: UUID | None = None
    installments_total: Total | None = None
    start_year: Year | None = None
    start_month: Month | None = None
    shares: Annotated[list[ShareIn], Field(max_length=MAX_SHARES)] | None = None

    @model_validator(mode="after")
    def _installments(self) -> "BillIn":
        _check_installments(self.installments_total, self.start_year, self.start_month)
        return self


class BillPatch(BaseModel):
    """Campos ausentes ficam como estão; `null` vale para valor e parcelas (voltam a "sem")."""

    model_config = ConfigDict(extra="forbid")

    name: Name = None  # type: ignore[assignment]
    due_day: Day = None  # type: ignore[assignment]
    amount_cents: Cents | None = None
    payment_method_id: UUID = None  # type: ignore[assignment]
    installments_total: Total | None = None
    start_year: Year | None = None
    start_month: Month | None = None
    active: bool = None  # type: ignore[assignment]
    shares: Annotated[list[ShareIn], Field(min_length=1, max_length=MAX_SHARES)] = None  # type: ignore[assignment]

    @model_validator(mode="after")
    def _not_empty(self) -> "BillPatch":
        if not self.model_fields_set:
            raise ValueError("Informe ao menos um campo para alterar")
        for required in ("name", "due_day", "payment_method_id", "active", "shares"):
            if required in self.model_fields_set and getattr(self, required) is None:
                raise ValueError(f"{required} não pode ser nulo")
        return self


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="Conta fixa não encontrada")


def _out(conn: psycopg.Connection, row: tuple) -> dict[str, Any]:
    data = dict(zip(FIELDS.replace(" ", "").split(","), row, strict=True))
    shares = conn.execute(
        "select person_id, weight from recurring_bill_share where bill_id = %s"
        " order by person_id::text",
        (data["id"],),
    ).fetchall()
    data["shares"] = [{"person_id": p, "weight": w} for p, w in shares]
    data["deletable"] = not _has_payment(conn, data["id"])
    return data


def _has_payment(conn: psycopg.Connection, bill_id: UUID) -> bool:
    return conn.execute(
        "select exists (select 1 from bill_payment where bill_id = %s)", (bill_id,)
    ).fetchone()[0]


def _readable(alias: str = "b") -> str:
    """Contas que `%(me)s` lê: as pessoais dela e as dos grupos em que está."""
    return (
        f"(({alias}.group_id is null and {alias}.created_by_person_id = %(me)s)"
        f" or {alias}.group_id in (select gm.group_id from group_member gm"
        f" where gm.person_id = %(me)s))"
    )


def _fetch_row(conn: psycopg.Connection, bill_id: UUID, me: str) -> tuple | None:
    return conn.execute(
        f"select {FIELDS} from recurring_bill b where b.id = %(id)s and {_readable()}",  # noqa: S608
        {"id": bill_id, "me": me},
    ).fetchone()


def _check_method(conn: psycopg.Connection, me: UUID, method_id: UUID) -> None:
    if not scope.owns_method(conn, me, method_id):
        raise HTTPException(status_code=422, detail="Meio de pagamento não encontrado")


def _shares(shares: list[ShareIn], me: UUID, members: set[UUID] | None) -> dict[UUID, int]:
    """Divisão no escopo da conta: de grupo, só membros; pessoal, só quem cadastrou."""
    ids = [s.person_id for s in shares]
    if len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="Pessoa repetida na divisão")
    if members is None:
        if any(i != me for i in ids):
            raise HTTPException(
                status_code=422, detail="Conta dividida com outra pessoa precisa de um grupo"
            )
    elif not set(ids) <= members:
        raise HTTPException(status_code=422, detail="Pessoa fora do grupo na divisão")
    return {s.person_id: s.weight for s in shares}


def _write_shares(conn: psycopg.Connection, bill_id: UUID, shares: dict[UUID, int]) -> None:
    conn.execute("delete from recurring_bill_share where bill_id = %s", (bill_id,))
    for person_id, weight in shares.items():
        conn.execute(
            "insert into recurring_bill_share (bill_id, person_id, weight) values (%s, %s, %s)",
            (bill_id, person_id, weight),
        )


def _validate(
    *, name: str, due_day: int, amount: int | None, method: UUID, total, year, month
) -> None:
    try:
        Bill(
            id="",
            name=name,
            due_day=due_day,
            amount_cents=amount,
            method_id=str(method),
            installments_total=total,
            start_year=year,
            start_month=month,
        )
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None


@router.post("", status_code=201)
def create_bill(body: BillIn, conn: Conn, user: User) -> dict:
    me = UUID(user.person_id)
    members: set[UUID] | None = None
    if body.group_id is not None:
        if not scope.is_member(conn, me, body.group_id):
            raise HTTPException(status_code=422, detail="Grupo não encontrado")
        members = scope.group_members(conn, body.group_id)
    _check_method(conn, me, body.payment_method_id)
    if body.shares:
        shares = _shares(body.shares, me, members)
    else:
        # Sem divisão: de grupo, partes iguais entre os membros (decisão 013); pessoal, só minha.
        shares = {me: 1} if members is None else dict.fromkeys(members, 1)
    _validate(
        name=body.name,
        due_day=body.due_day,
        amount=body.amount_cents,
        method=body.payment_method_id,
        total=body.installments_total,
        year=body.start_year,
        month=body.start_month,
    )
    bill_id = conn.execute(
        "insert into recurring_bill (name, due_day, amount_cents, payment_method_id, group_id,"
        " created_by_person_id, installments_total, start_year, start_month)"
        " values (%s, %s, %s, %s, %s, %s, %s, %s, %s) returning id",
        (
            body.name,
            body.due_day,
            body.amount_cents,
            body.payment_method_id,
            body.group_id,
            me,
            body.installments_total,
            body.start_year,
            body.start_month,
        ),
    ).fetchone()[0]
    _write_shares(conn, bill_id, shares)
    return _out(conn, _fetch_row(conn, bill_id, user.person_id))


@router.get("")
def list_bills(conn: Conn, user: User, include_inactive: bool = False) -> list[dict]:
    rows = conn.execute(
        f"select {FIELDS} from recurring_bill b where (%(all)s or b.active)"  # noqa: S608
        f" and {_readable()} order by lower(b.name), b.name, b.id",
        {"all": include_inactive, "me": user.person_id},
    ).fetchall()
    return [_out(conn, r) for r in rows]


@router.patch("/{bill_id}")
def patch_bill(bill_id: UUID, body: BillPatch, conn: Conn, user: User) -> dict:
    me = UUID(user.person_id)
    row = _fetch_row(conn, bill_id, user.person_id)
    if row is None:
        raise _not_found()
    current = dict(zip(FIELDS.replace(" ", "").split(","), row, strict=True))
    owner = conn.execute(
        "select owner_person_id from payment_method where id = %s",
        (current["payment_method_id"],),
    ).fetchone()[0]
    # Pessoal: só quem cadastrou. De grupo: quem cadastrou ou o dono do meio (leitura já exigiu
    # ser membro). Quem só lê de um grupo vê 404, como nas compras.
    if me not in (current["created_by_person_id"], owner) or (
        current["group_id"] is None and current["created_by_person_id"] != me
    ):
        raise _not_found()
    changes = {k: getattr(body, k) for k in body.model_fields_set if k != "shares"}
    if (
        changes.get("active")
        and not current["active"]
        and changes.get("payment_method_id", current["payment_method_id"])
        == current["payment_method_id"]
    ):
        archived = conn.execute(
            "select 1 from payment_method where id = %s and archived_at is not null",
            (current["payment_method_id"],),
        ).fetchone()
        if archived is not None:
            raise HTTPException(
                status_code=409,
                detail="O meio desta conta está arquivado. Reative o meio ou escolha outro",
            )
    if "payment_method_id" in changes:
        _check_method(conn, me, changes["payment_method_id"])
    merged = {**current, **changes}
    _validate(
        name=merged["name"],
        due_day=merged["due_day"],
        amount=merged["amount_cents"],
        method=merged["payment_method_id"],
        total=merged["installments_total"],
        year=merged["start_year"],
        month=merged["start_month"],
    )
    if changes:
        sets = ", ".join(f"{k} = %({k})s" for k in changes)
        conn.execute(
            f"update recurring_bill set {sets} where id = %(id)s",  # noqa: S608
            {**changes, "id": bill_id},
        )
    if body.shares is not None:
        group_id = current["group_id"]
        members = None if group_id is None else scope.group_members(conn, group_id)
        _write_shares(conn, bill_id, _shares(body.shares, me, members))
    return _out(conn, _fetch_row(conn, bill_id, user.person_id))


@router.delete("/{bill_id}", status_code=204)
def deactivate_bill(bill_id: UUID, conn: Conn, user: User) -> Response:
    row = _fetch_row(conn, bill_id, user.person_id)
    if row is None:
        raise _not_found()
    current = dict(zip(FIELDS.replace(" ", "").split(","), row, strict=True))
    if current["group_id"] is not None:
        owner = conn.execute(
            "select owner_person_id from payment_method where id = %s",
            (current["payment_method_id"],),
        ).fetchone()[0]
        members = scope.group_members(conn, current["group_id"])
        if current["created_by_person_id"] not in members and owner not in members:
            # Sem criador nem dono do meio no grupo, ninguém mais poderia encerrar a conta.
            conn.execute("update recurring_bill set active = false where id = %s", (bill_id,))
            return Response(status_code=204)
    patch_bill(bill_id, BillPatch(active=False), conn, user)
    return Response(status_code=204)


@router.delete("/{bill_id}/forever", status_code=204)
def delete_bill(bill_id: UUID, conn: Conn, user: User) -> Response:
    me = UUID(user.person_id)
    # Trava a mesma linha que "marcar como paga": o pagamento não entra entre conferir e apagar.
    row = conn.execute(
        "select b.group_id, b.created_by_person_id, pm.owner_person_id"  # noqa: S608
        " from recurring_bill b join payment_method pm on pm.id = b.payment_method_id"
        f" where b.id = %(id)s and {_readable()} for update of b",
        {"id": bill_id, "me": me},
    ).fetchone()
    if row is None:
        raise _not_found()
    group_id, creator, owner = row
    # A mesma permissão de editar (ver `patch_bill`); ser membro a leitura já exigiu.
    if me != creator and (group_id is None or me != owner):
        raise _not_found()
    if _has_payment(conn, bill_id):
        raise HTTPException(
            status_code=409,
            detail="Esta conta já teve pagamento e não pode ser apagada. Encerre a conta.",
        )
    conn.execute("delete from recurring_bill where id = %s", (bill_id,))
    return Response(status_code=204)
