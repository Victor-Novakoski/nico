import { useEffect, useState, type ReactNode } from "react";
import {
  BigMoney,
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
import { defaultDateIn } from "../lib/period";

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

export function CashMonth({
  personId = null,
  onPurchaseChanged,
  tabs,
}: {
  personId?: string | null;
  onPurchaseChanged?: () => void;
  tabs?: ReactNode;
}) {
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);

  const [cash, setCash] = useState<CashMonthData | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // Sobe quando um gasto é mudado ou apagado daqui, para buscar o mês de novo.
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([listPeople(), listPaymentMethods(true)])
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
  }, [year, month, version]);

  function shiftMonth(delta: number) {
    // Índice contínuo de meses: dezembro + 1 vira janeiro do ano seguinte.
    const index = year * 12 + (month - 1) + delta;
    setYear(Math.floor(index / 12));
    setMonth((index % 12) + 1);
    setCash(null); // não deixa o total do mês anterior sob o título novo
    setLoading(true);
    setError(null);
  }

  // Para lançar, só os ativos; a lista e a edição conhecem os arquivados.
  const cashMethods = methods.filter(
    (m) => m.kind !== "credito" && !m.archived,
  );
  const personName = (id: string) =>
    people.find((p) => p.id === id)?.name ?? "—";
  const methodName = (id: string) =>
    methods.find((m) => m.id === id)?.name ?? "—";

  return (
    <main className={MONTH_MAIN}>
      <MonthHeader
        title="À vista"
        prefix="Gastos de "
        period={{ year, month }}
        onShift={shiftMonth}
        tabs={tabs}
      />

      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}

      {loading ? (
        <p>Carregando…</p>
      ) : cash ? (
        <>
          <BigMoney label="total à vista" cents={cash.total_cents} />
          <PeopleBar perPerson={cash.per_person} personName={personName} />
          <Button
            type="button"
            variant="outline"
            onClick={() => setAdding(true)}
          >
            Adicionar gasto
          </Button>
          <section>
            <h3 className={SECTION_TITLE}>Lançamentos</h3>
            {cash.items.length > 0 && (
              <p className="-mt-1 mb-1 text-[13px] text-muted-foreground">
                Toque num gasto para editar ou apagar.
              </p>
            )}
            {cash.items.length === 0 ? (
              <p className="m-0 text-muted-foreground">
                Nenhum gasto à vista neste mês.
              </p>
            ) : (
              <ul aria-label="Gastos à vista" className="m-0 list-none p-0">
                {cash.items.map((item) => (
                  <li key={item.purchase_id}>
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
                          {shortDate(item.purchase_date)} ·{" "}
                          {methodName(item.payment_method_id)}
                        </span>
                      </span>
                      <span className={ROW_VALUE}>
                        {formatCents(item.amount_cents)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {cash.pending_count > 0 && (
            <p role="status" className="m-0 text-[13px] text-aviso">
              {cash.pending_count === 1
                ? "1 lançamento ainda pra conferir"
                : `${cash.pending_count} lançamentos ainda pra conferir`}
            </p>
          )}
        </>
      ) : null}
      <AddPurchaseSheet
        open={adding}
        personId={personId}
        methods={cashMethods}
        methodId={cashMethods.length === 1 ? cashMethods[0].id : undefined}
        date={defaultDateIn({ year, month })}
        onClose={() => setAdding(false)}
        onSaved={() => {
          setVersion((v) => v + 1);
          onPurchaseChanged?.();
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
