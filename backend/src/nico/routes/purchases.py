"""Lançar, listar, editar, conferir e apagar compras (decisões 002, 009 e 010).

Valor, parcelas e faturas são calculados por `nico.purchases`; aqui só se valida a entrada.
Quem lançou (`created_by_person_id`) vem sempre do usuário logado, nunca do corpo.
"""

from datetime import date
from typing import Annotated, Any, Literal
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

from nico import billing, categories, purchases, scope
from nico.auth import CurrentUser, current_user
from nico.db import Conn
from nico.limits import MAX_CENTS, MAX_INSTALLMENTS, MAX_SHARES, MAX_WEIGHT
from nico.text import check_text

router = APIRouter(prefix="/api/purchases")

User = Annotated[CurrentUser, Depends(current_user)]
Description = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(check_text),
]
Cents = Annotated[StrictInt, Field(ge=0, le=MAX_CENTS)]
Installments = Annotated[StrictInt, Field(ge=1, le=MAX_INSTALLMENTS)]
Status = Literal["pendente", "conferido"]


class ShareIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    person_id: UUID
    weight: Annotated[StrictInt, Field(gt=0, le=MAX_WEIGHT)]


class PurchaseIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    payment_method_id: UUID
    group_id: UUID | None = None
    category_id: UUID | None = None
    description: Description
    total_cents: Cents
    purchase_date: date
    installments: Installments = 1
    first_installment: Installments = 1
    # O que é o `total_cents` enviado; o gravado é sempre o que falta (decisão 016).
    amount_is: Literal["total", "parcela"] = "total"
    status: Status = "pendente"
    shares: Annotated[list[ShareIn], Field(max_length=MAX_SHARES)] | None = None
    ai_provider: (
        Annotated[str, StringConstraints(max_length=80), AfterValidator(check_text)] | None
    ) = None


class PurchasePatch(BaseModel):
    """Campos ausentes ficam como estão; `null` explícito só vale em `group_id`/`category_id`."""

    model_config = ConfigDict(extra="forbid")

    description: Description = None  # type: ignore[assignment]
    total_cents: Cents = None  # type: ignore[assignment]
    payment_method_id: UUID = None  # type: ignore[assignment]
    purchase_date: date = None  # type: ignore[assignment]
    installments: Installments = None  # type: ignore[assignment]
    first_installment: Installments = None  # type: ignore[assignment]
    status: Status = None  # type: ignore[assignment]
    shares: Annotated[list[ShareIn], Field(max_length=MAX_SHARES)] = None  # type: ignore[assignment]
    group_id: UUID | None = None  # `null` explícito devolve a compra para o pessoal
    category_id: UUID | None = None  # `null` explícito tira a categoria

    @model_validator(mode="after")
    def _not_empty(self) -> "PurchasePatch":
        if not self.model_fields_set:
            raise ValueError("Informe ao menos um campo para alterar")
        return self


def _get(conn: psycopg.Connection, purchase_id: UUID) -> dict[str, Any] | None:
    data = purchases.get_purchase(conn, purchase_id)
    if data is None:
        return None
    return {
        **{k: v for k, v in data.items() if k not in ("shares", "installments_list")},
        "shares": [
            {"person_id": person_id, "weight": weight}
            for person_id, weight in sorted(data["shares"].items(), key=lambda kv: str(kv[0]))
        ],
        "installments_list": [
            {
                "number": i["number"],
                "amount_cents": i["amount_cents"],
                "invoice": {
                    "year": i["year"],
                    "month": i["month"],
                    "closing_date": i["closing_date"],
                    "due_date": i["due_date"],
                },
            }
            for i in data["installments_list"]
        ],
    }


def _shares_dict(shares: list[ShareIn], me: UUID, members: set[UUID] | None) -> dict[UUID, int]:
    """Divisão no escopo da compra: de grupo (`members`), só membros; pessoal (`None`), só eu."""
    ids = [s.person_id for s in shares]
    if len(set(ids)) != len(ids):
        raise HTTPException(status_code=422, detail="Pessoa repetida na divisão")
    if members is None:
        if any(i != me for i in ids):
            raise HTTPException(
                status_code=422, detail="Compra dividida com outra pessoa precisa de um grupo"
            )
    elif not set(ids) <= members:
        raise HTTPException(status_code=422, detail="Pessoa fora do grupo na divisão")
    return {s.person_id: s.weight for s in shares}


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="Compra não encontrada")


def _method_not_found() -> HTTPException:
    return HTTPException(status_code=422, detail="Meio de pagamento não encontrado")


def _check_category(
    conn: psycopg.Connection, me: UUID, group_id: UUID | None, category_id: UUID | None
) -> None:
    """Categoria do escopo da compra; inexistente e de outro escopo dão o mesmo 422."""
    if category_id is None:
        return
    if group_id is None:
        found = conn.execute(
            "select 1 from category where id = %s and person_id = %s", (category_id, me)
        ).fetchone()
    else:
        found = conn.execute(
            "select 1 from category where id = %s and group_id = %s", (category_id, group_id)
        ).fetchone()
    if found is None:
        raise HTTPException(status_code=422, detail="Categoria não encontrada")


def _learn_category(conn: psycopg.Connection, me: UUID, purchase_id: UUID) -> None:
    """Conferida e com categoria: guarda palavra -> categoria no escopo da compra (decisão 011).

    Compra de grupo ensina o grupo; pessoal, só quem a edita (decisão 013).
    """
    row = conn.execute(
        "select description, status, category_id, group_id from purchase where id = %s",
        (purchase_id,),
    ).fetchone()
    if row is None or row[1] != "conferido" or row[2] is None:
        return
    description, _, category_id, group_id = row
    person_id = None if group_id is not None else me
    for word in categories.words_for_rule(description):
        conn.execute(
            "insert into category_rule (word, category_id, person_id, group_id)"
            " values (%s, %s, %s, %s)"
            " on conflict (person_id, group_id, word)"
            " do update set category_id = excluded.category_id, updated_at = now()",
            (word, category_id, person_id, group_id),
        )


@router.post("", status_code=201)
def create_purchase(body: PurchaseIn, response: Response, conn: Conn, user: User) -> dict:
    """201 ao criar; reenvio do mesmo `id` devolve a compra existente com 200, sem duplicar."""
    me = UUID(user.person_id)
    exists = conn.execute("select 1 from purchase where id = %s", (body.id,)).fetchone()
    if exists is not None:
        if not scope.can_read_purchase(conn, me, body.id):
            raise _not_found()
        response.status_code = 200
        return _get(conn, body.id)
    members: set[UUID] | None = None
    if body.group_id is not None:
        if not scope.is_member(conn, me, body.group_id):
            raise HTTPException(status_code=404, detail="Grupo não encontrado")
        scope.lock_group(conn, body.group_id)
        members = scope.group_members(conn, body.group_id)
        if me not in members:
            raise HTTPException(status_code=404, detail="Grupo não encontrado")
    if not scope.owns_method(conn, me, body.payment_method_id):
        raise _method_not_found()
    _check_category(conn, me, body.group_id, body.category_id)
    if body.shares:
        shares = _shares_dict(body.shares, me, members)
    elif members is not None:
        # Compra de grupo sem divisão: partes iguais entre os membros (decisão 013).
        shares = dict.fromkeys(members, 1)
    else:
        shares = None
    try:
        total_cents = billing.remaining_cents(
            body.total_cents, body.installments, body.first_installment, body.amount_is
        )
        if total_cents > MAX_CENTS:
            raise HTTPException(status_code=422, detail="Valor total acima do limite")
        purchases.create_purchase(
            conn,
            id=body.id,
            payment_method_id=body.payment_method_id,
            description=body.description,
            total_cents=total_cents,
            purchase_date=body.purchase_date,
            installments=body.installments,
            first_installment=body.first_installment,
            created_by_person_id=me,
            shares=shares,
            status=body.status,
            ai_provider=body.ai_provider,
            group_id=body.group_id,
            category_id=body.category_id,
        )
    except ValueError as error:
        raise HTTPException(status_code=422, detail=_message(error)) from None
    _learn_category(conn, me, body.id)
    return _get(conn, body.id)


def _message(error: ValueError) -> str:
    text = str(error)
    if text.startswith("meio de pagamento desconhecido"):
        return "Meio de pagamento não encontrado"
    if text.startswith("compra à vista"):
        return "Compra à vista (débito, Pix ou dinheiro) não pode ser parcelada"
    return text


@router.get("")
def list_purchases(conn: Conn, user: User, status: Status | None = None) -> list[dict]:
    # "Conferir" (pendente) só traz o que a pessoa pode conferir: pessoal de outra pessoa, visível
    # só por show_expenses='todos', é somente leitura.
    only_checkable = (
        " and (p.group_id is not null or p.created_by_person_id = %(me)s)"
        if status == "pendente"
        else ""
    )
    rows = conn.execute(
        "select p.id from purchase p where (%(status)s::text is null or p.status = %(status)s)"
        f" and {scope.READABLE_PURCHASE}{only_checkable}"
        " order by p.purchase_date desc, p.created_at desc, p.id",
        {"status": status, "me": user.person_id},
    ).fetchall()
    return [_get(conn, r[0]) for r in rows]


@router.get("/{purchase_id}")
def get_purchase(purchase_id: UUID, conn: Conn, user: User) -> dict:
    if not scope.can_read_purchase(conn, user.person_id, purchase_id):
        raise _not_found()
    data = _get(conn, purchase_id)
    if data is None:
        raise _not_found()
    return data


def _confirm_only(
    conn: psycopg.Connection, me: UUID, purchase_id: UUID, body: PurchasePatch
) -> dict:
    """Membro do grupo sem permissão de edição só pode marcar como conferido (decisão 013).

    Qualquer outro corpo, ou quem não é membro, responde 404. Grava só o `status`; o `update`
    confere a pertença de novo, para não haver corrida entre a checagem e a gravação.
    """
    if body.model_fields_set != {"status"} or body.status != "conferido":
        raise _not_found()
    if not scope.can_confirm_purchase(conn, me, purchase_id):
        raise _not_found()
    conn.execute(
        "update purchase set status = 'conferido' where id = %s and status = 'pendente'"
        " and group_id in (select group_id from group_member where person_id = %s)",
        (purchase_id, me),
    )
    _learn_category(conn, me, purchase_id)
    data = _get(conn, purchase_id)
    if data is None:
        raise _not_found()
    return data


@router.patch("/{purchase_id}")
def patch_purchase(purchase_id: UUID, body: PurchasePatch, conn: Conn, user: User) -> dict:
    me = UUID(user.person_id)
    if not scope.can_edit_purchase(conn, me, purchase_id):
        return _confirm_only(conn, me, purchase_id, body)
    group_id, owner_id, created_by, method_id = conn.execute(
        "select p.group_id, pm.owner_person_id, p.created_by_person_id, p.payment_method_id"
        " from purchase p"
        " join payment_method pm on pm.id = p.payment_method_id where p.id = %s",
        (purchase_id,),
    ).fetchone()
    changes: dict[str, Any] = {
        k: getattr(body, k)
        for k in body.model_fields_set
        if k not in ("shares", "group_id", "category_id")
    }
    if "payment_method_id" in changes:
        # O meio novo tem que ser do dono atual do meio da compra ou de quem edita.
        # Arquivado não recebe compra; quem já está nele continua.
        new_owner = conn.execute(
            "select owner_person_id from payment_method"
            " where id = %s and (archived_at is null or id = %s)",
            (changes["payment_method_id"], method_id),
        ).fetchone()
        if new_owner is None or new_owner[0] not in (owner_id, me):
            raise _method_not_found()
        final_owner = new_owner[0]
    else:
        final_owner = owner_id
    target_group = group_id
    if "group_id" in body.model_fields_set:
        target_group = body.group_id
        if target_group is not None and not scope.is_member(conn, me, target_group):
            raise HTTPException(status_code=404, detail="Grupo não encontrado")
        if target_group != group_id:
            # Mudar o escopo só cabe a quem lançou e paga com o próprio meio: senão o dono do
            # meio tiraria a compra de quem lançou, ou o cartão de um não-membro entraria no grupo.
            if me != created_by or final_owner != me:
                raise _not_found()
            changes["group_id"] = target_group
    # Trava os grupos em ordem de id (sem deadlock) antes de ler os membros.
    for gid in sorted({g for g in (group_id, target_group) if g is not None}, key=str):
        scope.lock_group(conn, gid)
    members = None if target_group is None else scope.group_members(conn, target_group)
    if members is not None and me not in members:
        raise HTTPException(status_code=404, detail="Grupo não encontrado")
    if "category_id" in body.model_fields_set:
        changes["category_id"] = body.category_id
    if "category_id" in changes or "group_id" in changes:
        if "category_id" in changes:
            final_category = changes["category_id"]
        else:
            final_category = conn.execute(
                "select category_id from purchase where id = %s", (purchase_id,)
            ).fetchone()[0]
        _check_category(conn, me, target_group, final_category)
    if "shares" in body.model_fields_set:
        changes["shares"] = _shares_dict(body.shares, me, members)
    elif "group_id" in changes:
        # Mudou de escopo sem nova divisão: partes iguais entre os membros, ou só quem lançou.
        changes["shares"] = {} if members is None else dict.fromkeys(members, 1)
    try:
        found = purchases.update_purchase(conn, purchase_id, **changes)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=_message(error)) from None
    if not found:
        raise _not_found()
    _learn_category(conn, me, purchase_id)
    return _get(conn, purchase_id)


@router.delete("/{purchase_id}", status_code=204)
def delete_purchase(purchase_id: UUID, conn: Conn, user: User) -> Response:
    """Apaga a compra (parcelas e divisão vão junto); faturas que ficarem vazias permanecem."""
    if not scope.can_edit_purchase(conn, user.person_id, purchase_id):
        raise _not_found()
    row = conn.execute("select group_id from purchase where id = %s", (purchase_id,)).fetchone()
    if row is None:
        raise _not_found()
    if row[0] is not None:
        scope.lock_group(conn, row[0])
    deleted = conn.execute("delete from purchase where id = %s returning id", (purchase_id,))
    if deleted.fetchone() is None:
        raise _not_found()
    return Response(status_code=204)
