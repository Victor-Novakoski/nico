import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  ApiError,
  getMonthIncome,
  markIncomeReceived,
  unmarkIncomeReceived,
  type MonthIncome,
  type MonthIncomeRecurring,
} from "../api";
import { centsToInput, parseAmountCents } from "../components/DraftCard";
import { formatCents } from "../lib/money";
import { MONTHS, shiftPeriod, type Period } from "../lib/period";

export type IncomesProps = {
  period: Period;
  onPeriodChange: (period: Period) => void;
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

function periodKey(p: Period): string {
  return `${p.year}-${p.month}`;
}

export function Incomes({ period, onPeriodChange }: IncomesProps) {
  const key = periodKey(period);
  const [loaded, setLoaded] = useState<{
    key: string;
    data: MonthIncome;
  } | null>(null);
  const [loadError, setLoadError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [actionError, setActionError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [sheetItem, setSheetItem] = useState<MonthIncomeRecurring | null>(null);
  const [sheetValue, setSheetValue] = useState("");
  const [sheetWarning, setSheetWarning] = useState<string | null>(null);
  const currentKey = useRef(key);
  const busyRef = useRef<Set<string>>(new Set());

  const fetchMonth = useCallback((p: Period) => {
    const k = periodKey(p);
    return getMonthIncome(p.year, p.month)
      .then((data) => {
        if (currentKey.current !== k) return;
        setLoaded({ key: k, data });
        setLoadError(null);
      })
      .catch((err) => {
        if (currentKey.current !== k) return;
        setLoadError({ key: k, message: errorMessage(err) });
      });
  }, []);

  useEffect(() => {
    currentKey.current = key;
    void fetchMonth({ year: period.year, month: period.month });
  }, [key, period.year, period.month, fetchMonth]);

  function setBusyFor(id: string, on: boolean) {
    if (on) busyRef.current.add(id);
    else busyRef.current.delete(id);
    setBusy(new Set(busyRef.current));
  }

  async function submit(item: MonthIncomeRecurring, cents: number | null) {
    const id = item.recurring_income_id;
    if (busyRef.current.has(id)) return;
    setBusyFor(id, true);
    setActionError(null);
    const p = { year: period.year, month: period.month };
    try {
      if (cents === null) await unmarkIncomeReceived(id, p.year, p.month);
      else await markIncomeReceived(id, p.year, p.month, cents);
    } catch (err) {
      if (currentKey.current === periodKey(p)) {
        setActionError({ key: periodKey(p), message: errorMessage(err) });
      }
    }
    await fetchMonth(p);
    setBusyFor(id, false);
  }

  function onToggle(item: MonthIncomeRecurring) {
    if (busyRef.current.has(item.recurring_income_id)) return;
    if (item.status === "recebida") {
      void submit(item, null);
    } else if (item.estimated || item.amount_cents === null) {
      setSheetItem(item);
      setSheetValue(
        item.amount_cents === null ? "" : centsToInput(item.amount_cents),
      );
      setSheetWarning(null);
    } else {
      void submit(item, item.amount_cents);
    }
  }

  function confirmSheet() {
    if (!sheetItem) return;
    const cents = parseAmountCents(sheetValue);
    if (cents === null || cents <= 0) {
      setSheetWarning("Digite um valor válido, como 3500,00.");
      return;
    }
    const item = sheetItem;
    setSheetItem(null);
    void submit(item, cents);
  }

  const data = loaded && loaded.key === key ? loaded.data : null;
  const error =
    (actionError && actionError.key === key ? actionError.message : null) ??
    (loadError && loadError.key === key ? loadError.message : null);
  const tilde = data?.estimated ? "~" : "";

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">
        Entradas do mês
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

      {error && (
        <p role="alert" className="m-0 mb-2 text-destructive">
          {error}
        </p>
      )}

      {!data ? (
        !error && <p>Carregando…</p>
      ) : (
        <>
          <section className="mb-4 rounded-lg border border-border bg-surface p-4">
            <p className="m-0 text-sm text-muted-foreground">
              Entrou para você
            </p>
            <p className="m-0 font-display text-3xl font-semibold text-valor">
              {formatCents(data.received_cents)}
            </p>
          </section>

          <ul
            aria-label="Rendas fixas"
            className="m-0 mb-4 flex list-none flex-col gap-2 p-0"
          >
            {data.recurring.map((item) => {
              const received = item.status === "recebida";
              const value =
                item.amount_cents === null
                  ? "a definir"
                  : `${item.estimated ? "~" : ""}${formatCents(item.amount_cents)}`;
              return (
                <li
                  key={item.recurring_income_id}
                  className={`flex items-center gap-2 rounded-lg border border-border bg-surface p-2 ${
                    received ? "opacity-60" : ""
                  }`}
                >
                  <Checkbox
                    className="size-11 shrink-0 rounded-full"
                    aria-label={`Marcar ${item.name} como recebida`}
                    checked={received}
                    disabled={busy.has(item.recurring_income_id)}
                    onCheckedChange={() => onToggle(item)}
                  />
                  <span className="min-w-0 flex-1 font-medium">
                    {item.name}
                  </span>
                  <span className={item.estimated ? "text-valor" : ""}>
                    {value}
                  </span>
                </li>
              );
            })}
          </ul>

          {data.extras.length > 0 && (
            <ul
              aria-label="Entradas avulsas"
              className="m-0 mb-4 flex list-none flex-col gap-2 p-0"
            >
              {data.extras.map((e) => (
                <li
                  key={e.id}
                  className="flex justify-between gap-2 rounded-lg border border-border bg-surface p-3"
                >
                  <span>{e.description}</span>
                  <span>{formatCents(e.amount_cents)}</span>
                </li>
              ))}
            </ul>
          )}

          <section
            aria-label="Sobra do mês"
            className="mb-4 rounded-lg border border-border bg-surface p-4"
          >
            <p className="m-0 mb-2 text-sm text-muted-foreground">
              Previsto − sua parte dos gastos = sobra prevista
            </p>
            <p className="m-0 flex justify-between">
              <span>Previsto</span>
              <span>
                {tilde}
                {formatCents(data.expected_cents)}
              </span>
            </p>
            <p className="m-0 flex justify-between">
              <span>Seus gastos</span>
              <span>{formatCents(data.spending_cents)}</span>
            </p>
            <p className="m-0 flex justify-between font-semibold">
              <span>Sobra prevista</span>
              <span>
                {tilde}
                {formatCents(data.leftover_cents)}
              </span>
            </p>
          </section>

          {data.people.length > 0 && (
            <ul
              aria-label="Pessoas da casa"
              className="m-0 flex list-none flex-col gap-2 p-0"
            >
              {data.people.map((p) => (
                <li
                  key={p.person_id}
                  className="flex justify-between gap-2 text-sm"
                >
                  {p.shared ? (
                    <>
                      <span>{p.name}</span>
                      <span>
                        {p.total_cents === null
                          ? ""
                          : formatCents(p.total_cents)}
                      </span>
                    </>
                  ) : (
                    <span className="text-muted-foreground">
                      {p.name} não mostra a renda
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <Sheet
        open={sheetItem !== null}
        onOpenChange={(open) => {
          if (!open) setSheetItem(null);
        }}
      >
        <SheetContent side="bottom">
          <SheetHeader>
            <SheetTitle>{sheetItem?.name}</SheetTitle>
            <SheetDescription>
              O valor muda todo mês. Confirme ou corrija quanto entrou.
            </SheetDescription>
          </SheetHeader>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              confirmSheet();
            }}
          >
            <Input
              aria-label="Valor recebido"
              inputMode="decimal"
              value={sheetValue}
              onChange={(e) => setSheetValue(e.target.value)}
            />
            {sheetWarning && (
              <p role="alert" className="m-0 text-sm text-aviso">
                {sheetWarning}
              </p>
            )}
            <Button type="submit">Marcar como recebida</Button>
          </form>
        </SheetContent>
      </Sheet>
    </main>
  );
}
