from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from nico import config
from nico.auth import current_user
from nico.db import lifespan
from nico.routes import (
    bill_payments,
    bills,
    categories,
    drafts,
    group_purchases,
    groups,
    income_month,
    incomes,
    invites,
    invoice_check_file,
    invoices,
    month,
    payment_methods,
    people,
    purchases,
    session,
    settings,
    settlements,
)


def _docs_kwargs() -> dict[str, None]:
    """Docs da API só com NICO_API_DOCS=1 (dev); sem ela, /docs e /openapi.json dão 404."""
    if config.optional("NICO_API_DOCS", "") == "1":
        return {}
    return {"docs_url": None, "redoc_url": None, "openapi_url": None}


app = FastAPI(title="Nico", lifespan=lifespan, **_docs_kwargs())


@app.exception_handler(RequestValidationError)
def _validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    """422 sem devolver o valor enviado (senha, texto com caractere inválido)."""
    detail = [{k: v for k, v in e.items() if k not in ("input", "ctx")} for e in exc.errors()]
    return JSONResponse(status_code=422, content={"detail": detail})


# Toda rota nova de dados entra assim: app.include_router(x.router, dependencies=PROTECTED).
# Só /api/health e /api/login ficam abertas (um teste confere isso).
PROTECTED = [Depends(current_user)]


@app.get("/api/health")
def health() -> dict[str, bool]:
    return {"ok": True}


# Login é aberto; logout e /me exigem login por conta própria.
app.include_router(session.router)
app.include_router(groups.router, dependencies=PROTECTED)
app.include_router(group_purchases.router, dependencies=PROTECTED)
app.include_router(people.router, dependencies=PROTECTED)
app.include_router(payment_methods.router, dependencies=PROTECTED)
app.include_router(drafts.router, dependencies=PROTECTED)
app.include_router(settings.router, dependencies=PROTECTED)
app.include_router(purchases.router, dependencies=PROTECTED)
app.include_router(invoices.router, dependencies=PROTECTED)
app.include_router(invoice_check_file.router, dependencies=PROTECTED)
app.include_router(month.router, dependencies=PROTECTED)
app.include_router(bills.router, dependencies=PROTECTED)
app.include_router(bill_payments.router, dependencies=PROTECTED)
app.include_router(categories.router, dependencies=PROTECTED)
app.include_router(income_month.router, dependencies=PROTECTED)
app.include_router(incomes.router, dependencies=PROTECTED)
app.include_router(invites.router, dependencies=PROTECTED)
app.include_router(settlements.router, dependencies=PROTECTED)
# Consultar e aceitar convite são abertos: quem aceita pode ainda não ter conta.
app.include_router(invites.open_router)
