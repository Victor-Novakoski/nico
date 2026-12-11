import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ApiError,
  getCashMonth,
  listPaymentMethods,
  listPeople,
  type CashMonth as CashMonthData,
  type PaymentMethod,
  type Person,
} from "../api";
import { formatCents } from "../lib/money";

const MONTH_NAMES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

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

export function CashMonth() {
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);

  const [cash, setCash] = useState<CashMonthData | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([listPeople(), listPaymentMethods()])
      .then(([ps, ms]) => {
        if (!active) return;
        setPeople(ps);
        setMethods(ms);
      })
      .catch((err) => {
        if (!active) return;
        setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    getCashMonth(year, month)
      .then((data) => {
        if (!active) return;
        setCash(data);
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
  }, [year, month]);

  function shiftMonth(delta: number) {
    // Índice contínuo de meses: dezembro + 1 vira janeiro do ano seguinte.
    const index = year * 12 + (month - 1) + delta;
    setYear(Math.floor(index / 12));
    setMonth((index % 12) + 1);
    setCash(null); // não deixa o total do mês anterior sob o título novo
    setLoading(true);
    setError(null);
  }

  const personName = (id: string) =>
    people.find((p) => p.id === id)?.name ?? "—";
  const methodName = (id: string) =>
    methods.find((m) => m.id === id)?.name ?? "—";

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">À vista</h1>

      <nav className="mb-4 flex items-center justify-between gap-2">
        <Button
          variant="outline"
          aria-label="Mês anterior"
          onClick={() => shiftMonth(-1)}
        >
          ‹
        </Button>
        <h2 className="text-center font-display text-lg font-semibold">
          Gastos de {MONTH_NAMES[month - 1]} de {year}
        </h2>
        <Button
          variant="outline"
          aria-label="Próximo mês"
          onClick={() => shiftMonth(1)}
        >
          ›
        </Button>
      </nav>

      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}

      {loading ? (
        <p>Carregando…</p>
      ) : cash ? (
        <>
          <section className="mb-4 rounded-lg border border-border bg-surface p-4">
            <p className="m-0 text-sm text-muted-foreground">Total à vista</p>
            <p className="m-0 font-display text-4xl font-semibold text-valor">
              {formatCents(cash.total_cents)}
            </p>
            {cash.pending_count > 0 && (
              <p role="status" className="mt-2 mb-0 text-sm text-aviso">
                {cash.pending_count === 1
                  ? "1 lançamento ainda pra conferir"
                  : `${cash.pending_count} lançamentos ainda pra conferir`}
              </p>
            )}
          </section>

          <section className="mb-4">
            <h3 className="mb-2 font-semibold">Por pessoa</h3>
            <ul
              aria-label="Total por pessoa"
              className="m-0 flex list-none flex-col gap-1 p-0"
            >
              {Object.entries(cash.per_person).map(([id, cents]) => (
                <li key={id} className="flex justify-between">
                  <span>{personName(id)}</span>
                  <span>{formatCents(cents)}</span>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className="mb-2 font-semibold">Lançamentos</h3>
            {cash.items.length === 0 ? (
              <p>Nenhum gasto à vista neste mês.</p>
            ) : (
              <ul
                aria-label="Gastos à vista"
                className="m-0 flex list-none flex-col gap-2 p-0"
              >
                {cash.items.map((item) => (
                  <li
                    key={item.purchase_id}
                    className="flex flex-col gap-1 rounded-lg border border-border bg-surface p-3"
                  >
                    <div className="flex justify-between gap-2">
                      <span>{item.description}</span>
                      <span>{formatCents(item.amount_cents)}</span>
                    </div>
                    <p className="m-0 text-sm text-muted-foreground">
                      {shortDate(item.purchase_date)} ·{" "}
                      {methodName(item.payment_method_id)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </main>
  );
}
