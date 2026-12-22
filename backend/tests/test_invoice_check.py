"""Faturas inventadas: cartão que fecha dia 10 e vence dia 17."""

import json

import pytest

from nico.invoice_check import main

SECRET_WORDS = ["Padaria Inventada", "Loja Ficticia", "Mercado Imaginario", "Taxa IOF exterior"]


def line(day, description, cents, installment=None):
    data = {"date": day, "description": description, "amount_cents": cents}
    if installment:
        data["installment"] = installment
    return data


def write(folder, month, lines, total=None, card="azul", closing_day=10):
    data = {
        "closing_date": f"2026-{month:02d}-{closing_day:02d}",
        "due_date": f"2026-{month:02d}-17",
        "total_cents": sum(x["amount_cents"] for x in lines) if total is None else total,
        "lines": lines,
    }
    (folder / f"{card}-2026-{month:02d}.json").write_text(json.dumps(data), encoding="utf-8")


def run(folder, capsys):
    code = main([str(folder)])
    captured = capsys.readouterr()
    return code, captured.out + captured.err


def assert_nothing_leaks(output, *amounts):
    for word in SECRET_WORDS:
        assert word not in output
        assert word.split()[0].lower() not in output.lower()
    for amount in amounts:
        assert str(amount) not in output


def three_months(folder, **changes):
    """100,00 em 3x (33,34 + 33,33 + 33,33) e uma compra à vista por mês."""
    months = {
        10: [
            line("2026-09-20", "Loja Ficticia 1/3", 3334, "1/3"),
            line("2026-10-02", "Padaria Inventada", 4321),
        ],
        11: [
            line("2026-09-20", "Loja Ficticia 2/3", 3333, "2/3"),
            line("2026-10-15", "Mercado Imaginario", 8765),
        ],
        12: [line("2026-09-20", "Loja Ficticia 3/3", 3333, "3/3")],
    }
    for month, lines in months.items():
        write(folder, month, changes.get(f"m{month}", lines))
    return months


def test_matching_invoices_are_ok(tmp_path, capsys):
    three_months(tmp_path)
    code, output = run(tmp_path, capsys)
    assert code == 0
    assert output.splitlines() == ["azul-2026-10: ok", "azul-2026-11: ok", "azul-2026-12: ok"]


def test_purchase_on_closing_day_in_the_wrong_invoice(tmp_path, capsys):
    # O banco pôs a compra do dia do fechamento na fatura que fechou; o Nico põe na seguinte.
    write(tmp_path, 10, [line("2026-10-10", "Padaria Inventada", 4321)])
    write(tmp_path, 11, [line("2026-10-15", "Mercado Imaginario", 8765)])
    code, output = run(tmp_path, capsys)
    assert code == 1
    assert output.splitlines() == [
        "azul-2026-10: diferença de 4321 centavos (Nico a menos);"
        " causa provável: compra no dia do fechamento",
        "azul-2026-11: diferença de 4321 centavos (Nico a mais);"
        " causa provável: compra no dia do fechamento",
    ]
    assert_nothing_leaks(output, 8765, 13086)


def test_iof_is_listed_as_charge(tmp_path, capsys):
    write(
        tmp_path,
        10,
        [
            line("2026-10-02", "Padaria Inventada", 4321),
            line("2026-10-02", "Taxa IOF exterior", 151),
        ],
    )
    code, output = run(tmp_path, capsys)
    assert code == 1
    assert output.strip() == (
        "azul-2026-10: diferença de 151 centavos (Nico a menos);"
        " causa provável: encargo que o Nico não modela (IOF)"
    )
    assert_nothing_leaks(output, 4321, 4472)


def test_cent_in_the_last_installment(tmp_path, capsys):
    three_months(
        tmp_path,
        m10=[line("2026-09-20", "Loja Ficticia 1/3", 3333, "1/3")],
        m12=[line("2026-09-20", "Loja Ficticia 3/3", 3334, "3/3")],
    )
    code, output = run(tmp_path, capsys)
    assert code == 1
    lines = output.splitlines()
    assert lines[0].startswith("azul-2026-10: diferença de 1 centavo (Nico a mais)")
    assert lines[2].startswith("azul-2026-12: diferença de 1 centavo (Nico a menos)")
    assert "centavo da parcela" in lines[0] and "centavo da parcela" in lines[2]
    assert_nothing_leaks(output, 3333, 3334)


def test_missing_installment_and_printed_total(tmp_path, capsys):
    three_months(tmp_path, m11=[line("2026-10-15", "Mercado Imaginario", 8765)])
    write(tmp_path, 12, [line("2026-09-20", "Loja Ficticia 3/3", 3333, "3/3")], total=9999)
    code, output = run(tmp_path, capsys)
    assert code == 1
    assert "parcela que o Nico calcula e não está na fatura" in output.splitlines()[1]
    assert "total impresso não é a soma das linhas" in output.splitlines()[2]
    # A diferença de um mês com uma só linha faltando é, por definição, o valor dela.
    assert_nothing_leaks(output, 8765, 9999)


def test_installment_of_an_older_purchase(tmp_path, capsys):
    # Compra de antes dos arquivos: só a parcela 5/6 aparece.
    write(tmp_path, 10, [line("2026-05-20", "Loja Ficticia PARC 05/06", 2500, "5/6")])
    assert run(tmp_path, capsys) == (0, "azul-2026-10: ok\n")


@pytest.mark.parametrize(
    "content",
    [
        '{"lines": [{"description": "Padaria Inventada", "amount_cents": 4321',
        json.dumps(["Padaria Inventada", 4321]),
        json.dumps(
            {
                "closing_date": "Padaria Inventada",
                "due_date": "2026-10-17",
                "total_cents": "43,21",
                "lines": [{"date": "4321", "description": 4321, "Loja Ficticia": 4321}],
            }
        ),
        json.dumps(
            {
                "closing_date": "2026-10-10",
                "due_date": "2026-10-17",
                "total_cents": 4321,
                "lines": [line("2026-10-02", "Padaria Inventada", 4321, "Loja Ficticia")],
            }
        ),
    ],
)
def test_invalid_file_message_has_no_content(tmp_path, capsys, content):
    (tmp_path / "azul-2026-10.json").write_text(content, encoding="utf-8")
    code, output = run(tmp_path, capsys)
    assert code == 1
    assert output.startswith("azul-2026-10.json: arquivo inválido: ")
    assert_nothing_leaks(output, 4321, "43,21")


def test_month_in_the_name_must_be_the_due_month(tmp_path, capsys):
    write(tmp_path, 10, [])
    (tmp_path / "azul-2026-10.json").rename(tmp_path / "azul-2026-09.json")
    code, output = run(tmp_path, capsys)
    assert code == 1
    assert "mês do vencimento" in output


def test_empty_folder_is_not_ok(tmp_path, capsys):
    assert run(tmp_path, capsys)[0] == 1
