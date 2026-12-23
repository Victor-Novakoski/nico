import random
import time
from datetime import date

import pytest

from nico.statement import Statement, StatementError, StatementLine, parse_statement


def csv(*rows: str, header: str = "data;descricao;valor") -> bytes:
    return "\n".join([header, *rows]).encode()


def only(data: bytes) -> StatementLine:
    (line,) = parse_statement(data).purchases
    return line


def ofx(*transactions: tuple[str, str, str], xml: bool = False) -> bytes:
    close = (lambda tag: f"</{tag}>") if xml else (lambda tag: "")
    body = "".join(
        f"<STMTTRN>\n<DTPOSTED>{day}{close('DTPOSTED')}\n<TRNAMT>{amount}{close('TRNAMT')}\n"
        f"<MEMO>{memo}{close('MEMO')}\n</STMTTRN>\n"
        for day, amount, memo in transactions
    )
    return f"OFXHEADER:100\n\n<OFX><BANKTRANLIST>\n{body}</BANKTRANLIST></OFX>".encode()


def test_simple_csv():
    assert parse_statement(csv("2026-12-01;Padaria Sol;12,50")) == Statement(
        [StatementLine(date(2026, 12, 1), "Padaria Sol", 1250, 1, 1)], []
    )


@pytest.mark.parametrize("delimiter", [",", ";", "\t"])
def test_delimiters_and_quotes(delimiter):
    data = delimiter.join(["date", "title", "amount"]) + "\n"
    data += delimiter.join(["2026-12-01", '"Loja, a; melhor"', "12.50"])
    assert only(data.encode()).description == "Loja, a; melhor"


@pytest.mark.parametrize(
    "header",
    [
        "Data;Descrição;Valor",
        "DATA DA COMPRA;Estabelecimento;Valor (R$)",
        "Data de Compra;Lançamento;VALOR (EM R$)",
        "data;Histórico;amount",
    ],
)
def test_header_names(header):
    assert only(csv("01/12/2026;Loja;1,00", header=header)).amount_cents == 100


def test_lines_before_header_and_extra_columns():
    data = csv(
        "01/12/26;x;Loja;1,00",
        "",
        header="Fatura do cartão\nCliente;Fulana\n\ndata;id;descricao;valor",
    )
    assert only(data) == StatementLine(date(2026, 12, 1), "Loja", 100)


@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "cp1252"])
def test_encodings(encoding):
    data = "Data;Descrição;Valor\n01/12/2026;Açougue São José;1,00".encode(encoding)
    assert only(data).description == "Açougue São José"


@pytest.mark.parametrize(
    "header", ["data;descricao", "data;valor;total", "data;date;descricao;valor"]
)
def test_missing_or_repeated_column(header):
    with pytest.raises(StatementError, match="coluna"):
        parse_statement(csv("01/12/2026;a;1,00", header=header))


@pytest.mark.parametrize(
    "text", ["2026-12-01", "01/12/2026", "01/12/26", "20261201", "20261201120000[-3:BRT]"]
)
def test_dates(text):
    assert only(csv(f"{text};Loja;1,00")).date == date(2026, 12, 1)


@pytest.mark.parametrize(
    ("text", "cents"),
    [
        ("1.234,56", 123456),
        ("1234,56", 123456),
        ("1234.56", 123456),
        ("1234", 123400),
        ("0,5", 50),
        ("R$ 1.234,56", 123456),
        ("R$\xa015,00", 1500),
        ("+15,00", 1500),
        ("-R$ 15,00", 1500),
        ("R$ -15,00", 1500),
    ],
)
def test_amounts(text, cents):
    assert only(csv(f"01/12/2026;Loja;{text}")).amount_cents == cents


@pytest.mark.parametrize(
    "row",
    [
        "01/12/2026;SEGREDO;1.234",
        "01/12/2026;SEGREDO;1.234.567",
        "01/12/2026;SEGREDO;1,234.56",
        "01/12/2026;SEGREDO;1,234",
        "01/12/2026;SEGREDO;--1,00",
        "01/12/2026;SEGREDO;",
        "01/12/2026;SEGREDO;abc",
        "01/12/2026;SEGREDO;" + "9" * 40,
        "31/02/2026;SEGREDO;1,00",
        "01/12/1899;SEGREDO;1,00",
        "SEGREDO;SEGREDO;1,00",
        "SEGREDO",
    ],
)
def test_unreadable_line_rejects_the_file(row):
    with pytest.raises(StatementError) as error:
        parse_statement(csv("01/12/2026;ok;1,00", row))
    assert "linha 3" in str(error.value)
    assert "SEGREDO" not in str(error.value)
    assert error.value.__cause__ is None


def test_unquoted_decimal_comma_in_comma_csv_is_rejected():
    with pytest.raises(StatementError, match="linha 2"):
        parse_statement(csv("01/12/2026,Loja,12,50", header="data,descricao,valor"))


@pytest.mark.parametrize(
    ("text", "description"),
    [
        ("Loja 3/10", "Loja"),
        ("Loja - Parcela 3/10", "Loja"),
        ("Loja Parcela 3 de 10", "Loja"),
        ("Loja (03/10)", "Loja"),
        ("Loja(03/10)", "Loja"),
        ("Loja PARCELA 03/10", "Loja"),
    ],
)
def test_installment_in_description(text, description):
    line = only(csv(f"01/12/2026;{text};1,00"))
    assert (line.description, line.installment_number, line.installments) == (description, 3, 10)


@pytest.mark.parametrize(
    "text", ["Loja 24/7", "Loja 0/3", "Loja 1/1", "Loja 2/49", "Loja3/10", "Sala 3 de 10"]
)
def test_not_an_installment(text):
    line = only(csv(f"01/12/2026;{text};1,00"))
    assert (line.description, line.installment_number, line.installments) == (text, 1, 1)


@pytest.mark.parametrize("cell", ["3/10", "Parcela 3 de 10", "(03/10)", "3 de 10"])
def test_installment_column(cell):
    data = csv(f"01/12/2026;Loja;1,00;{cell}", header="data;descricao;valor;parcela")
    line = only(data)
    assert (line.installment_number, line.installments) == (3, 10)


def test_installment_column_without_installment_and_repeated_suffix():
    header = "data;descricao;valor;parcelas"
    assert only(csv("01/12/2026;Loja;1,00;-", header=header)).installments == 1
    assert only(csv("01/12/2026;Loja 3/10;1,00;3/10", header=header)).description == "Loja"


@pytest.mark.parametrize(
    ("amounts", "purchases", "credits"),
    [
        (["1,00", "2,00", "-9,00"], [100, 200], [900]),
        (["-1,00", "-2,00", "9,00"], [100, 200], [900]),
        (["1,00", "-9,00"], [100], [900]),  # empate no CSV: positivo é compra
    ],
)
def test_sign_of_the_majority(amounts, purchases, credits):
    result = parse_statement(csv(*(f"01/12/2026;x;{a}" for a in amounts)))
    assert [line.amount_cents for line in result.purchases] == purchases
    assert [line.amount_cents for line in result.credits] == credits


def test_zero_is_ignored():
    assert only(csv("01/12/2026;x;0,00", "01/12/2026;y;1,00")).description == "y"


@pytest.mark.parametrize("data", [b"", csv(), csv("01/12/2026;x;0,00"), ofx()])
def test_no_lines(data):
    with pytest.raises(StatementError):
        parse_statement(data)


def test_line_limit():
    assert len(parse_statement(csv(*["01/12/2026;x;1,00"] * 2000)).purchases) == 2000
    with pytest.raises(StatementError, match="demais"):
        parse_statement(csv(*["01/12/2026;x;1,00"] * 2001))
    with pytest.raises(StatementError, match="demais"):
        parse_statement(ofx(*[("20261201", "-1.00", "x")] * 2001))


@pytest.mark.parametrize("xml", [False, True])
def test_ofx(xml):
    data = ofx(
        ("20261201120000[-3:BRT]", "-12.50", "Padaria &amp; Cia"),
        ("20261202", "-30", "Loja - Parcela 2/3"),
        ("20261203", "100,00", "Pagamento"),
        xml=xml,
    )
    result = parse_statement(data)
    assert result.purchases == [
        StatementLine(date(2026, 12, 1), "Padaria & Cia", 1250),
        StatementLine(date(2026, 12, 2), "Loja", 3000, 2, 3),
    ]
    assert result.credits == [StatementLine(date(2026, 12, 3), "Pagamento", 10000)]


def test_ofx_name_when_there_is_no_memo_and_tie_means_negative_purchase():
    data = (
        b"<ofx><stmttrn><dtposted>20261201<trnamt>-1.00<name>Loja</stmttrn>"
        b"<stmttrn><dtposted>20261202<trnamt>2.00</stmttrn></ofx>"
    )
    result = parse_statement(data)
    assert result.purchases == [StatementLine(date(2026, 12, 1), "Loja", 100)]
    assert result.credits == [StatementLine(date(2026, 12, 2), "Sem descrição", 200)]


def test_ofx_unreadable_value_tells_the_line_only():
    with pytest.raises(StatementError) as error:
        parse_statement(ofx(("20261201", "SEGREDO", "SEGREDO")))
    assert "linha 4" in str(error.value)
    assert "SEGREDO" not in str(error.value)


def test_random_bytes_only_raise_statement_error():
    rng = random.Random(1)
    prefixes = (b"", b"data;descricao;valor\n", b"<OFX><STMTTRN>")
    for i in range(600):
        try:
            parse_statement(prefixes[i % 3] + rng.randbytes(rng.randrange(400)))
        except StatementError:
            pass


@pytest.mark.parametrize(
    "data",
    [
        b"a" * 1_000_000,
        b'"' * 1_000_000,
        b";" * 1_000_000,
        b"\n" * 1_000_000,
        b"<STMTTRN>" * 110_000,
        b"<STMTTRN><MEMO>" + b"&#" + b"9" * 1_000_000,
        csv("01/12/2026;" + " " * 100_000 + "x;1,00"),
        csv("01/12/2026;x;" + " " * 100_000 + "a"),
        csv("01/12/2026;" + "3/" * 50_000 + ";1,00"),
        b"<STMTTRN><DTPOSTED>20261201<TRNAMT>1<MEMO>" + b"( " * 500_000,
    ],
)
def test_big_malicious_file_is_fast(data):
    start = time.perf_counter()
    try:
        parse_statement(data)
    except StatementError:
        pass
    assert time.perf_counter() - start < 2
