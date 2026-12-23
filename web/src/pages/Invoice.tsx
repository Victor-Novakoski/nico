import { useEffect, useState } from "react";
import { InvoiceCheck } from "@/components/InvoiceCheck";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { formatCents } from "@/lib/money";
import { MONTHS, shiftPeriod, type Period } from "@/lib/period";
import {
  ApiError,
  getCurrentInvoice,
  getInvoice,
  listPaymentMethods,
  listPeople,
  type Invoice as InvoiceData,
  type PaymentMethod,
  type Person,
} from "../api";

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

/** "2026-12-05" → "05/12". */
function formatDayMonth(iso: string): string {
  const [, month, day] = iso.split("-");
  return `${day}/${month}`;
}

// Cartão e mês em que a tela abre; sem isso, a fatura aberta do primeiro cartão.
export type InvoiceTarget = { cardId: string; period: Period };

export function Invoice({
  target = null,
  onPendingSaved,
}: {
  target?: InvoiceTarget | null;
  onPendingSaved?: () => void;
}) {
  const [cards, setCards] = useState<PaymentMethod[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cardId, setCardId] = useState("");
  // null = open (current) invoice
  const [period, setPeriod] = useState<Period | null>(target?.period ?? null);
  const [invoice, setInvoice] = useState<InvoiceData | null>(null);
  // Sobe quando uma compra é lançada daqui, para buscar a fatura de novo.
  const [version, setVersion] = useState(0);

  const targetCardId = target?.cardId;

  useEffect(() => {
    let active = true;
    Promise.all([listPaymentMethods(), listPeople()])
      .then(([methods, ppl]) => {
        if (!active) return;
        const credit = methods.filter((m) => m.kind === "credito");
        setCards(credit);
        setPeople(ppl);
        const wanted = credit.find((c) => c.id === targetCardId);
        setCardId((wanted ?? credit[0])?.id ?? "");
        if (credit.length === 0) setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [targetCardId]);

  useEffect(() => {
    if (!cardId) return;
    let active = true;
    const request = period
      ? getInvoice(cardId, period.year, period.month)
      : getCurrentInvoice(cardId);
    request
      .then((data) => {
        if (!active) return;
        setInvoice(data);
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [cardId, period, version]);

  function changeCard(id: string) {
    setCardId(id);
    setPeriod(null);
    setInvoice(null);
  }

  function shift(delta: number) {
    if (!invoice) return;
    setPeriod(shiftPeriod({ year: invoice.year, month: invoice.month }, delta));
  }

  // Falso enquanto o mês pedido ainda não chegou.
  const showingAsked =
    invoice !== null &&
    (period === null ||
      (period.year === invoice.year && period.month === invoice.month));

  const personName = (id: string) =>
    people.find((p) => p.id === id)?.name ?? "Pessoa removida";

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">Fatura</h1>

      {error && (
        <p role="alert" className="mb-4 text-sm text-destructive">
          {error}
        </p>
      )}

      {loading && !error && (
        <p className="text-muted-foreground">Carregando…</p>
      )}

      {!loading && cards.length === 0 && !error && (
        <p className="text-muted-foreground">
          Cadastre um cartão de crédito em Mais › Meios de pagamento.
        </p>
      )}

      {cards.length > 0 && (
        <div className="mb-4">
          <label htmlFor="invoice-card" className="mb-1 block text-sm">
            Cartão
          </label>
          <Select
            id="invoice-card"
            value={cardId}
            onChange={(e) => changeCard(e.target.value)}
          >
            {cards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
      )}

      {invoice && (
        <section>
          <div className="mb-4 flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              aria-label="Mês anterior"
              onClick={() => shift(-1)}
            >
              ‹
            </Button>
            <h2 className="text-center font-display text-lg font-semibold">
              Fatura de {MONTHS[invoice.month - 1]} de {invoice.year}
            </h2>
            <Button
              type="button"
              variant="outline"
              aria-label="Próximo mês"
              onClick={() => shift(1)}
            >
              ›
            </Button>
          </div>

          <p className="mb-4 text-sm text-muted-foreground">
            Fecha em {formatDayMonth(invoice.closing_date)} · vence em{" "}
            {formatDayMonth(invoice.due_date)}
          </p>

          <div className="mb-4 rounded-lg border border-border bg-surface p-4">
            <p className="text-sm text-muted-foreground">
              Total esperado (compare com o app do banco)
            </p>
            <p
              data-testid="invoice-total"
              className="font-display text-4xl font-semibold text-valor"
            >
              {formatCents(invoice.total_cents)}
            </p>
          </div>

          {invoice.pending_count > 0 && (
            <p role="status" className="mb-4 text-sm text-aviso">
              {invoice.pending_count === 1
                ? "1 lançamento ainda pra conferir"
                : `${invoice.pending_count} lançamentos ainda pra conferir`}
            </p>
          )}

          {!invoice.exists && invoice.items.length === 0 ? (
            <p className="text-muted-foreground">Nada nesta fatura ainda.</p>
          ) : (
            <>
              <h3 className="mb-2 font-semibold">Por pessoa</h3>
              <ul className="mb-6 space-y-1">
                {Object.entries(invoice.per_person).map(([id, cents]) => (
                  <li key={id} className="flex justify-between">
                    <span>{personName(id)}</span>
                    <span data-testid={`person-total-${id}`}>
                      {formatCents(cents)}
                    </span>
                  </li>
                ))}
              </ul>

              <h3 className="mb-2 font-semibold">Lançamentos</h3>
              <ul className="space-y-2">
                {invoice.items.map((item) => (
                  <li
                    key={`${item.purchase_id}-${item.installment_number}`}
                    className="flex items-start justify-between gap-2 rounded-lg border border-border bg-surface p-3"
                  >
                    <div>
                      <p>{item.description}</p>
                      <p className="text-sm text-muted-foreground">
                        {formatDayMonth(item.purchase_date)}
                        {item.installments > 1 &&
                          ` · parcela ${item.installment_number}/${item.installments}`}
                      </p>
                    </div>
                    <span>{formatCents(item.amount_cents)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}

          {showingAsked && (
            // A chave joga fora o resultado ao trocar de cartão ou de mês.
            <InvoiceCheck
              key={`${cardId}-${invoice.year}-${invoice.month}`}
              cardId={cardId}
              year={invoice.year}
              month={invoice.month}
              onLaunched={() => {
                setVersion((v) => v + 1);
                onPendingSaved?.();
              }}
            />
          )}
        </section>
      )}
    </main>
  );
}
