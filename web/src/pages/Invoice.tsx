import { useEffect, useState, type ReactNode } from "react";
import { InvoiceCheck } from "@/components/InvoiceCheck";
import {
  BigMoney,
  Dots,
  InvoiceTimeline,
  LIST_ROW,
  MONTH_MAIN,
  MonthHeader,
  PeopleBar,
  ROW_VALUE,
  SECTION_TITLE,
} from "@/components/MonthParts";
import { AddPurchaseSheet } from "@/components/AddPurchaseSheet";
import { PurchaseSheet } from "@/components/PurchaseSheet";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { formatCents } from "@/lib/money";
import { shiftPeriod, type Period } from "@/lib/period";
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

function todayIso(): string {
  const d = new Date();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${String(d.getDate()).padStart(2, "0")}`;
}

// Cartão e mês em que a tela abre; sem isso, a fatura aberta do primeiro cartão.
export type InvoiceTarget = { cardId: string; period: Period };

export function Invoice({
  target = null,
  personId = null,
  onPendingSaved,
  onPurchaseChanged,
  tabs,
}: {
  target?: InvoiceTarget | null;
  personId?: string | null;
  onPendingSaved?: () => void;
  onPurchaseChanged?: () => void;
  tabs?: ReactNode;
}) {
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [cards, setCards] = useState<PaymentMethod[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cardId, setCardId] = useState("");
  // null = open (current) invoice
  const [period, setPeriod] = useState<Period | null>(target?.period ?? null);
  const [invoice, setInvoice] = useState<InvoiceData | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // Sobe quando uma compra é lançada, mudada ou apagada daqui, para buscar a fatura de novo.
  const [version, setVersion] = useState(0);

  const targetCardId = target?.cardId;

  useEffect(() => {
    let active = true;
    Promise.all([listPaymentMethods(true), listPeople()])
      .then(([all, ppl]) => {
        if (!active) return;
        const credit = all.filter((m) => m.kind === "credito");
        setMethods(all);
        setCards(credit);
        setPeople(ppl);
        const wanted = credit.find((c) => c.id === targetCardId);
        const first = credit.find((c) => !c.archived) ?? credit[0];
        setCardId((wanted ?? first)?.id ?? "");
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
    // Sem fatura na tela (falhou), as setas ainda andam a partir do mês pedido.
    const from = invoice ?? period;
    if (!from) return;
    setPeriod(shiftPeriod({ year: from.year, month: from.month }, delta));
  }

  // Falso enquanto o mês pedido ainda não chegou.
  const showingAsked =
    invoice !== null &&
    (period === null ||
      (period.year === invoice.year && period.month === invoice.month));

  // A fatura de cartão arquivado abre, mas ele não recebe gasto novo.
  const activeMethods = methods.filter((m) => !m.archived);
  const archivedCard = cards.find((c) => c.id === cardId)?.archived ?? false;

  const personName = (id: string) =>
    people.find((p) => p.id === id)?.name ?? "Pessoa removida";

  return (
    <main className={MONTH_MAIN}>
      <MonthHeader
        title="Fatura"
        prefix="Fatura de "
        period={invoice ? { year: invoice.year, month: invoice.month } : period}
        onShift={shift}
        tabs={tabs}
      />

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
        <div className="-mb-2">
          <label htmlFor="invoice-card" className="sr-only">
            Cartão
          </label>
          <Select
            id="invoice-card"
            className="inline-flex h-11 w-auto max-w-full rounded-full border-meio bg-transparent px-3.5 text-[15px] text-meio"
            value={cardId}
            onChange={(e) => changeCard(e.target.value)}
          >
            {cards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.archived && " (arquivado)"}
              </option>
            ))}
          </Select>
        </div>
      )}

      {invoice && (
        <section className="flex flex-col gap-5">
          <BigMoney
            label="total da fatura"
            cents={invoice.total_cents}
            testId="invoice-total"
            note="é esse o número que o banco deve mostrar"
          />
          <InvoiceTimeline
            opens={invoice.opening_date}
            closes={invoice.closing_date}
            due={invoice.due_date}
            today={todayIso()}
          />
          <PeopleBar perPerson={invoice.per_person} personName={personName} />
          <Button
            type="button"
            variant="outline"
            onClick={() => setAdding(true)}
          >
            Adicionar gasto
          </Button>

          {invoice.items.length === 0 ? (
            <p className="m-0 text-muted-foreground">
              Nada nesta fatura ainda.
            </p>
          ) : (
            <div>
              <h3 className={SECTION_TITLE}>Lançamentos</h3>
              <p className="-mt-1 mb-1 text-[13px] text-muted-foreground">
                Toque num gasto para editar ou apagar.
              </p>
              <ul className="m-0 list-none p-0">
                {invoice.items.map((item) => (
                  <li key={`${item.purchase_id}-${item.installment_number}`}>
                    <button
                      type="button"
                      className={`${LIST_ROW} w-full text-left`}
                      onClick={() => setOpenId(item.purchase_id)}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-[15px] break-words">
                          {item.description}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {formatDayMonth(item.purchase_date)}
                          {item.installments > 1 &&
                            ` · parcela ${item.installment_number}/${item.installments}`}
                        </span>
                      </span>
                      {item.installments > 1 && (
                        <Dots
                          done={item.installment_number}
                          total={item.installments}
                        />
                      )}
                      <span className={ROW_VALUE}>
                        {formatCents(item.amount_cents)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {invoice.pending_count > 0 && (
            <p role="status" className="m-0 text-[13px] text-aviso">
              {invoice.pending_count === 1
                ? "1 lançamento ainda pra conferir"
                : `${invoice.pending_count} lançamentos ainda pra conferir`}
            </p>
          )}

          {showingAsked && !archivedCard && (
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
      <AddPurchaseSheet
        open={adding}
        personId={personId}
        methods={activeMethods}
        methodId={archivedCard ? undefined : cardId}
        onClose={() => setAdding(false)}
        onSaved={() => {
          setVersion((v) => v + 1);
          onPurchaseChanged?.();
        }}
        onOpenInvoice={(id, at) => {
          setAdding(false);
          if (id !== cardId) setInvoice(null);
          setCardId(id);
          setPeriod(at);
        }}
      />
      <PurchaseSheet
        purchaseId={openId}
        personId={personId}
        methods={methods}
        onClose={() => setOpenId(null)}
        onChanged={() => {
          setVersion((v) => v + 1);
          onPurchaseChanged?.();
        }}
      />
    </main>
  );
}
