"""Confere a fatura com o arquivo baixado do banco (decisão 017).

Só lê: nada é gravado, e o arquivo fica na memória, sem ir para log. A resposta de erro nunca
repete o conteúdo nem o nome do arquivo.
"""

import datetime as dt
from dataclasses import replace
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Path, UploadFile
from pydantic import BaseModel

from nico.db import Conn
from nico.merchants import clean_merchant
from nico.routes.invoices import User, _build, _card, _computed
from nico.statement import StatementError, StatementLine, parse_statement
from nico.statement_match import InvoiceEntry, match_lines

router = APIRouter(prefix="/api/payment-methods")

MAX_FILE_BYTES = 1024 * 1024  # até aqui o Starlette também não passa o envio para o disco


class LineOut(BaseModel):
    date: dt.date
    description: str
    amount_cents: int
    installment_number: int
    installments: int
    purchase_date: dt.date  # a data para usar em "Lançar"


class MatchedOut(BaseModel):
    line: LineOut
    purchase_id: UUID
    description: str
    amount_cents: int
    exact: bool


class ExtraOut(BaseModel):
    purchase_id: UUID
    description: str
    purchase_date: dt.date
    amount_cents: int
    installment_number: int
    installments: int


class CheckOut(BaseModel):
    statement_total_cents: int
    invoice_total_cents: int
    matched: list[MatchedOut]
    missing: list[LineOut]
    extra: list[ExtraOut]
    credits: list[LineOut]


@router.post("/{method_id}/invoices/{year}/{month}/check")
def check_invoice_file(
    method_id: UUID,
    year: Annotated[int, Path(ge=2000, le=2100)],
    month: Annotated[int, Path(ge=1, le=12)],
    file: UploadFile,
    conn: Conn,
    user: User,
) -> CheckOut:
    card = _card(conn, method_id, user.person_id)  # o dono é conferido antes de ler o arquivo
    data = file.file.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="Arquivo grande demais (o limite é 1 MB)")
    try:
        statement = parse_statement(data)
    except StatementError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None

    invoice = _build(conn, method_id, card, year, month)
    # Na parcelada o banco mostra a data original; a véspera do fechamento cai nesta fatura.
    eve = _computed(card, year, month).closing_date - dt.timedelta(days=1)

    def clean(lines: list[StatementLine]) -> list[StatementLine]:
        return [replace(line, description=clean_merchant(line.description)) for line in lines]

    def out(line: StatementLine) -> LineOut:
        return LineOut(
            date=line.date,
            description=line.description,
            amount_cents=line.amount_cents,
            installment_number=line.installment_number,
            installments=line.installments,
            purchase_date=eve if line.installments > 1 else line.date,
        )

    purchases, credits = clean(statement.purchases), clean(statement.credits)
    result = match_lines(
        purchases,
        [
            InvoiceEntry(
                purchase_id=item.purchase_id,
                description=item.description,
                purchase_date=item.purchase_date,
                amount_cents=item.amount_cents,
                installment_number=item.installment_number,
                installments=item.installments,
            )
            for item in invoice.items
        ],
    )
    return CheckOut(
        statement_total_cents=sum(line.amount_cents for line in purchases)
        - sum(line.amount_cents for line in credits),
        invoice_total_cents=invoice.total_cents,
        matched=[
            MatchedOut(
                line=out(match.line),
                purchase_id=match.entry.purchase_id,
                description=match.entry.description,
                amount_cents=match.entry.amount_cents,
                exact=match.exact,
            )
            for match in result.matched
        ],
        missing=[out(line) for line in result.missing],
        extra=[ExtraOut.model_validate(entry, from_attributes=True) for entry in result.extra],
        credits=[out(line) for line in credits],
    )
