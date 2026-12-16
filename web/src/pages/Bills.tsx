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
  getMonthBills,
  listPaymentMethods,
  markBillPaid,
  unmarkBillPaid,
  type MonthBill,
  type PaymentMethod,
} from "../api";
import { centsToInput, parseAmountCents } from "../components/DraftCard";
import { formatCents } from "../lib/money";
import { MONTHS, shiftPeriod, type Period } from "../lib/period";

export type BillsProps = {
  period: Period;
  onPeriodChange: (period: Period) => void;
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

function todayIso(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function byDueDate(a: MonthBill, b: MonthBill): number {
  return a.due_date.localeCompare(b.due_date);
}

function periodKey(p: Period): string {
  return `${p.year}-${p.month}`;
}

export function Bills({ period, onPeriodChange }: BillsProps) {
  const key = periodKey(period);
  // Cada resposta guarda o mês de que veio; só vale se for o mês da tela.
  const [loaded, setLoaded] = useState<{
    key: string;
    bills: MonthBill[];
  } | null>(null);
  const [loadError, setLoadError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [actionError, setActionError] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [sheetBill, setSheetBill] = useState<MonthBill | null>(null);
  const [sheetValue, setSheetValue] = useState("");
  const [sheetWarning, setSheetWarning] = useState<string | null>(null);
  const currentKey = useRef(key);
  const busyRef = useRef<Set<string>>(new Set());

  const fetchMonth = useCallback((p: Period) => {
    const k = periodKey(p);
    return getMonthBills(p.year, p.month)
      .then((bills) => {
        if (currentKey.current !== k) return;
        setLoaded({ key: k, bills });
        setLoadError(null);
      })
      .catch((err) => {
        if (currentKey.current !== k) return;
        setLoadError({ key: k, message: errorMessage(err) });
      });
  }, []);

  useEffect(() => {
    let active = true;
    listPaymentMethods()
      .then((ms) => {
        if (active) setMethods(ms);
      })
      .catch(() => {
        // Sem a lista, só some o texto de fatura; as contas continuam.
      });
    return () => {
      active = false;
    };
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

  async function submit(bill: MonthBill, cents: number | null) {
    if (busyRef.current.has(bill.bill_id)) return;
    setBusyFor(bill.bill_id, true);
    setActionError(null);
    const p = { year: period.year, month: period.month };
    try {
      if (cents === null) await unmarkBillPaid(bill.bill_id, p.year, p.month);
      else await markBillPaid(bill.bill_id, p.year, p.month, cents);
    } catch (err) {
      if (currentKey.current === periodKey(p)) {
        setActionError({ key: periodKey(p), message: errorMessage(err) });
      }
    }
    // Sempre busca de novo: reordena e, se deu erro, volta ao estado real.
    await fetchMonth(p);
    setBusyFor(bill.bill_id, false);
  }

  function onToggle(bill: MonthBill) {
    if (!bill.can_edit || busyRef.current.has(bill.bill_id)) return;
    if (bill.status === "paga") {
      void submit(bill, null);
    } else if (bill.estimated || bill.amount_cents === null) {
      setSheetBill(bill);
      setSheetValue(
        bill.amount_cents === null ? "" : centsToInput(bill.amount_cents),
      );
      setSheetWarning(null);
    } else {
      void submit(bill, bill.amount_cents);
    }
  }

  function confirmSheet() {
    if (!sheetBill) return;
    const cents = parseAmountCents(sheetValue);
    if (cents === null || cents <= 0) {
      setSheetWarning("Digite um valor válido, como 120,50.");
      return;
    }
    const bill = sheetBill;
    setSheetBill(null);
    void submit(bill, cents);
  }

  const bills = loaded && loaded.key === key ? loaded.bills : null;
  const error =
    (actionError && actionError.key === key ? actionError.message : null) ??
    (loadError && loadError.key === key ? loadError.message : null);
  const today = todayIso();
  const isCurrentMonth = today.startsWith(
    `${period.year}-${String(period.month).padStart(2, "0")}`,
  );

  const methodOf = (id: string) => methods.find((m) => m.id === id);
  const cardName = (bill: MonthBill) => {
    const m = methodOf(bill.payment_method_id);
    return m && m.kind === "credito" ? m.name : null;
  };

  const paid = (bills ?? []).filter((b) => b.status === "paga").sort(byDueDate);
  const toPay = (bills ?? [])
    .filter((b) => b.status === "a_pagar")
    .sort(byDueDate);
  const ordered = [...paid, ...toPay];
  const remaining = toPay.reduce((sum, b) => sum + (b.amount_cents ?? 0), 0);
  const approximate = toPay.some((b) => b.estimated || b.amount_cents === null);
  const daysInMonth = new Date(period.year, period.month, 0).getDate();
  const dayOf = (iso: string) => Number(iso.split("-")[2]);
  const percent = (day: number) =>
    `${((Math.min(Math.max(day, 1), daysInMonth) - 1) / (daysInMonth - 1)) * 100}%`;

  function renderItem(bill: MonthBill) {
    const isPaid = bill.status === "paga";
    const overdue = !isPaid && bill.due_date < today;
    const card = cardName(bill);
    const value =
      bill.amount_cents === null
        ? "a definir"
        : `${bill.estimated ? "~" : ""}${formatCents(bill.amount_cents)}`;
    return (
      <li
        key={bill.bill_id}
        className={`flex items-start gap-2 rounded-lg border border-border bg-surface p-2 ${
          isPaid ? "opacity-60" : ""
        }`}
      >
        <Checkbox
          className="size-11 shrink-0 rounded-full"
          aria-label={`Marcar ${bill.name} como paga`}
          checked={isPaid}
          disabled={!bill.can_edit || busy.has(bill.bill_id)}
          onCheckedChange={() => onToggle(bill)}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1 pt-1">
          <div className="flex justify-between gap-2">
            <span className="font-medium">{bill.name}</span>
            <span className={bill.estimated ? "text-valor" : ""}>{value}</span>
          </div>
          <p className="m-0 text-sm text-muted-foreground">
            {shortDate(bill.due_date)}
            {overdue && <span className="ml-2 text-aviso">venceu</span>}
            {card && (
              <span className="ml-2">
                {isPaid
                  ? `na fatura do ${card}`
                  : `vai para a fatura do ${card}`}
              </span>
            )}
          </p>
          {bill.installment_total !== null &&
            bill.installment_number !== null && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <span>
                  {bill.installment_number} de {bill.installment_total}
                </span>
                <div
                  role="progressbar"
                  aria-label={`Parcelas de ${bill.name}`}
                  aria-valuemin={0}
                  aria-valuemax={bill.installment_total}
                  aria-valuenow={bill.installment_number}
                  className="h-1.5 flex-1 overflow-hidden rounded-full bg-border"
                >
                  <div
                    className="h-full bg-valor"
                    style={{
                      width: `${(bill.installment_number / bill.installment_total) * 100}%`,
                    }}
                  />
                </div>
              </div>
            )}
          {!bill.can_edit && (
            <p className="m-0 text-sm text-muted-foreground">
              Só quem cadastrou ou o dono do meio marca.
            </p>
          )}
        </div>
      </li>
    );
  }

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">
        Contas do mês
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

      {!bills ? (
        !error && <p>Carregando…</p>
      ) : bills.length === 0 ? (
        <p>Nenhuma conta neste mês. Cadastre em Mais › Contas fixas.</p>
      ) : (
        <>
          <div
            aria-hidden="true"
            className="relative mx-3 mb-6 h-11 border-b border-border"
          >
            {ordered.map((b) => (
              <span
                key={b.bill_id}
                data-testid="timeline-dot"
                className={`absolute bottom-1 size-3 -translate-x-1/2 rounded-full border border-valor ${
                  b.status === "paga" ? "bg-valor" : "bg-transparent"
                }`}
                style={{ left: percent(dayOf(b.due_date)) }}
              />
            ))}
            {isCurrentMonth && (
              <span
                data-testid="timeline-today"
                className="absolute inset-y-0 flex -translate-x-1/2 flex-col items-center text-xs leading-4 text-aviso"
                style={{ left: percent(Number(today.split("-")[2])) }}
              >
                hoje
                <span className="w-px flex-1 bg-aviso/60" />
              </span>
            )}
          </div>

          <ul
            aria-label="Contas do mês"
            className="m-0 mb-4 flex list-none flex-col gap-2 p-0"
          >
            {ordered.map(renderItem)}
          </ul>

          <section className="rounded-lg border border-border bg-surface p-4">
            <p className="m-0 text-sm text-muted-foreground">Falta pagar</p>
            <p className="m-0 font-display text-3xl font-semibold text-valor">
              {approximate ? "~" : ""}
              {formatCents(remaining)}
            </p>
          </section>
        </>
      )}

      <Sheet
        open={sheetBill !== null}
        onOpenChange={(open) => {
          if (!open) setSheetBill(null);
        }}
      >
        <SheetContent side="bottom">
          <SheetHeader>
            <SheetTitle>{sheetBill?.name}</SheetTitle>
            <SheetDescription>
              O valor muda todo mês. Confirme ou corrija quanto você pagou.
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
              aria-label="Valor pago"
              inputMode="decimal"
              value={sheetValue}
              onChange={(e) => setSheetValue(e.target.value)}
            />
            {sheetWarning && (
              <p role="alert" className="m-0 text-sm text-aviso">
                {sheetWarning}
              </p>
            )}
            <Button type="submit">Marcar como paga</Button>
          </form>
        </SheetContent>
      </Sheet>
    </main>
  );
}
