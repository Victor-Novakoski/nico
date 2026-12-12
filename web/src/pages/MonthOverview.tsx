import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, getMonthSummary, type MonthSummary } from "../api";
import { formatCents } from "../lib/money";
import { MONTHS, shiftPeriod, type Period } from "../lib/period";

export type MonthOverviewProps = {
  period: Period;
  onPeriodChange: (period: Period) => void;
  // Abrem a fatura do cartão e as contas no mesmo mês do resumo.
  onOpenInvoice: (cardId: string) => void;
  onOpenBills: () => void;
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

/** "2026-11-05" → "05/11". */
function shortDate(isoDate: string): string {
  const [, month, day] = isoDate.split("-");
  return `${day}/${month}`;
}

type Result = { key: string; data: MonthSummary | null; error: string | null };

const SOURCES = [
  { key: "cards", label: "Cartões", bar: "bg-primary" },
  { key: "bills", label: "Contas", bar: "bg-aviso" },
  { key: "cash", label: "À vista", bar: "bg-muted-foreground" },
] as const;

const ROW_BUTTON =
  "flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-border bg-surface p-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2";

export function MonthOverview({
  period,
  onPeriodChange,
  onOpenInvoice,
  onOpenBills,
}: MonthOverviewProps) {
  const key = `${period.year}-${period.month}`;
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    let active = true;
    getMonthSummary(period.year, period.month)
      .then((data) => {
        if (active) setResult({ key, data, error: null });
      })
      .catch((err) => {
        if (active) setResult({ key, data: null, error: errorMessage(err) });
      });
    return () => {
      active = false;
    };
  }, [period.year, period.month, key]);

  // Só vale o resultado do mês que está na tela.
  const current = result?.key === key ? result : null;
  const summary = current?.data ?? null;

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">
        O mês inteiro
      </h1>

      <nav className="mb-4 flex items-center justify-between gap-2">
        <Button
          variant="outline"
          aria-label="Mês anterior"
          onClick={() => onPeriodChange(shiftPeriod(period, -1))}
        >
          ‹
        </Button>
        <h2 className="text-center font-display text-lg font-semibold">
          {MONTHS[period.month - 1]} de {period.year}
        </h2>
        <Button
          variant="outline"
          aria-label="Próximo mês"
          onClick={() => onPeriodChange(shiftPeriod(period, 1))}
        >
          ›
        </Button>
      </nav>

      {current?.error && (
        <p role="alert" className="m-0 text-destructive">
          {current.error}
        </p>
      )}

      {!current ? (
        <p>Carregando…</p>
      ) : summary ? (
        <Summary
          summary={summary}
          onOpenInvoice={onOpenInvoice}
          onOpenBills={onOpenBills}
        />
      ) : null}
    </main>
  );
}

function Summary({
  summary,
  onOpenInvoice,
  onOpenBills,
}: {
  summary: MonthSummary;
  onOpenInvoice: (cardId: string) => void;
  onOpenBills: () => void;
}) {
  const { income, by_source: bySource, bills, cards } = summary;
  const tilde = (estimated: boolean) => (estimated ? "~" : "");
  const sourceTotal = bySource.cards + bySource.bills + bySource.cash;
  // Renda "varia" sem histórico vem com 0 e estimada: ainda é uma entrada.
  const noIncome = income.expected_cents === 0 && !income.estimated;
  const differs = income.received_cents !== income.expected_cents;
  const short = income.leftover_cents < 0;
  const leftoverLabel = short ? "Falta" : differs ? "Sobra prevista" : "Sobra";

  return (
    <>
      <section className="mb-4 rounded-lg border border-border bg-surface p-4">
        <p className="m-0 text-sm text-muted-foreground">Sua parte no mês</p>
        <p className="m-0 font-display text-4xl font-semibold text-valor">
          {tilde(summary.estimated)}
          {formatCents(summary.total_cents)}
        </p>
        {summary.estimated && (
          <p className="mt-2 mb-0 text-sm text-muted-foreground">
            Tem conta com valor estimado, por isso o total é aproximado.
          </p>
        )}

        <div
          aria-hidden="true"
          className="mt-4 flex h-3 overflow-hidden rounded-full bg-muted"
        >
          {sourceTotal > 0 &&
            SOURCES.map(({ key, bar }) => (
              <div
                key={key}
                className={bar}
                style={{ width: `${(bySource[key] / sourceTotal) * 100}%` }}
              />
            ))}
        </div>
        <ul
          aria-label="Por origem"
          className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-sm"
        >
          {SOURCES.map(({ key, label, bar }) => (
            <li key={key} className="flex items-center justify-between">
              <span className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={`inline-block size-2.5 rounded-full ${bar}`}
                />
                {label}
              </span>
              <span>{formatCents(bySource[key])}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="mb-4">
        <h3 className="mb-2 font-semibold">Entradas</h3>
        {noIncome ? (
          <p className="m-0">Nenhuma entrada lançada neste mês</p>
        ) : (
          <ul
            aria-label="Entradas e sobra"
            className="m-0 flex list-none flex-col gap-1 p-0"
          >
            <li className="flex justify-between">
              <span>Entrou</span>
              <span>{formatCents(income.received_cents)}</span>
            </li>
            {differs && (
              <li className="flex justify-between">
                <span>Previsto</span>
                <span>
                  {tilde(income.estimated)}
                  {formatCents(income.expected_cents)}
                </span>
              </li>
            )}
            <li className="flex justify-between font-semibold">
              <span>{leftoverLabel}</span>
              <span className={short ? "text-destructive" : undefined}>
                {tilde(income.estimated)}
                {formatCents(Math.abs(income.leftover_cents))}
              </span>
            </li>
          </ul>
        )}
        {income.groups.map(
          (group) =>
            group.total_cents !== null && (
              <p
                key={group.group_id}
                className="mt-2 mb-0 flex justify-between"
              >
                <span>Entradas de {group.name}</span>
                <span>{formatCents(group.total_cents)}</span>
              </p>
            ),
        )}
      </section>

      <section className="mb-4">
        <h3 className="mb-0 font-semibold">Cartões</h3>
        <p className="mt-0 mb-2 text-sm text-muted-foreground">
          valor cheio da fatura
        </p>
        {cards.length === 0 ? (
          <p className="m-0">Nenhum cartão neste mês.</p>
        ) : (
          <ul
            aria-label="Cartões"
            className="m-0 flex list-none flex-col gap-2 p-0"
          >
            {cards.map((card) => (
              <li key={card.payment_method_id}>
                <button
                  type="button"
                  className={ROW_BUTTON}
                  onClick={() => onOpenInvoice(card.payment_method_id)}
                >
                  <span className="flex flex-col">
                    <span>{card.name}</span>
                    <span className="text-sm text-muted-foreground">
                      vence {shortDate(card.due_date)} · {card.status}
                    </span>
                  </span>
                  <span>{formatCents(card.total_cents)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h3 className="mb-0 font-semibold">Contas fixas</h3>
        <p className="mt-0 mb-2 text-sm text-muted-foreground">valor cheio</p>
        <button type="button" className={ROW_BUTTON} onClick={onOpenBills}>
          <span>
            {bills.count === 0
              ? "Nenhuma conta neste mês"
              : `${bills.paid_count} de ${bills.count} pagas`}
          </span>
          <span>{formatCents(bills.total_cents)}</span>
        </button>
      </section>
    </>
  );
}
