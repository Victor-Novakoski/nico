"""Categorias e subcategorias (decisões 011 e 013): dois níveis, por pessoa ou por grupo."""

from typing import Annotated
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import AfterValidator, BaseModel, StringConstraints

from nico import scope
from nico.auth import CurrentUser, current_user
from nico.db import Conn
from nico.text import check_text

router = APIRouter(prefix="/api/categories")

User = Annotated[CurrentUser, Depends(current_user)]
Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=80),
    AfterValidator(check_text),
]

# Categorias que a pessoa `%(me)s` enxerga: as dela e as dos grupos em que é membro.
VISIBLE = (
    "(c.person_id = %(me)s or c.group_id in"
    " (select gm.group_id from group_member gm where gm.person_id = %(me)s))"
)
DUPLICATE = "Já existe uma categoria com esse nome aqui"
HAS_CHILDREN = "Apague as subcategorias antes"


class CategoryIn(BaseModel):
    name: Name
    parent_id: UUID | None = None
    group_id: UUID | None = None


class CategoryPatch(BaseModel):
    name: Name


class DefaultsIn(BaseModel):
    group_id: UUID | None = None


# Conjunto inicial (decisão 011): cada raiz com as suas filhas.
DEFAULT_TREE = (
    ("Alimentação", ()),
    ("Transporte", ("Combustível",)),
    ("Casa", ()),
    ("Saúde", ()),
    ("Lazer", ()),
)


class CategoryOut(BaseModel):
    id: UUID
    name: str
    parent_id: UUID | None
    group_id: UUID | None
    children: list["CategoryOut"] = []


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail="Categoria não encontrada")


def _out(row: tuple) -> CategoryOut:
    return CategoryOut(id=row[0], name=row[1], parent_id=row[2], group_id=row[3])


def _visible(conn: psycopg.Connection, category_id: UUID, me: str) -> tuple | None:
    """(id, name, parent_id, group_id) se a pessoa enxerga a categoria; senão None."""
    return conn.execute(
        "select c.id, c.name, c.parent_id, c.group_id from category c"
        f" where c.id = %(id)s and {VISIBLE}",  # noqa: S608
        {"id": category_id, "me": me},
    ).fetchone()


@router.get("")
def list_categories(conn: Conn, user: User) -> list[CategoryOut]:
    rows = conn.execute(
        "select c.id, c.name, c.parent_id, c.group_id from category c"
        f" where {VISIBLE} order by lower(c.name), c.name, c.id",  # noqa: S608
        {"me": user.person_id},
    ).fetchall()
    items = {r[0]: _out(r) for r in rows}
    roots: list[CategoryOut] = []
    for item in items.values():
        parent = items.get(item.parent_id) if item.parent_id else None
        (parent.children if parent else roots).append(item)
    return roots


@router.post("", status_code=201)
def create_category(body: CategoryIn, conn: Conn, user: User) -> CategoryOut:
    group_id = body.group_id
    if group_id is not None and not scope.is_member(conn, user.person_id, group_id):
        raise HTTPException(status_code=404, detail="Grupo não encontrado")
    if body.parent_id is not None:
        parent = _visible(conn, body.parent_id, user.person_id)
        if parent is None:
            raise HTTPException(status_code=404, detail="Categoria pai não encontrada")
        if parent[3] != group_id:
            raise HTTPException(
                status_code=422, detail="A categoria pai precisa ser do mesmo escopo"
            )
        if parent[2] is not None:
            raise HTTPException(status_code=422, detail="Categorias têm no máximo dois níveis")
    person_id = None if group_id else user.person_id
    try:
        row = conn.execute(
            "insert into category (person_id, group_id, parent_id, name)"
            " values (%s, %s, %s, %s) returning id, name, parent_id, group_id",
            (person_id, group_id, body.parent_id, body.name),
        ).fetchone()
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail=DUPLICATE) from None
    return _out(row)


@router.post("/defaults")
def create_defaults(conn: Conn, user: User, body: DefaultsIn | None = None) -> list[CategoryOut]:
    """Cria o conjunto inicial só se o escopo (pessoal ou do grupo) não tem categoria nenhuma."""
    group_id = body.group_id if body else None
    if group_id is not None and not scope.is_member(conn, user.person_id, group_id):
        raise HTTPException(status_code=404, detail="Grupo não encontrado")
    person_id = None if group_id else user.person_id
    # Trava antes de conferir: duas chamadas juntas não criam o conjunto duas vezes.
    if group_id is not None:
        scope.lock_group(conn, group_id)
    else:
        conn.execute("select 1 from person where id = %s for update", (user.person_id,))
    has_any = conn.execute(
        "select 1 from category where person_id is not distinct from %s"
        " and group_id is not distinct from %s limit 1",
        (person_id, group_id),
    ).fetchone()
    if not has_any:
        for name, children in DEFAULT_TREE:
            parent_id = conn.execute(
                "insert into category (person_id, group_id, parent_id, name)"
                " values (%s, %s, null, %s) returning id",
                (person_id, group_id, name),
            ).fetchone()[0]
            for child in children:
                conn.execute(
                    "insert into category (person_id, group_id, parent_id, name)"
                    " values (%s, %s, %s, %s)",
                    (person_id, group_id, parent_id, child),
                )
    return list_categories(conn, user)


@router.patch("/{category_id}")
def rename_category(category_id: UUID, body: CategoryPatch, conn: Conn, user: User) -> CategoryOut:
    if _visible(conn, category_id, user.person_id) is None:
        raise _not_found()
    try:
        row = conn.execute(
            "update category set name = %s where id = %s returning id, name, parent_id, group_id",
            (body.name, category_id),
        ).fetchone()
    except psycopg.errors.UniqueViolation:
        raise HTTPException(status_code=409, detail=DUPLICATE) from None
    return _out(row)


@router.delete("/{category_id}", status_code=204)
def delete_category(category_id: UUID, conn: Conn, user: User) -> Response:
    if _visible(conn, category_id, user.person_id) is None:
        raise _not_found()
    has_children = conn.execute(
        "select 1 from category where parent_id = %s limit 1", (category_id,)
    ).fetchone()
    if has_children:
        raise HTTPException(status_code=409, detail=HAS_CHILDREN)
    try:
        conn.execute("delete from category where id = %s", (category_id,))
    except psycopg.errors.ForeignKeyViolation:  # filha criada no meio do caminho
        raise HTTPException(status_code=409, detail=HAS_CHILDREN) from None
    return Response(status_code=204)
