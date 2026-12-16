import uuid

import psycopg
import pytest
from psycopg import errors


@pytest.fixture
def conn(db_url):
    with psycopg.connect(db_url, autocommit=True) as c:
        yield c


def _person(conn, name="Ana"):
    return conn.execute("insert into person (name) values (%s) returning id", (name,)).fetchone()[0]


def _group(conn, creator, name="Casa"):
    return conn.execute(
        "insert into expense_group (name, created_by_person_id) values (%s, %s) returning id",
        (name, creator),
    ).fetchone()[0]


def _cat(conn, name, person=None, group=None, parent=None):
    return conn.execute(
        "insert into category (person_id, group_id, parent_id, name) values (%s, %s, %s, %s)"
        " returning id",
        (person, group, parent, name),
    ).fetchone()[0]


def _purchase(conn, person, category):
    method = conn.execute(
        "insert into payment_method (owner_person_id, name, kind) values (%s, 'Pix', 'pix')"
        " returning id",
        (person,),
    ).fetchone()[0]
    pid = uuid.uuid4()
    conn.execute(
        "insert into purchase (id, description, total_cents, purchase_date, payment_method_id,"
        " created_by_person_id, category_id) values (%s, 'pão', 500, '2026-01-10', %s, %s, %s)",
        (pid, method, person, category),
    )
    return pid


def test_duplicate_name_same_scope_and_parent_is_rejected_case_insensitive(conn):
    p = _person(conn)
    _cat(conn, "Mercado", person=p)
    with pytest.raises(errors.UniqueViolation):
        _cat(conn, "mercado", person=p)


def test_duplicate_name_under_same_parent_is_rejected(conn):
    p = _person(conn)
    root = _cat(conn, "Casa", person=p)
    _cat(conn, "Luz", person=p, parent=root)
    with pytest.raises(errors.UniqueViolation):
        _cat(conn, "LUZ", person=p, parent=root)


def test_same_name_in_different_scopes_or_parents_is_accepted(conn):
    a = _person(conn, "Ana")
    b = _person(conn, "Bia")
    g = _group(conn, a)
    root = _cat(conn, "Casa", person=a)
    _cat(conn, "Luz", person=a, parent=root)
    _cat(conn, "Luz", person=a)  # outro pai (raiz)
    _cat(conn, "Casa", person=b)
    _cat(conn, "Casa", group=g)


def test_empty_name_is_rejected(conn):
    p = _person(conn)
    with pytest.raises(errors.CheckViolation):
        _cat(conn, "   ", person=p)


def test_category_needs_exactly_one_scope(conn):
    p = _person(conn)
    g = _group(conn, p)
    with pytest.raises(errors.CheckViolation):
        _cat(conn, "Sem escopo")
    with pytest.raises(errors.CheckViolation):
        _cat(conn, "Dois escopos", person=p, group=g)


def test_deleting_category_nulls_purchase_category(conn):
    p = _person(conn)
    c = _cat(conn, "Mercado", person=p)
    pid = _purchase(conn, p, c)
    conn.execute("delete from category where id = %s", (c,))
    row = conn.execute("select category_id from purchase where id = %s", (pid,)).fetchone()
    assert row == (None,)


def test_deleting_category_with_child_is_rejected(conn):
    p = _person(conn)
    root = _cat(conn, "Casa", person=p)
    _cat(conn, "Luz", person=p, parent=root)
    with pytest.raises(errors.ForeignKeyViolation):
        conn.execute("delete from category where id = %s", (root,))


def test_rule_is_unique_per_scope_and_word_and_cascades(conn):
    p = _person(conn)
    other = _person(conn, "Bia")
    c = _cat(conn, "Mercado", person=p)
    sql = "insert into category_rule (word, category_id, person_id) values (%s, %s, %s)"
    conn.execute(sql, ("pao", c, p))
    with pytest.raises(errors.UniqueViolation):
        conn.execute(sql, ("pao", c, p))
    conn.execute(sql, ("pao", c, other))  # outro escopo aceita a mesma palavra
    with pytest.raises(errors.CheckViolation):
        conn.execute(sql, (" ", c, p))
    conn.execute("delete from category where id = %s", (c,))
    assert conn.execute("select count(*) from category_rule").fetchone() == (0,)


def test_rule_needs_exactly_one_scope(conn):
    p = _person(conn)
    g = _group(conn, p)
    c = _cat(conn, "Mercado", person=p)
    with pytest.raises(errors.CheckViolation):
        conn.execute("insert into category_rule (word, category_id) values ('pao', %s)", (c,))
    with pytest.raises(errors.CheckViolation):
        conn.execute(
            "insert into category_rule (word, category_id, person_id, group_id)"
            " values ('pao', %s, %s, %s)",
            (c, p, g),
        )
