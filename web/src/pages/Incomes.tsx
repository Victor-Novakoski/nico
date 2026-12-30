import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { Lock } from "lucide-react";
import {
  BigMoney,
  LIST_ROW,
  MONTH_MAIN,
  MonthHeader,
  ROW_VALUE,
  SECTION_TITLE,
} from "@/components/MonthParts";
import { IncomeSheet } from "@/components/IncomeSheet";
import {
  ClosedRecurringIncomes,
  RecurringIncomeSheet,
} from "@/components/RecurringIncomeSheet";
import { RoundCheck } from "@/components/RoundCheck";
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
  type MonthIncomeExtra,
  type MonthIncomeRecurring,
} from "../api";
import { centsToInput, parseAmountCents } from "../components/DraftCard";
import { formatCents } from "../lib/money";
import { defaultDateIn, shiftPeriod, type Period } from "../lib/period";

export type IncomesProps = {
  // Mudou uma avulsa: a contagem de Conferir pode ter mudado.
  onIncomeChanged?: () => void;
  period: Period;
  onPeriodChange: (period: Period) => void;
  tabs?: ReactNode;
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

function periodKey(p: Period): string {
  return `${p.year}-${p.month}`;
}

export function Incomes({
  period,
  onPeriodChange,
  onIncomeChanged,
  tabs,
}: IncomesProps) {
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
  const [editing, setEditing] = useState<MonthIncomeExtra | "new" | null>(null);
  const [recurringId, setRecurringId] = useState<string | null>(null);
  const [recurringVersion, setRecurringVersion] = useState(0);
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

  // Mudou a data para outro mês: a tela vai junto, para a entrada não sumir.
  function onSheetChanged(receivedOn?: string) {
    onIncomeChanged?.();
    const [year, month] = (receivedOn ?? "").split("-").map(Number);
    if (year && month && (year !== period.year || month !== period.month))
      onPeriodChange({ year, month });
    else void fetchMonth(period);
  }

  const data = loaded && loaded.key === key ? loaded.data : null;
  const error =
    (actionError && actionError.key === key ? actionError.message : null) ??
    (loadError && loadError.key === key ? loadError.message : null);
  const tilde = data?.estimated ? "~" : "";

  return (
    <main className={MONTH_MAIN}>
      <MonthHeader
        title="Entradas do mês"
        period={period}
        onShift={(delta) => onPeriodChange(shiftPeriod(period, delta))}
        tabs={tabs}
      />

      {error && (
        <p role="alert" className="m-0 mb-2 text-destructive">
          {error}
        </p>
      )}

      {!data ? (
        !error && <p>Carregando…</p>
      ) : (
        <>
          <BigMoney
            label="entrou pra você"
            cents={data.received_cents}
            tone="text-entrada"
          />

          <section
            aria-label="Sobra do mês"
            className="flex flex-col gap-2 rounded-[18px] border border-border bg-card px-4 py-3.5 text-sm"
          >
            <p className="m-0 flex items-baseline justify-between">
              <span className="text-muted-foreground">Previsto</span>
              <span className={`${ROW_VALUE} text-entrada`}>
                {tilde}
                {formatCents(data.expected_cents)}
              </span>
            </p>
            <p className="m-0 flex items-baseline justify-between">
              <span className="text-muted-foreground">
                Sua parte dos gastos
              </span>
              <span className={ROW_VALUE}>
                − {formatCents(data.spending_cents)}
              </span>
            </p>
            <p className="m-0 flex items-baseline justify-between border-t border-border pt-2 text-[15px]">
              <span>Sobra prevista</span>
              <span className="font-display text-2xl">
                {tilde}
                {formatCents(data.leftover_cents)}
              </span>
            </p>
          </section>

          {data.recurring.length > 0 && (
            <h3 className={`${SECTION_TITLE} mb-0!`}>Fixas</h3>
          )}
          <ul
            aria-label="Rendas fixas"
            className="m-0 -mt-4 flex list-none flex-col p-0"
          >
            {data.recurring.map((item) => {
              const received = item.status === "recebida";
              const value =
                item.amount_cents === null
                  ? "a definir"
                  : `${item.estimated ? "~" : ""}${formatCents(item.amount_cents)}`;
              return (
                <li key={item.recurring_income_id} className={LIST_ROW}>
                  <RoundCheck
                    tone="entrada"
                    aria-label={`Marcar ${item.name} como recebida`}
                    checked={received}
                    disabled={busy.has(item.recurring_income_id)}
                    onCheckedChange={() => onToggle(item)}
                  />
                  <button
                    type="button"
                    className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-left"
                    onClick={() => setRecurringId(item.recurring_income_id)}
                  >
                    <span className="min-w-0 flex-1 text-[15px] break-words">
                      {item.name}
                    </span>
                    <span className={ROW_VALUE}>{value}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          {data.extras.length > 0 && (
            <>
              <h3 className={`${SECTION_TITLE} mb-0!`}>Avulsas</h3>
              <ul
                aria-label="Entradas avulsas"
                className="m-0 -mt-4 flex list-none flex-col p-0"
              >
                {data.extras.map((e) => (
                  <li key={e.id}>
                    <button
                      type="button"
                      className={`${LIST_ROW} w-full text-left`}
                      onClick={() => setEditing(e)}
                    >
                      <span
                        aria-hidden="true"
                        className="w-6 text-center text-lg text-entrada"
                      >
                        +
                      </span>
                      <span className="min-w-0 flex-1 text-[15px] break-words">
                        {e.description}
                      </span>
                      <span className={ROW_VALUE}>
                        {formatCents(e.amount_cents)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}

          <Button
            type="button"
            variant="outline"
            onClick={() => setEditing("new")}
          >
            Adicionar entrada
          </Button>

          <ClosedRecurringIncomes
            version={recurringVersion}
            onChanged={() => void fetchMonth(period)}
          />

          {data.people.length > 0 && (
            <ul
              aria-label="Pessoas da casa"
              className="m-0 flex list-none flex-col gap-2 p-0"
            >
              {data.people.map((p) =>
                p.shared ? (
                  <li key={p.person_id} className={LIST_ROW}>
                    <span className="flex-1 text-[15px]">{p.name}</span>
                    <span className={ROW_VALUE}>
                      {p.total_cents === null ? "" : formatCents(p.total_cents)}
                    </span>
                  </li>
                ) : (
                  <li
                    key={p.person_id}
                    className="flex items-center gap-3 rounded-2xl border border-dashed border-border px-3.5 py-3 text-sm text-muted-foreground"
                  >
                    <Lock aria-hidden="true" className="size-[18px] shrink-0" />
                    <span>{p.name} não mostra a renda</span>
                  </li>
                ),
              )}
            </ul>
          )}
        </>
      )}

      <IncomeSheet
        target={editing}
        defaultDate={defaultDateIn(period)}
        onClose={() => setEditing(null)}
        onChanged={onSheetChanged}
      />
      <RecurringIncomeSheet
        recurringId={recurringId}
        onClose={() => setRecurringId(null)}
        onChanged={() => {
          setRecurringVersion((v) => v + 1);
          void fetchMonth(period);
        }}
      />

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
