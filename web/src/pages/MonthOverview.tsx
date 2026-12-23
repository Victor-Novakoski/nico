import { useEffect, useState, type ReactNode } from "react";
import {
  BigMoney,
  Dots,
  LIST_ROW,
  MONTH_MAIN,
  MonthHeader,
  ROW_VALUE,
  SECTION_TITLE,
} from "@/components/MonthParts";
import { ApiError, getMonthSummary, type MonthSummary } from "../api";
import { formatCents } from "../lib/money";
import { shiftPeriod, type Period } from "../lib/period";

export type MonthOverviewProps = {
  period: Period;
  onPeriodChange: (period: Period) => void;
  // Abrem a fatura do cartão e as contas no mesmo mês do resumo.
  onOpenInvoice: (cardId: string, at?: Period) => void;
  onOpenBills: () => void;
  tabs?: ReactNode;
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
  { key: "cards", label: "Cartões", bar: "bg-meio" },
  { key: "bills", label: "Contas", bar: "bg-parcelas" },
  { key: "cash", label: "À vista", bar: "bg-oque" },
] as const;

const BOUGHT_LATER = "Comprado neste mês, vence depois";

const ROW_BUTTON = `${LIST_ROW} w-full text-left outline-none focus-visible:ring-2 focus-visible:ring-ring`;

export function MonthOverview({
  period,
  onPeriodChange,
  onOpenInvoice,
  onOpenBills,
  tabs,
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
    <main className={MONTH_MAIN}>
      <MonthHeader
        title="O mês inteiro"
        period={period}
        onShift={(delta) => onPeriodChange(shiftPeriod(period, delta))}
        tabs={tabs}
      />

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
  onOpenInvoice: (cardId: string, at?: Period) => void;
  onOpenBills: () => void;
}) {
  const { income, by_source: bySource, bills, cards } = summary;
  const boughtLater = summary.bought_later ?? [];
  const tilde = (estimated: boolean) => (estimated ? "~" : "");
  const sourceTotal = bySource.cards + bySource.bills + bySource.cash;
  const noIncome = income.expected_cents === 0;
  const differs = income.received_cents !== income.expected_cents;
  const short = income.leftover_cents < 0;
  const leftoverLabel = short ? "Falta" : differs ? "Sobra prevista" : "Sobra";

  return (
    <>
      <section className="flex flex-col gap-3">
        <BigMoney
          label="sua parte no mês"
          cents={summary.total_cents}
          approximate={summary.estimated}
          note={
            summary.estimated &&
            "tem conta com valor estimado, por isso é aproximado"
          }
        />
        <div
          aria-hidden="true"
          className="flex h-2.5 gap-[3px] overflow-hidden rounded-full bg-muted"
        >
          {sourceTotal > 0 &&
            SOURCES.filter(({ key }) => bySource[key] > 0).map(
              ({ key, bar }) => (
                <div
                  key={key}
                  className={bar}
                  style={{ width: `${(bySource[key] / sourceTotal) * 100}%` }}
                />
              ),
            )}
        </div>
        <ul
          aria-label="Por origem"
          className="m-0 flex list-none flex-wrap justify-between gap-x-3 gap-y-1 p-0 text-[13px] text-muted-foreground"
        >
          {SOURCES.map(({ key, label, bar }) => (
            <li key={key} className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`inline-block size-2 rounded-full ${bar}`}
                />
                {label}
              </span>
              <span className={`${ROW_VALUE} text-foreground`}>
                {formatCents(bySource[key])}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3 className={SECTION_TITLE}>Cartões</h3>
        {cards.length === 0 ? (
          <p className="m-0 text-muted-foreground">Nenhum cartão neste mês.</p>
        ) : (
          <ul aria-label="Cartões" className="m-0 list-none p-0">
            {cards.map((card) => (
              <li key={card.payment_method_id}>
                <button
                  type="button"
                  className={ROW_BUTTON}
                  onClick={() => onOpenInvoice(card.payment_method_id)}
                >
                  <span
                    aria-hidden="true"
                    className={`size-2 shrink-0 rounded-full border-[1.5px] border-meio ${card.status === "aberta" ? "" : "bg-meio"}`}
                  />
                  <span className="min-w-0 flex-1 text-[15px]">
                    {card.name}
                  </span>
                  <span
                    className={`text-xs ${card.status === "fechada" ? "text-aviso" : "text-muted-foreground"}`}
                  >
                    {card.status} · vence {shortDate(card.due_date)}
                  </span>
                  <span className={ROW_VALUE}>
                    {formatCents(card.total_cents)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {boughtLater.length > 0 && (
          <>
            <p className="m-0 mt-3 text-xs text-muted-foreground">
              {BOUGHT_LATER}
            </p>
            <ul aria-label={BOUGHT_LATER} className="m-0 list-none p-0">
              {boughtLater.map((item) => (
                <li
                  key={`${item.payment_method_id}-${item.year}-${item.month}`}
                >
                  <button
                    type="button"
                    className={ROW_BUTTON}
                    onClick={() =>
                      onOpenInvoice(item.payment_method_id, {
                        year: item.year,
                        month: item.month,
                      })
                    }
                  >
                    <span className="min-w-0 flex-1 text-[15px]">
                      {item.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {item.count} {item.count === 1 ? "gasto" : "gastos"} ·
                      vence {shortDate(item.due_date)}
                    </span>
                    <span className={ROW_VALUE}>
                      {formatCents(item.total_cents)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <button
        type="button"
        className="flex items-center gap-2.5 rounded-2xl border border-border bg-card px-3.5 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={onOpenBills}
      >
        <span className="flex flex-1 flex-col gap-1">
          <span className="text-[15px]">Contas fixas</span>
          <span className="text-xs text-muted-foreground">
            <Dots done={bills.paid_count} total={bills.count} />{" "}
            {bills.count === 0
              ? "Nenhuma conta neste mês"
              : `${bills.paid_count} de ${bills.count} pagas`}
          </span>
        </span>
        <span className={ROW_VALUE}>{formatCents(bills.total_cents)}</span>
        <span aria-hidden="true" className="text-muted-foreground">
          ›
        </span>
      </button>

      <section>
        <h3 className={SECTION_TITLE}>Entradas</h3>
        {noIncome ? (
          <p className="m-0 text-[15px] text-muted-foreground">
            Nenhuma entrada lançada neste mês
          </p>
        ) : (
          <ul aria-label="Entradas e sobra" className="m-0 list-none p-0">
            <li className={LIST_ROW}>
              <span className="flex-1 text-[15px]">Entrou</span>
              <span className={`${ROW_VALUE} text-entrada`}>
                {formatCents(income.received_cents)}
              </span>
            </li>
            {differs && (
              <li className={LIST_ROW}>
                <span className="flex-1 text-[15px]">Previsto</span>
                <span className={ROW_VALUE}>
                  {formatCents(income.expected_cents)}
                </span>
              </li>
            )}
            <li className="flex min-h-12 items-center gap-2.5 py-2.5">
              <span className="flex-1 text-[15px] font-semibold">
                {leftoverLabel}
              </span>
              <span
                className={`font-display text-2xl ${short ? "text-destructive" : ""}`}
              >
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
                className="m-0 mt-1 flex items-center justify-between text-sm text-muted-foreground"
              >
                <span>Entradas de {group.name}</span>
                <span className={ROW_VALUE}>
                  {formatCents(group.total_cents)}
                </span>
              </p>
            ),
        )}
      </section>
    </>
  );
}
