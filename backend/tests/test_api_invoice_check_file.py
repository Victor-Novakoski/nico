from datetime import date
from uuid import uuid4

import psycopg
from test_api_invoices import URL, buy, me, new_method

LIMIT = 1024 * 1024


def check(client, method, data: bytes, month="2026/1"):
    return client.post(
        f"{URL}/{method}/invoices/{month}/check", files={"file": ("fatura.csv", data)}
    )


def csv(*rows: str) -> bytes:
    return "\n".join(["data;descricao;valor", *rows]).encode()


def rows_in(db_url) -> list[int]:
    with psycopg.connect(db_url) as conn:
        return [
            conn.execute(f"select count(*) from {table}").fetchone()[0]
            for table in ("purchase", "installment", "invoice")
        ]


def setup_invoice(client, db_url) -> tuple[str, str, str]:
    """Cartão que fecha dia 10, com uma compra que o banco tem e outra que só o Nico tem."""
    method = new_method(client)
    common = {"created_by": me(client), "shares": {me(client): 1}}
    bakery = buy(db_url, method, description="Padaria Sol", total_cents=1250, **common)
    other = buy(db_url, method, description="Só no Nico", total_cents=700, **common)
    return method, str(bakery), str(other)


def test_requires_login(client):
    assert check(client, uuid4(), csv()).status_code == 401


def test_full_case_with_csv(logged_client, db_url):
    client = logged_client
    method, bakery, other = setup_invoice(client, db_url)
    before = rows_in(db_url)

    response = check(
        client,
        method,
        csv(
            "05/01/2026;PAG*Padaria Sol;12,50",
            "06/01/2026;Posto Lua;80,00",
            "05/11/2025;Loja Mar 3/10;100,00",
            "07/01/2026;Estorno;-10,00",
        ),
    )

    assert response.status_code == 200
    bank_line = {"installment_number": 1, "installments": 1}
    line = {
        "date": "2026-01-05",
        "description": "Padaria Sol",
        "amount_cents": 1250,
        "purchase_date": "2026-01-05",
        **bank_line,
    }
    assert response.json() == {
        "statement_total_cents": 1250 + 8000 + 10000 - 1000,
        "invoice_total_cents": 1950,
        "matched": [
            {
                "line": line,
                "purchase_id": bakery,
                "description": "Padaria Sol",
                "amount_cents": 1250,
                "exact": True,
            }
        ],
        "missing": [
            {
                "date": "2025-11-05",
                "description": "Loja Mar",
                "amount_cents": 10000,
                "installment_number": 3,
                "installments": 10,
                "purchase_date": "2026-01-09",  # véspera do fechamento desta fatura
            },
            {
                "date": "2026-01-06",
                "description": "Posto Lua",
                "amount_cents": 8000,
                "purchase_date": "2026-01-06",
                **bank_line,
            },
        ],
        "extra": [
            {
                "purchase_id": other,
                "description": "Só no Nico",
                "purchase_date": "2026-01-05",
                "amount_cents": 700,
                **bank_line,
            }
        ],
        "credits": [
            {
                "date": "2026-01-07",
                "description": "Estorno",
                "amount_cents": 1000,
                "purchase_date": "2026-01-07",
                **bank_line,
            }
        ],
    }
    assert rows_in(db_url) == before


def test_full_case_with_ofx(logged_client, db_url):
    client = logged_client
    method, bakery, other = setup_invoice(client, db_url)
    data = (
        b"<OFX><BANKTRANLIST>"
        b"<STMTTRN><DTPOSTED>20260105<TRNAMT>-12.50<MEMO>Padaria Sol</STMTTRN>"
        b"<STMTTRN><DTPOSTED>20260106<TRNAMT>-80.00<MEMO>Posto Lua</STMTTRN>"
        b"</BANKTRANLIST></OFX>"
    )

    body = check(client, method, data).json()

    assert [m["purchase_id"] for m in body["matched"]] == [bakery]
    assert [line["description"] for line in body["missing"]] == ["Posto Lua"]
    assert [e["purchase_id"] for e in body["extra"]] == [other]
    assert body["statement_total_cents"] == 9250


def test_launching_the_missing_installment_solves_it(logged_client, db_url):
    client = logged_client
    method = new_method(client)
    data = csv("05/11/2025;Loja Mar - Parcela 3/10;100,00")
    empty = check(client, method, data).json()
    assert empty["invoice_total_cents"] == 0
    (line,) = empty["missing"]

    response = client.post(
        "/api/purchases",
        json={
            "id": str(uuid4()),
            "payment_method_id": method,
            "description": line["description"],
            "total_cents": line["amount_cents"],
            "purchase_date": line["purchase_date"],
            "installments": line["installments"],
            "first_installment": line["installment_number"],
            "amount_is": "parcela",
        },
    )
    assert response.status_code == 201

    body = check(client, method, data).json()
    assert body["missing"] == []
    assert body["extra"] == []
    assert [m["exact"] for m in body["matched"]] == [True]


def test_launch_date_falls_in_the_checked_invoice(logged_client):
    """Fechamento no dia 1 e vencimento no mês seguinte: a véspera cai no mês anterior."""
    client = logged_client
    method = new_method(client, closing_day=31, due_day=5)
    (line,) = check(client, method, csv("05/11/2025;Loja 2/3;1,00"), "2026/3").json()["missing"]
    # Fecha no último dia de fevereiro e vence em março.
    assert line["purchase_date"] == date(2026, 2, 27).isoformat()


def test_someone_elses_card_is_not_found(logged_client, db_url):
    with psycopg.connect(db_url) as conn:
        method = conn.execute(
            "with other as (insert into person (name) values ('Beltrana') returning id)"
            " insert into payment_method (name, owner_person_id, kind, closing_day, due_day)"
            " select 'Cartão Verde', id, 'credito', 10, 17 from other returning id"
        ).fetchone()[0]
    response = check(logged_client, method, b"x" * (LIMIT + 1))
    assert response.status_code == 404  # o dono é conferido antes de olhar o arquivo


def test_debit_has_no_invoice(logged_client):
    method = new_method(logged_client, kind="debito", closing_day=None, due_day=None)
    assert check(logged_client, method, csv()).status_code == 422


def test_big_file(logged_client):
    method = new_method(logged_client)
    response = check(logged_client, method, b"x" * (LIMIT + 1))
    assert response.status_code == 413
    assert "1 MB" in response.json()["detail"]
    assert check(logged_client, method, b"x" * LIMIT).status_code == 422


def test_bad_format_does_not_echo_the_file(logged_client, db_url):
    method = new_method(logged_client)
    before = rows_in(db_url)
    for data in (b"SEGREDO", csv("SEGREDO;SEGREDO;SEGREDO"), b"\x00SEGREDO"):
        response = check(logged_client, method, data)
        assert response.status_code == 422
        assert isinstance(response.json()["detail"], str)
        assert "SEGREDO" not in response.text
        assert "fatura.csv" not in response.text
    text_field = logged_client.post(
        f"{URL}/{method}/invoices/2026/1/check", data={"file": "SEGREDO"}
    )
    assert text_field.status_code == 422
    assert "SEGREDO" not in text_field.text
    assert rows_in(db_url) == before


def launch(client, method, line):
    response = client.post(
        "/api/purchases",
        json={
            "id": str(uuid4()),
            "payment_method_id": method,
            "description": line["description"],
            "total_cents": line["amount_cents"],
            "purchase_date": line["purchase_date"],
        },
    )
    assert response.status_code == 201


def test_purchase_on_the_closing_day_is_launched_in_this_invoice(logged_client):
    """O banco pôs nesta fatura; pelo cálculo cairia em outra. Não pode continuar faltando."""
    client = logged_client
    method = new_method(client)  # fecha dia 10
    data = csv("10/01/2026;Loja Mar;30,00", "05/12/2025;Loja Lua;20,00", "20/12/2025;Pão;5,00")
    missing = check(client, method, data).json()["missing"]
    assert {line["description"]: line["purchase_date"] for line in missing} == {
        "Loja Mar": "2026-01-09",
        "Loja Lua": "2025-12-10",
        "Pão": "2025-12-20",
    }
    for line in missing:
        launch(client, method, line)

    body = check(client, method, data).json()
    assert (body["missing"], body["extra"], len(body["matched"])) == ([], [], 3)


def test_paying_the_last_invoice_does_not_change_the_total(logged_client):
    method = new_method(logged_client)
    data = csv(
        "05/01/2026;Padaria;12,50",
        "06/01/2026;Mercado;50,00",
        "07/01/2026;Livro;40,00",
        "03/01/2026;Pagamento recebido;-900,00",
        "04/01/2026;Estorno Loja;-10,00",
    )
    body = check(logged_client, method, data).json()
    assert body["statement_total_cents"] == 9250
    assert len(body["credits"]) == 2


def test_file_from_another_month_is_refused(logged_client):
    method = new_method(logged_client)
    data = csv("05/10/2025;Padaria;12,50", "06/10/2025;Mercado;50,00", "05/01/2026;Pão;5,00")
    response = check(logged_client, method, data)
    assert response.status_code == 422
    assert "outro mês" in response.json()["detail"]
