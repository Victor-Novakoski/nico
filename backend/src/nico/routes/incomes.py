"""Renda (decisão 012): entradas avulsas e renda fixa, sempre pessoais.

`person_id` vem sempre do usuário logado, nunca do corpo. Renda de outra pessoa é 404 em tudo,
mesmo com `group_member.show_income` ligado: mostrar a renda para o grupo é outra rota. Marcar
uma renda fixa como recebida cria uma entrada 'conferido' ligada à renda, ao ano e ao mês;
desmarcar apaga essa entrada. Encerrar a renda fixa só marca `active = false` (reabrir é o PATCH
com `active: true`); apagar de vez (`/forever`) só vale para a que nunca teve recebimento.
"""

from datetime import date
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StringConstraints,
    model_validator,
)

from nico import bills as bills_core
from nico import dates
from nico.auth import CurrentUser, current_user
from nico.db import Conn
from nico.limits import MAX_CENTS
from nico.text import check_text

router = APIRouter(prefix="/api/incomes")

User = Annotated[CurrentUser, Depends(current_user)]
Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=120),
    AfterValidator(check_text),
]
Description = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(check_text),
]
Day = Annotated[StrictInt, Field(ge=1, le=31)]
Cents = Annotated[StrictInt, Field(gt=0, le=MAX_CENTS)]
Status = Annotated[str, Field(pattern="^(pendente|conferido)$")]

# Na URL o número chega como texto, então aqui não pode ser StrictInt.
Year = Annotated[int, Path(ge=2000, le=2100)]
Month = Annotated[int, Path(ge=1, le=12)]

_INCOME = "id, description, amount_cents, received_on, status, recurring_income_id, year, month"
_INCOME_KEYS = [k.strip() for k in _INCOME.split(",")]
_RECURRING = "id, name, day, amount_cents, active"
_RECURRING_KEYS = [k.strip() for k in _RECURRING.split(",")]


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="Renda não encontrada")


def _no_nulls(model: BaseModel, allowed: tuple[str, ...] = ()) -> None:
    if not model.model_fields_set:
        raise ValueError("Nada para alterar")
    for field in model.model_fields_set:
        if getattr(model, field) is None and field not in allowed:
            raise ValueError(f"{field} não pode ser nulo")


class IncomeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    description: Description
    amount_cents: Cents
    received_on: date
    status: Status = "pendente"


class IncomePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    description: Description | None = None
    amount_cents: Cents | None = None
    received_on: date | None = None
    status: Status | None = None

    @model_validator(mode="after")
    def _check(self) -> "IncomePatch":
        _no_nulls(self)
        return self


class RecurringIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    day: Day
    amount_cents: Cents | None = None  # nulo = "varia"


class RecurringPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    day: Day | None = None
    amount_cents: Cents | None = None
    active: bool | None = None

    @model_validator(mode="after")
    def _check(self) -> "RecurringPatch":
        _no_nulls(self, allowed=("amount_cents",))
        return self


class ReceiptIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    amount_cents: Cents
    received_on: date | None = None


def _income(row: tuple) -> dict[str, Any]:
    return dict(zip(_INCOME_KEYS, row, strict=True))


def _recurring(conn: psycopg.Connection, row: tuple) -> dict[str, Any]:
    item = dict(zip(_RECURRING_KEYS, row, strict=True))
    suggested = item["amount_cents"]
    if suggested is None:
        last = conn.execute(
            "select amount_cents from income where recurring_income_id = %s"
            " order by year desc, month desc limit 3",
            (item["id"],),
        ).fetchall()
        suggested = bills_core.estimate([r[0] for r in reversed(last)])
    item["suggested_cents"] = suggested
    item["deletable"] = not _has_receipt(conn, item["id"])
    return item


def _has_receipt(conn: psycopg.Connection, rid: UUID) -> bool:
    return conn.execute(
        "select exists (select 1 from income where recurring_income_id = %s)", (rid,)
    ).fetchone()[0]


def _locked_recurring(conn: psycopg.Connection, rid: UUID, me: UUID) -> dict[str, Any]:
    row = conn.execute(
        f"select {_RECURRING} from recurring_income"  # noqa: S608
        " where id = %s and person_id = %s for update",
        (rid, me),
    ).fetchone()
    if row is None:
        raise _not_found()
    return dict(zip(_RECURRING_KEYS, row, strict=True))


def _update(conn: psycopg.Connection, table: str, key: UUID, me: UUID, body: BaseModel) -> tuple:
    fields = body.model_dump(exclude_unset=True)
    sets = ", ".join(f"{name} = %({name})s" for name in fields)
    cols = _RECURRING if table == "recurring_income" else _INCOME
    row = conn.execute(
        f"update {table} set {sets} where id = %(_id)s and person_id = %(_me)s"  # noqa: S608
        f" returning {cols}",
        fields | {"_id": key, "_me": me},
    ).fetchone()
    if row is None:
        raise _not_found()
    return row


# As rotas /recurring vêm antes das /{income_id}.


@router.get("/recurring")
def list_recurring(
    conn: Conn, user: User, include_inactive: Annotated[bool, Query()] = False
) -> list[dict]:
    rows = conn.execute(
        f"select {_RECURRING} from recurring_income"  # noqa: S608
        " where person_id = %s and (active or %s) order by name, created_at",
        (UUID(user.person_id), include_inactive),
    ).fetchall()
    return [_recurring(conn, r) for r in rows]


@router.post("/recurring", status_code=201)
def create_recurring(body: RecurringIn, conn: Conn, user: User) -> dict:
    row = conn.execute(
        "insert into recurring_income (person_id, name, day, amount_cents)"
        f" values (%s, %s, %s, %s) returning {_RECURRING}",  # noqa: S608
        (UUID(user.person_id), body.name, body.day, body.amount_cents),
    ).fetchone()
    return _recurring(conn, row)


@router.patch("/recurring/{recurring_id}")
def patch_recurring(recurring_id: UUID, body: RecurringPatch, conn: Conn, user: User) -> dict:
    row = _update(conn, "recurring_income", recurring_id, UUID(user.person_id), body)
    return _recurring(conn, row)


@router.delete("/recurring/{recurring_id}", status_code=204)
def close_recurring(recurring_id: UUID, conn: Conn, user: User) -> Response:
    row = conn.execute(
        "update recurring_income set active = false where id = %s and person_id = %s returning id",
        (recurring_id, UUID(user.person_id)),
    ).fetchone()
    if row is None:
        raise _not_found()
    return Response(status_code=204)


@router.delete("/recurring/{recurring_id}/forever", status_code=204)
def delete_recurring(recurring_id: UUID, conn: Conn, user: User) -> Response:
    # Trava a mesma linha que "marcar como recebida", para nada entrar entre conferir e apagar.
    _locked_recurring(conn, recurring_id, UUID(user.person_id))
    if _has_receipt(conn, recurring_id):
        raise HTTPException(
            status_code=409,
            detail="Esta renda já teve recebimento e não pode ser apagada. Encerre a renda.",
        )
    conn.execute("delete from recurring_income where id = %s", (recurring_id,))
    return Response(status_code=204)


@router.put("/recurring/{recurring_id}/{year}/{month}")
def mark_received(
    recurring_id: UUID,
    year: Year,
    month: Month,
    body: ReceiptIn,
    response: Response,
    conn: Conn,
    user: User,
) -> dict:
    me = UUID(user.person_id)
    recurring = _locked_recurring(conn, recurring_id, me)
    existing = conn.execute(
        f"select {_INCOME} from income"  # noqa: S608
        " where recurring_income_id = %s and year = %s and month = %s",
        (recurring_id, year, month),
    ).fetchone()
    if existing is not None:
        return _income(existing)
    if not recurring["active"]:
        raise HTTPException(status_code=409, detail="Renda fixa encerrada")
    received_on = body.received_on or min(
        bills_core.due_date(recurring["day"], year, month), dates.today_sp()
    )
    row = conn.execute(
        "insert into income (id, person_id, description, amount_cents, received_on, status,"
        " recurring_income_id, year, month)"
        " values (gen_random_uuid(), %s, %s, %s, %s, 'conferido', %s, %s, %s)"
        f" returning {_INCOME}",  # noqa: S608
        (me, recurring["name"], body.amount_cents, received_on, recurring_id, year, month),
    ).fetchone()
    response.status_code = 201
    return _income(row)


@router.delete("/recurring/{recurring_id}/{year}/{month}", status_code=204)
def unmark_received(
    recurring_id: UUID, year: Year, month: Month, conn: Conn, user: User
) -> Response:
    me = UUID(user.person_id)
    _locked_recurring(conn, recurring_id, me)
    row = conn.execute(
        "delete from income where recurring_income_id = %s and year = %s and month = %s"
        " returning id",
        (recurring_id, year, month),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Recebimento não encontrado")
    return Response(status_code=204)


@router.get("")
def list_incomes(
    conn: Conn, user: User, status: Annotated[Status | None, Query()] = None
) -> list[dict]:
    """As entradas da própria pessoa; `status=pendente` é a parte de entradas de Conferir."""
    rows = conn.execute(
        f"select {_INCOME} from income"  # noqa: S608
        " where person_id = %(me)s and (%(status)s::text is null or status = %(status)s)"
        " order by received_on desc, created_at desc, id",
        {"me": UUID(user.person_id), "status": status},
    ).fetchall()
    return [_income(r) for r in rows]


@router.post("", status_code=201)
def create_income(body: IncomeIn, response: Response, conn: Conn, user: User) -> dict:
    me = UUID(user.person_id)
    row = conn.execute(
        "insert into income (id, person_id, description, amount_cents, received_on, status)"
        " values (%s, %s, %s, %s, %s, %s) on conflict (id) do nothing"
        f" returning {_INCOME}",  # noqa: S608
        (body.id, me, body.description, body.amount_cents, body.received_on, body.status),
    ).fetchone()
    if row is not None:
        return _income(row)
    existing = conn.execute(
        f"select {_INCOME} from income where id = %s and person_id = %s",  # noqa: S608
        (body.id, me),
    ).fetchone()
    if existing is None:  # o id é de outra pessoa: não revela nada
        raise _not_found()
    response.status_code = 200
    return _income(existing)


@router.post("/{income_id}/make-recurring", status_code=201)
def make_recurring(income_id: UUID, response: Response, conn: Conn, user: User) -> dict:
    """Cadastra a renda fixa com o valor e o dia desta entrada, que vira o recebimento do mês
    em que caiu: assim o mês não conta em dobro. Repetir o pedido não cadastra outra."""
    me = UUID(user.person_id)
    row = conn.execute(
        f"select {_INCOME} from income where id = %s and person_id = %s for update",  # noqa: S608
        (income_id, me),
    ).fetchone()
    if row is None:
        raise _not_found()
    income = _income(row)
    if income["recurring_income_id"] is not None:
        response.status_code = 200
        return income
    received_on = income["received_on"]
    (recurring_id,) = conn.execute(
        "insert into recurring_income (person_id, name, day, amount_cents)"
        " values (%s, %s, %s, %s) returning id",
        (me, income["description"][:120].strip(), received_on.day, income["amount_cents"]),
    ).fetchone()
    row = conn.execute(
        "update income set recurring_income_id = %s, year = %s, month = %s, status = 'conferido'"
        f" where id = %s returning {_INCOME}",  # noqa: S608
        (recurring_id, received_on.year, received_on.month, income_id),
    ).fetchone()
    return _income(row)


@router.patch("/{income_id}")
def patch_income(income_id: UUID, body: IncomePatch, conn: Conn, user: User) -> dict:
    return _income(_update(conn, "income", income_id, UUID(user.person_id), body))


@router.delete("/{income_id}", status_code=204)
def delete_income(income_id: UUID, conn: Conn, user: User) -> Response:
    row = conn.execute(
        "delete from income where id = %s and person_id = %s returning id",
        (income_id, UUID(user.person_id)),
    ).fetchone()
    if row is None:
        raise _not_found()
    return Response(status_code=204)
