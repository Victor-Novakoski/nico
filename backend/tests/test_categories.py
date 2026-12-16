"""Cadastro de categorias (decisões 011 e 013). Dados inventados."""

from types import SimpleNamespace

import pytest
from test_api_groups import _create, _join, _login, _make_user


@pytest.fixture
def world(client, db_url):
    """Ana (dona do grupo) e Bia no grupo; Caio de fora."""
    from nico.app import app

    ids = {n: _make_user(db_url, n) for n in ("Ana", "Bia", "Caio")}
    c = {n: _login(app, n) for n in ids}
    group = _create(c["Ana"])
    _join(db_url, group, ids["Bia"])
    return SimpleNamespace(c=c, group=group)


def _make(client, name, **extra):
    return client.post("/api/categories", json={"name": name, **extra})


def test_create_root_child_and_tree(logged_client):
    root = _make(logged_client, "Casa")
    assert root.status_code == 201
    assert root.json()["group_id"] is None and root.json()["children"] == []
    child = _make(logged_client, "Luz", parent_id=root.json()["id"])
    assert child.status_code == 201
    assert child.json()["parent_id"] == root.json()["id"]
    _make(logged_client, "Alimentação")
    tree = logged_client.get("/api/categories").json()
    assert [n["name"] for n in tree] == ["Alimentação", "Casa"]
    assert [n["name"] for n in tree[1]["children"]] == ["Luz"]


def test_third_level_is_422(logged_client):
    root = _make(logged_client, "Casa").json()
    child = _make(logged_client, "Luz", parent_id=root["id"]).json()
    assert _make(logged_client, "Bandeira", parent_id=child["id"]).status_code == 422


def test_duplicate_name_is_409_ignoring_case(logged_client):
    root = _make(logged_client, "Casa").json()
    assert _make(logged_client, "casa").status_code == 409
    assert _make(logged_client, "Luz", parent_id=root["id"]).status_code == 201
    assert _make(logged_client, "LUZ", parent_id=root["id"]).status_code == 409
    # O mesmo nome em outro pai é permitido.
    assert _make(logged_client, "Luz").status_code == 201


def test_rename_and_conflict(logged_client):
    a = _make(logged_client, "Casa").json()
    _make(logged_client, "Lazer")
    ok = logged_client.patch(f"/api/categories/{a['id']}", json={"name": "Moradia"})
    assert ok.status_code == 200 and ok.json()["name"] == "Moradia"
    clash = logged_client.patch(f"/api/categories/{a['id']}", json={"name": "lazer"})
    assert clash.status_code == 409


def test_delete_with_child_is_409_then_204(logged_client):
    root = _make(logged_client, "Casa").json()
    child = _make(logged_client, "Luz", parent_id=root["id"]).json()
    blocked = logged_client.delete(f"/api/categories/{root['id']}")
    assert blocked.status_code == 409
    assert logged_client.delete(f"/api/categories/{child['id']}").status_code == 204
    assert logged_client.delete(f"/api/categories/{root['id']}").status_code == 204
    assert logged_client.get("/api/categories").json() == []


def test_personal_category_is_isolated(world):
    cat = _make(world.c["Ana"], "Casa").json()
    assert world.c["Bia"].get("/api/categories").json() == []
    url = f"/api/categories/{cat['id']}"
    assert world.c["Bia"].patch(url, json={"name": "X"}).status_code == 404
    assert world.c["Bia"].delete(url).status_code == 404
    assert _make(world.c["Bia"], "Luz", parent_id=cat["id"]).status_code == 404


def test_group_category_visible_to_members_only(world):
    cat = _make(world.c["Ana"], "Mercado", group_id=world.group)
    assert cat.status_code == 201 and cat.json()["group_id"] == world.group
    bia = world.c["Bia"].get("/api/categories").json()
    assert [n["name"] for n in bia] == ["Mercado"]
    assert world.c["Caio"].get("/api/categories").json() == []
    url = f"/api/categories/{cat.json()['id']}"
    assert world.c["Caio"].patch(url, json={"name": "X"}).status_code == 404
    assert world.c["Caio"].delete(url).status_code == 404
    assert world.c["Bia"].patch(url, json={"name": "Feira"}).status_code == 200
    assert world.c["Bia"].delete(url).status_code == 204


def test_group_create_requires_membership(world):
    assert _make(world.c["Caio"], "Mercado", group_id=world.group).status_code == 404


def test_parent_of_other_scope_is_refused(world):
    personal = _make(world.c["Ana"], "Casa").json()
    shared = _make(world.c["Ana"], "Mercado", group_id=world.group).json()
    mixed = _make(world.c["Ana"], "Luz", parent_id=personal["id"], group_id=world.group)
    assert mixed.status_code == 422
    mixed = _make(world.c["Ana"], "Feira", parent_id=shared["id"])
    assert mixed.status_code == 422
    ok = _make(world.c["Bia"], "Feira", parent_id=shared["id"], group_id=world.group)
    assert ok.status_code == 201


def _defaults(client, group_id=None):
    body = {} if group_id is None else {"group_id": group_id}
    return client.post("/api/categories/defaults", json=body)


def _names(tree):
    return {n["name"]: n for n in tree}


def _total(tree):
    return sum(1 + len(n["children"]) for n in tree)


ROOTS = {"Alimentação", "Transporte", "Casa", "Saúde", "Lazer"}


def test_defaults_fill_empty_personal_scope(logged_client):
    res = logged_client.post("/api/categories/defaults")
    assert res.status_code == 200
    roots = _names(res.json())
    assert set(roots) == ROOTS
    assert [n["name"] for n in roots["Transporte"]["children"]] == ["Combustível"]
    assert _total(res.json()) == 6
    assert logged_client.get("/api/categories").json() == res.json()


def test_defaults_second_call_does_not_duplicate(logged_client):
    first = _defaults(logged_client).json()
    second = _defaults(logged_client)
    assert second.status_code == 200
    assert second.json() == first
    assert _total(second.json()) == 6


def test_defaults_skip_when_personal_scope_has_category(logged_client):
    _make(logged_client, "Mercado")
    res = _defaults(logged_client)
    assert res.status_code == 200
    assert [n["name"] for n in res.json()] == ["Mercado"]


def test_group_defaults_by_member(world):
    res = _defaults(world.c["Bia"], world.group)
    assert res.status_code == 200
    assert set(_names(res.json())) == ROOTS
    assert all(n["group_id"] == world.group for n in res.json())
    # Outro membro chamando de novo não duplica.
    assert _defaults(world.c["Ana"], world.group).json() == res.json()


def test_group_defaults_refuse_non_member(world):
    res = _defaults(world.c["Caio"], world.group)
    assert res.status_code == 404
    assert res.json()["detail"] == "Grupo não encontrado"


def test_personal_defaults_leave_group_alone(world):
    _make(world.c["Ana"], "Mercado", group_id=world.group)
    assert _defaults(world.c["Ana"]).status_code == 200
    bia = world.c["Bia"].get("/api/categories").json()
    assert [n["name"] for n in bia] == ["Mercado"]
    ana = _names(world.c["Ana"].get("/api/categories").json())
    assert ROOTS <= set(ana) and "Mercado" in ana


def test_requires_login(client):
    assert client.get("/api/categories").status_code == 401
