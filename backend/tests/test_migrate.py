import os
import uuid

import psycopg
import pytest
from psycopg import errors

from nico.migrate import migrate

URL = os.environ.get("NICO_TEST_DATABASE_URL")

pytestmark = pytest.mark.skipif(not URL, reason="NICO_TEST_DATABASE_URL não definida")

TABLES = {
    "person",
    "category",
    "category_rule",
    "payment_method",
    "payment_method_alias",
    "invoice",
    "purchase",
    "installment",
    "purchase_share",
    "app_user",
    "expense_group",
    "group_member",
    "group_invite",
    "settlement",
    "recurring_bill",
    "recurring_bill_share",
    "bill_payment",
    "recurring_income",
    "income",
    "schema_migrations",
}


@pytest.fixture
def conn(db_url):
    with psycopg.connect(db_url, autocommit=True) as c:
        yield c


def _person(c) -> uuid.UUID:
    return c.execute("insert into person (name) values ('Ana') returning id").fetchone()[0]


def _method(c, person, kind="credito", closing=10, due=17, name=None) -> uuid.UUID:
    return c.execute(
        "insert into payment_method (owner_person_id, name, kind, closing_day, due_day)"
        " values (%s, %s, %s, %s, %s) returning id",
        (person, name or f"m-{uuid.uuid4()}", kind, closing, due),
    ).fetchone()[0]


def _purchase(c, person, method, total=1000, purchase_id=None) -> uuid.UUID:
    pid = purchase_id or uuid.uuid4()
    c.execute(
        "insert into purchase (id, description, total_cents, purchase_date,"
        " payment_method_id, created_by_person_id)"
        " values (%s, 'mercado', %s, '2026-01-05', %s, %s)",
        (pid, total, method, person),
    )
    return pid


def test_migrate_is_idempotent(conn):
    assert migrate(URL) == []
    rows = conn.execute("select name from schema_migrations").fetchall()
    assert rows == [
        ("001_init.sql",),
        ("002_grupos.sql",),
        ("003_escopo.sql",),
        ("004_apelido_por_dono.sql",),
        ("005_contas_fixas.sql",),
        ("006_renda.sql",),
        ("007_convite_de_membro.sql",),
        ("008_sessao_revogavel.sql",),
        ("009_categorias.sql",),
        ("010_login_por_email.sql",),
        ("011_parcela_inicial.sql",),
        ("012_meio_arquivado.sql",),
    ]
    tables = {
        r[0] for r in conn.execute("select tablename from pg_tables where schemaname = 'public'")
    }
    assert tables == TABLES


def test_first_run_reports_applied_file():
    with psycopg.connect(URL, autocommit=True) as setup:
        setup.execute("drop schema public cascade")
        setup.execute("create schema public")
    assert migrate(URL) == [
        "001_init.sql",
        "002_grupos.sql",
        "003_escopo.sql",
        "004_apelido_por_dono.sql",
        "005_contas_fixas.sql",
        "006_renda.sql",
        "007_convite_de_membro.sql",
        "008_sessao_revogavel.sql",
        "009_categorias.sql",
        "010_login_por_email.sql",
        "011_parcela_inicial.sql",
        "012_meio_arquivado.sql",
    ]


def test_negative_total_is_rejected(conn):
    p = _person(conn)
    m = _method(conn, p)
    with pytest.raises(errors.CheckViolation):
        _purchase(conn, p, m, total=-1)


def test_first_installment_stays_within_installments(conn):
    p = _person(conn)
    pid = _purchase(conn, p, _method(conn, p))
    row = conn.execute("select first_installment from purchase where id = %s", (pid,)).fetchone()
    assert row == (1,)
    for first in (0, 2):
        with pytest.raises(errors.CheckViolation):
            conn.execute("update purchase set first_installment = %s where id = %s", (first, pid))


def test_credit_requires_both_days(conn):
    p = _person(conn)
    with pytest.raises(errors.CheckViolation):
        _method(conn, p, "credito", closing=None, due=None)
    with pytest.raises(errors.CheckViolation):
        _method(conn, p, "credito", closing=10, due=None)


@pytest.mark.parametrize("kind", ["debito", "pix", "dinheiro"])
def test_cash_kinds_reject_days_and_accept_null(conn, kind):
    p = _person(conn)
    with pytest.raises(errors.CheckViolation):
        _method(conn, p, kind, closing=10, due=17)
    _method(conn, p, kind, closing=None, due=None)


def test_unknown_kind_is_rejected(conn):
    p = _person(conn)
    with pytest.raises(errors.CheckViolation):
        _method(conn, p, "cheque", closing=None, due=None)


def _alias(conn, method_id, alias):
    conn.execute(
        "insert into payment_method_alias (payment_method_id, owner_person_id, alias)"
        " select id, owner_person_id, %s from payment_method where id = %s",
        (alias, method_id),
    )


def test_alias_is_unique_per_owner_ignoring_case(conn):
    p = _person(conn)
    m1 = _method(conn, p)
    m2 = _method(conn, p)
    _alias(conn, m1, "Roxinho")
    with pytest.raises(errors.UniqueViolation):
        _alias(conn, m2, "roxinho")


def test_same_alias_for_different_owners(conn):
    _alias(conn, _method(conn, _person(conn)), "nubank")
    _alias(conn, _method(conn, _person(conn)), "Nubank")


def test_alias_owner_must_be_the_method_owner(conn):
    method = _method(conn, _person(conn))
    stranger = _person(conn)
    with pytest.raises(errors.ForeignKeyViolation):
        conn.execute(
            "insert into payment_method_alias (payment_method_id, owner_person_id, alias)"
            " values (%s, %s, 'alheio')",
            (method, stranger),
        )


def test_invoice_only_for_credit_and_unique_per_month(conn):
    p = _person(conn)
    credit = _method(conn, p)
    debit = _method(conn, p, "debito", None, None)
    sql = (
        "insert into invoice (payment_method_id, year, month, closing_date, due_date)"
        " values (%s, 2026, 2, '2026-02-10', '2026-02-17')"
    )
    with pytest.raises(errors.ForeignKeyViolation):
        conn.execute(sql, (debit,))
    conn.execute(sql, (credit,))
    with pytest.raises(errors.UniqueViolation):
        conn.execute(sql, (credit,))


def test_deleting_purchase_cascades_to_installments_and_shares(conn):
    p = _person(conn)
    m = _method(conn, p)
    inv = conn.execute(
        "insert into invoice (payment_method_id, year, month, closing_date, due_date)"
        " values (%s, 2026, 2, '2026-02-10', '2026-02-17') returning id",
        (m,),
    ).fetchone()[0]
    pid = _purchase(conn, p, m)
    conn.execute(
        "insert into installment (purchase_id, invoice_id, number, amount_cents)"
        " values (%s, %s, 1, 1000)",
        (pid, inv),
    )
    conn.execute(
        "insert into purchase_share (purchase_id, person_id, weight) values (%s, %s, 1)",
        (pid, p),
    )
    with pytest.raises(errors.CheckViolation):
        conn.execute(
            "insert into purchase_share (purchase_id, person_id, weight) values (%s, %s, 0)",
            (pid, _person(conn)),
        )
    conn.execute("delete from purchase where id = %s", (pid,))
    assert conn.execute("select count(*) from installment").fetchone()[0] == 0
    assert conn.execute("select count(*) from purchase_share").fetchone()[0] == 0
    # fatura e pessoa continuam
    assert conn.execute("select count(*) from invoice").fetchone()[0] == 1
    assert conn.execute("select count(*) from person").fetchone()[0] >= 1


def test_default_method_is_nullable_and_cleared_when_method_deleted(conn):
    p = _person(conn)
    m = _method(conn, p, "pix", None, None)
    uid = conn.execute(
        "insert into app_user (person_id, email, password_hash, default_method_id)"
        " values (%s, 'ana@example.com', 'hash', %s) returning id",
        (p, m),
    ).fetchone()[0]
    row = conn.execute("select ai_enabled from app_user where id = %s", (uid,)).fetchone()
    assert row == (False,)
    conn.execute("delete from payment_method where id = %s", (m,))
    row = conn.execute("select default_method_id from app_user where id = %s", (uid,)).fetchone()
    assert row == (None,)
    with pytest.raises(errors.UniqueViolation):
        conn.execute(
            "insert into app_user (person_id, email, password_hash) values (%s, %s, 'x')",
            (p, "ana@example.com"),
        )


def test_email_column_is_unique_ignoring_case(conn):
    insert = "insert into app_user (person_id, email, password_hash) values (%s, %s, 'x')"
    conn.execute(insert, (_person(conn), "ana@example.com"))
    with pytest.raises(errors.UniqueViolation) as exc:
        conn.execute(insert, (_person(conn), "ANA@Example.com"))
    assert exc.value.diag.constraint_name == "app_user_email_key"


def _group(c, person, name="Casa") -> uuid.UUID:
    return c.execute(
        "insert into expense_group (name, created_by_person_id) values (%s, %s) returning id",
        (name, person),
    ).fetchone()[0]


def _member(c, group, person, role="membro"):
    c.execute(
        "insert into group_member (group_id, person_id, role) values (%s, %s, %s)",
        (group, person, role),
    )


def test_member_defaults_and_repeated_member_is_rejected(conn):
    p = _person(conn)
    g = _group(conn, p)
    _member(conn, g, p, "dono")
    row = conn.execute(
        "select show_expenses, show_income from group_member where group_id = %s", (g,)
    ).fetchone()
    assert row == ("grupo", False)
    with pytest.raises(errors.UniqueViolation):
        _member(conn, g, p)


def test_empty_group_name_is_rejected(conn):
    p = _person(conn)
    with pytest.raises(errors.CheckViolation):
        _group(conn, p, "  ")


def _invite(c, group, person, token_hash):
    c.execute(
        "insert into group_invite (group_id, token_hash, expires_at, created_by_person_id)"
        " values (%s, %s, now() + interval '1 day', %s)",
        (group, token_hash, person),
    )


def test_repeated_token_hash_is_rejected(conn):
    p = _person(conn)
    g = _group(conn, p)
    _invite(conn, g, p, "hash-a")
    with pytest.raises(errors.UniqueViolation):
        _invite(conn, g, p, "hash-a")


def _settlement(c, group, from_p, to_p, amount=500):
    c.execute(
        "insert into settlement (group_id, from_person_id, to_person_id, amount_cents,"
        " paid_on, created_by_person_id) values (%s, %s, %s, %s, '2026-02-01', %s)",
        (group, from_p, to_p, amount, from_p),
    )


def test_settlement_to_self_or_zero_is_rejected(conn):
    a = _person(conn)
    b = _person(conn)
    g = _group(conn, a)
    with pytest.raises(errors.CheckViolation):
        _settlement(conn, g, a, a)
    with pytest.raises(errors.CheckViolation):
        _settlement(conn, g, a, b, amount=0)
    _settlement(conn, g, a, b)


def test_deleting_group_cascades(conn):
    a = _person(conn)
    b = _person(conn)
    g = _group(conn, a)
    _member(conn, g, a, "dono")
    _invite(conn, g, a, "hash-b")
    _settlement(conn, g, a, b)
    conn.execute("delete from expense_group where id = %s", (g,))
    for t in ("group_member", "group_invite", "settlement"):
        assert conn.execute(f"select count(*) from {t}").fetchone()[0] == 0


def _bill(c, person, method, due_day=10, **extra) -> uuid.UUID:
    cols = {"name": "Internet", "due_day": due_day, "payment_method_id": method}
    cols["created_by_person_id"] = person
    cols.update(extra)
    names = ", ".join(cols)
    marks = ", ".join(["%s"] * len(cols))
    return c.execute(
        f"insert into recurring_bill ({names}) values ({marks}) returning id",
        tuple(cols.values()),
    ).fetchone()[0]


def _bill_setup(c):
    p = _person(c)
    return p, _method(c, p)


def test_bill_defaults_and_nullable_amount(conn):
    p, m = _bill_setup(conn)
    b = _bill(conn, p, m)
    row = conn.execute(
        "select active, amount_cents, group_id from recurring_bill where id = %s", (b,)
    ).fetchone()
    assert row == (True, None, None)
    _bill(conn, p, m, amount_cents=0)


@pytest.mark.parametrize("day", [0, 32])
def test_bill_due_day_out_of_range_is_rejected(conn, day):
    p, m = _bill_setup(conn)
    with pytest.raises(errors.CheckViolation):
        _bill(conn, p, m, due_day=day)


def test_bill_installments_require_start(conn):
    p, m = _bill_setup(conn)
    with pytest.raises(errors.CheckViolation):
        _bill(conn, p, m, installments_total=6)
    with pytest.raises(errors.CheckViolation):
        _bill(conn, p, m, installments_total=6, start_year=2026)
    with pytest.raises(errors.CheckViolation):
        _bill(conn, p, m, installments_total=6, start_year=2026, start_month=13)
    with pytest.raises(errors.CheckViolation):
        _bill(conn, p, m, installments_total=0, start_year=2026, start_month=1)
    _bill(conn, p, m, installments_total=6, start_year=2026, start_month=1)


def test_bill_share_weight_and_cascade(conn):
    p, m = _bill_setup(conn)
    b = _bill(conn, p, m)
    with pytest.raises(errors.CheckViolation):
        conn.execute(
            "insert into recurring_bill_share (bill_id, person_id, weight) values (%s, %s, 0)",
            (b, p),
        )
    conn.execute(
        "insert into recurring_bill_share (bill_id, person_id, weight) values (%s, %s, 1)",
        (b, p),
    )
    conn.execute("delete from recurring_bill where id = %s", (b,))
    assert conn.execute("select count(*) from recurring_bill_share").fetchone()[0] == 0


def _pay(c, bill, purchase, year=2026, month=3, amount=1000):
    c.execute(
        "insert into bill_payment (bill_id, year, month, purchase_id, amount_cents)"
        " values (%s, %s, %s, %s, %s)",
        (bill, year, month, purchase, amount),
    )


def test_same_month_paid_twice_is_rejected(conn):
    p, m = _bill_setup(conn)
    b = _bill(conn, p, m)
    _pay(conn, b, _purchase(conn, p, m))
    with pytest.raises(errors.UniqueViolation):
        _pay(conn, b, _purchase(conn, p, m))
    _pay(conn, b, _purchase(conn, p, m), month=4)
    with pytest.raises(errors.CheckViolation):
        _pay(conn, b, _purchase(conn, p, m), month=13)


def test_deleting_purchase_deletes_payment(conn):
    p, m = _bill_setup(conn)
    b = _bill(conn, p, m)
    pur = _purchase(conn, p, m)
    _pay(conn, b, pur)
    conn.execute("delete from purchase where id = %s", (pur,))
    assert conn.execute("select count(*) from bill_payment").fetchone()[0] == 0
    assert conn.execute("select count(*) from recurring_bill").fetchone()[0] == 1


def _recurring_income(c, person, **extra) -> uuid.UUID:
    cols = {"person_id": person, "name": "Salário", "day": 5}
    cols.update(extra)
    names = ", ".join(cols)
    marks = ", ".join(["%s"] * len(cols))
    return c.execute(
        f"insert into recurring_income ({names}) values ({marks}) returning id",
        tuple(cols.values()),
    ).fetchone()[0]


def _income(c, person, **extra) -> uuid.UUID:
    cols = {
        "id": uuid.uuid4(),
        "person_id": person,
        "description": "Freela",
        "amount_cents": 5000,
        "received_on": "2026-03-05",
    }
    cols.update(extra)
    names = ", ".join(cols)
    marks = ", ".join(["%s"] * len(cols))
    c.execute(f"insert into income ({names}) values ({marks})", tuple(cols.values()))
    return cols["id"]


def test_recurring_income_defaults_and_nullable_amount(conn):
    p = _person(conn)
    r = _recurring_income(conn, p)
    row = conn.execute(
        "select active, amount_cents from recurring_income where id = %s", (r,)
    ).fetchone()
    assert row == (True, None)
    _recurring_income(conn, p, amount_cents=300000)


def test_recurring_income_zero_amount_empty_name_and_bad_day_are_rejected(conn):
    p = _person(conn)
    with pytest.raises(errors.CheckViolation):
        _recurring_income(conn, p, amount_cents=0)
    with pytest.raises(errors.CheckViolation):
        _recurring_income(conn, p, name="  ")
    for day in (0, 32):
        with pytest.raises(errors.CheckViolation):
            _recurring_income(conn, p, day=day)


def test_income_defaults_and_zero_amount_is_rejected(conn):
    p = _person(conn)
    i = _income(conn, p)
    row = conn.execute("select status from income where id = %s", (i,)).fetchone()
    assert row == ("pendente",)
    with pytest.raises(errors.CheckViolation):
        _income(conn, p, amount_cents=0)
    with pytest.raises(errors.CheckViolation):
        _income(conn, p, status="outro")


def test_income_repeated_client_id_is_rejected(conn):
    p = _person(conn)
    i = _income(conn, p)
    with pytest.raises(errors.UniqueViolation):
        _income(conn, p, id=i)


def test_same_month_of_recurring_income_received_twice_is_rejected(conn):
    p = _person(conn)
    r = _recurring_income(conn, p)
    _income(conn, p, recurring_income_id=r, year=2026, month=3)
    with pytest.raises(errors.UniqueViolation):
        _income(conn, p, recurring_income_id=r, year=2026, month=3)
    _income(conn, p, recurring_income_id=r, year=2026, month=4)
    with pytest.raises(errors.CheckViolation):
        _income(conn, p, recurring_income_id=r, year=2026, month=13)
    # avulsas (sem renda fixa) não se atropelam
    _income(conn, p)
    _income(conn, p)


def test_income_linked_to_recurring_requires_year_and_month(conn):
    p = _person(conn)
    r = _recurring_income(conn, p)
    with pytest.raises(errors.CheckViolation):
        _income(conn, p, recurring_income_id=r)
    with pytest.raises(errors.CheckViolation):
        _income(conn, p, recurring_income_id=r, year=2026)
