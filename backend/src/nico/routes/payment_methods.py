"""Cadastro de meios de pagamento (decisão 010) e dos apelidos que a pessoa fala."""

from typing import Annotated, Literal
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import (
    AfterValidator,
    BaseModel,
    Field,
    StrictBool,
    StringConstraints,
    model_validator,
)

from nico.aliases import normalize
from nico.auth import CurrentUser, current_user
from nico.db import Conn
from nico.purchases import rebuild_invoices
from nico.text import check_text

router = APIRouter(prefix="/api/payment-methods")

User = Annotated[CurrentUser, Depends(current_user)]
Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=80),
    AfterValidator(check_text),
]
Day = Annotated[int, Field(ge=1, le=31)]
Kind = Literal["credito", "debito", "pix", "dinheiro"]

SELECT = """
    select pm.id, pm.name, pm.owner_person_id, pm.kind, pm.closing_day, pm.due_day,
           coalesce(
               array_agg(a.alias order by a.alias) filter (where a.alias is not null), '{}'
           ),
           pm.archived_at is not null
    from payment_method pm
    left join payment_method_alias a on a.payment_method_id = pm.id
"""
GROUP = " group by pm.id"


class PaymentMethodIn(BaseModel):
    name: Name
    owner_id: UUID
    kind: Kind
    closing_day: Day | None = None
    due_day: Day | None = None

    @model_validator(mode="after")
    def _days_only_for_credit(self) -> "PaymentMethodIn":
        has_days = self.closing_day is not None or self.due_day is not None
        if self.kind == "credito":
            if self.closing_day is None or self.due_day is None:
                raise ValueError("Cartão de crédito precisa do dia de fechamento e do vencimento")
        elif has_days:
            raise ValueError("Só o crédito tem dia de fechamento e de vencimento")
        return self


class PaymentMethodPatch(BaseModel):
    """O tipo e o dono não mudam. Campo ausente fica como está."""

    name: Name | None = None
    closing_day: Day | None = None
    due_day: Day | None = None
    # Mudou o dia: "refazer" corrige um cadastro errado; "manter" deixa as faturas já gravadas
    # como estão (decisão 004), para quando foi o banco que mudou.
    invoices: Literal["refazer", "manter"] = "manter"
    # Ausente fica como está; `null` é recusado.
    archived: StrictBool = None  # type: ignore[assignment]


class AliasIn(BaseModel):
    alias: Annotated[str, StringConstraints(max_length=80), AfterValidator(check_text)]


class PaymentMethodOut(BaseModel):
    id: UUID
    name: str
    owner_id: UUID
    kind: Kind
    closing_day: int | None
    due_day: int | None
    aliases: list[str]
    archived: bool


def _out(row: tuple) -> PaymentMethodOut:
    return PaymentMethodOut(
        id=row[0],
        name=row[1],
        owner_id=row[2],
        kind=row[3],
        closing_day=row[4],
        due_day=row[5],
        aliases=list(row[6]),
        archived=row[7],
    )


def _fetch(conn: psycopg.Connection, method_id: UUID, me: str) -> PaymentMethodOut | None:
    """Só devolve o meio se for da pessoa `me` (meio de outra pessoa é como se não existisse)."""
    row = conn.execute(
        SELECT + " where pm.id = %s and pm.owner_person_id = %s" + GROUP, (method_id, me)
    ).fetchone()
    return _out(row) if row else None


def _lock(conn: psycopg.Connection, method_id: UUID, me: str) -> PaymentMethodOut:
    """Trava o meio até o fim da transação; se não for da pessoa `me`, 404."""
    conn.execute(
        "select 1 from payment_method where id = %s and owner_person_id = %s for update",
        (method_id, me),
    )
    method = _fetch(conn, method_id, me)
    if method is None:
        raise HTTPException(status_code=404, detail="Meio de pagamento não encontrado")
    return method


def _is_default(conn: psycopg.Connection, method_id: UUID) -> bool:
    row = conn.execute("select 1 from app_user where default_method_id = %s", (method_id,))
    return row.fetchone() is not None


def _check_can_archive(conn: psycopg.Connection, method_id: UUID) -> None:
    if _is_default(conn, method_id):
        raise HTTPException(
            status_code=409,
            detail="Este é o meio principal. Escolha outro principal antes de arquivar",
        )
    bill = conn.execute(
        "select 1 from recurring_bill where payment_method_id = %s and active", (method_id,)
    ).fetchone()
    if bill is not None:
        raise HTTPException(
            status_code=409,
            detail="Este meio está em uma conta fixa ativa."
            " Troque o meio da conta ou encerre a conta antes de arquivar",
        )


@router.post("", status_code=201)
def create_payment_method(body: PaymentMethodIn, conn: Conn, user: User) -> PaymentMethodOut:
    if str(body.owner_id) != user.person_id:
        raise HTTPException(status_code=422, detail="Só é possível cadastrar meio próprio")
    method_id = conn.execute(
        "insert into payment_method (owner_person_id, name, kind, closing_day, due_day)"
        " values (%s, %s, %s, %s, %s) returning id",
        (body.owner_id, body.name, body.kind, body.closing_day, body.due_day),
    ).fetchone()[0]
    return _fetch(conn, method_id, user.person_id)


@router.get("")
def list_payment_methods(
    conn: Conn, user: User, include_archived: bool = False
) -> list[PaymentMethodOut]:
    rows = conn.execute(
        SELECT
        + " where pm.owner_person_id = %s and (%s or pm.archived_at is null)"
        + GROUP
        + " order by lower(pm.name), pm.name, pm.id",
        (user.person_id, include_archived),
    ).fetchall()
    return [_out(r) for r in rows]


@router.patch("/{method_id}")
def update_payment_method(
    method_id: UUID, body: PaymentMethodPatch, conn: Conn, user: User
) -> PaymentMethodOut:
    # A trava evita que duas edições refaçam as faturas ao mesmo tempo.
    current = _lock(conn, method_id, user.person_id)
    if current.kind != "credito" and (body.closing_day or body.due_day):
        raise HTTPException(
            status_code=422, detail="Só o crédito tem dia de fechamento e de vencimento"
        )
    if body.archived and not current.archived:
        _check_can_archive(conn, method_id)
    closing_day = body.closing_day or current.closing_day
    due_day = body.due_day or current.due_day
    conn.execute(
        "update payment_method set name = %s, closing_day = %s, due_day = %s where id = %s",
        (body.name or current.name, closing_day, due_day, method_id),
    )
    if body.archived is not None and body.archived != current.archived:
        conn.execute(
            "update payment_method set archived_at = case when %s then now() end where id = %s",
            (body.archived, method_id),
        )
    changed = (closing_day, due_day) != (current.closing_day, current.due_day)
    if changed and body.invoices == "refazer":
        rebuild_invoices(conn, method_id)
    return _fetch(conn, method_id, user.person_id)


@router.delete("/{method_id}", status_code=204)
def delete_payment_method(method_id: UUID, conn: Conn, user: User) -> Response:
    """Apaga de vez só o meio que nunca foi usado; o usado só pode ser arquivado."""
    _lock(conn, method_id, user.person_id)
    if _is_default(conn, method_id):
        raise HTTPException(
            status_code=409,
            detail="Este é o meio principal. Escolha outro principal antes de apagar",
        )
    used = HTTPException(
        status_code=409,
        detail="Este meio já foi usado em gastos ou contas fixas. Arquive em vez de apagar",
    )
    row = conn.execute(
        "select exists (select 1 from purchase where payment_method_id = %(id)s)"
        " or exists (select 1 from recurring_bill where payment_method_id = %(id)s)",
        {"id": method_id},
    ).fetchone()
    if row[0]:
        raise used
    try:
        conn.execute("delete from payment_method where id = %s", (method_id,))
    except psycopg.errors.ForeignKeyViolation:
        raise used from None
    return Response(status_code=204)


@router.post("/{method_id}/aliases", status_code=201)
def add_alias(method_id: UUID, body: AliasIn, conn: Conn, user: User) -> PaymentMethodOut:
    # Meio de outra pessoa: 404, antes de qualquer outra validação (não revela que existe).
    if _fetch(conn, method_id, user.person_id) is None:
        raise HTTPException(status_code=404, detail="Meio de pagamento não encontrado")
    alias = normalize(body.alias)
    if not alias:
        raise HTTPException(status_code=422, detail="Apelido vazio")
    try:
        # Ponto de salvamento: depois do erro ainda dá para consultar de quem é o apelido.
        with conn.transaction():
            conn.execute(
                "insert into payment_method_alias (payment_method_id, owner_person_id, alias)"
                " values (%s, %s, %s)",
                (method_id, user.person_id, alias),
            )
    except psycopg.errors.UniqueViolation:
        # O índice é por dono (migração 004): só colide com apelido de um meio da própria pessoa.
        archived = conn.execute(
            "select 1 from payment_method_alias a"
            " join payment_method pm on pm.id = a.payment_method_id"
            " where a.owner_person_id = %s and lower(a.alias) = lower(%s)"
            " and pm.archived_at is not null",
            (user.person_id, alias),
        ).fetchone()
        suffix = " arquivado" if archived else ""
        raise HTTPException(
            status_code=409,
            detail=f"Você já usa esse apelido em um meio de pagamento{suffix}",
        ) from None
    return _fetch(conn, method_id, user.person_id)


@router.delete("/{method_id}/aliases/{alias:path}")
def delete_alias(method_id: UUID, alias: str, conn: Conn, user: User) -> PaymentMethodOut:
    if _fetch(conn, method_id, user.person_id) is None:
        raise HTTPException(status_code=404, detail="Meio de pagamento não encontrado")
    missing = HTTPException(status_code=404, detail="Apelido não encontrado")
    try:
        # Texto que o banco não aceita (byte nulo, por exemplo) não é apelido de ninguém.
        name = normalize(check_text(alias))
    except ValueError:
        raise missing from None
    deleted = conn.execute(
        "delete from payment_method_alias where payment_method_id = %s and alias = %s"
        " returning alias",
        (method_id, name),
    )
    if deleted.fetchone() is None:
        raise missing
    return _fetch(conn, method_id, user.person_id)
