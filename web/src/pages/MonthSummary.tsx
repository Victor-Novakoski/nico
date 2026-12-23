import { useEffect, useState, type ReactNode } from "react";
import {
  BigMoney,
  MONTH_MAIN,
  MonthHeader,
  ROW_VALUE,
} from "@/components/MonthParts";
import {
  ApiError,
  getMonthCategories,
  listPeople,
  type CategorySummary,
  type Person,
} from "../api";
import { formatCents } from "../lib/money";

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

/** Parte do total em porcentagem inteira, só para exibir. */
function percent(cents: number, total: number): string {
  if (total <= 0) return "0%";
  return `${Math.round((cents * 100) / total)}%`;
}

export function MonthSummary({ tabs }: { tabs?: ReactNode }) {
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);
  const [personId, setPersonId] = useState("");

  const [summary, setSummary] = useState<CategorySummary | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listPeople()
      .then((ps) => {
        if (active) setPeople(ps);
      })
      .catch((err) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    getMonthCategories(year, month, personId || undefined)
      .then((data) => {
        if (!active) return;
        setSummary(data);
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
  }, [year, month, personId]);

  function shiftMonth(delta: number) {
    // Índice contínuo de meses: dezembro + 1 vira janeiro do ano seguinte.
    const index = year * 12 + (month - 1) + delta;
    setYear(Math.floor(index / 12));
    setMonth((index % 12) + 1);
    setSummary(null);
    setExpanded(new Set());
    setLoading(true);
    setError(null);
  }

  function changePerson(id: string) {
    setPersonId(id);
    setSummary(null);
    setLoading(true);
    setError(null);
  }

  function toggle(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const total = summary?.total_cents ?? 0;
  const isEmpty =
    summary !== null &&
    summary.categories.length === 0 &&
    summary.uncategorized_cents === 0;

  return (
    <main className={MONTH_MAIN}>
      <MonthHeader
        title="Categorias"
        prefix="Gastos de "
        period={{ year, month }}
        onShift={shiftMonth}
        tabs={tabs}
      />

      <label className="-mb-2 flex items-center gap-2 text-sm text-muted-foreground">
        Pessoa
        <select
          className="h-11 rounded-full border border-border bg-transparent px-3 text-foreground"
          value={personId}
          onChange={(e) => changePerson(e.target.value)}
        >
          <option value="">Todas</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>

      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}

      {loading ? (
        <p>Carregando…</p>
      ) : summary ? (
        <>
          <BigMoney label="total do mês" cents={summary.total_cents} />

          {isEmpty ? (
            <p>Nenhum gasto neste mês.</p>
          ) : (
            <ul aria-label="Total por categoria" className="m-0 list-none p-0">
              {summary.categories.map((cat) => {
                const open = expanded.has(cat.id);
                const hasSubs = cat.subcategories.length > 0;
                return (
                  <li key={cat.id} className="border-b border-border py-1">
                    <div className="flex items-center justify-between gap-2">
                      {hasSubs ? (
                        <button
                          type="button"
                          className="min-h-11 flex-1 text-left text-[15px]"
                          aria-expanded={open}
                          onClick={() => toggle(cat.id)}
                        >
                          {open ? "▾" : "▸"} {cat.name}
                        </button>
                      ) : (
                        <span className="flex min-h-11 flex-1 items-center text-[15px]">
                          {cat.name}
                        </span>
                      )}
                      <span className={ROW_VALUE}>
                        {formatCents(cat.total_cents)}
                      </span>
                      <span className="w-12 text-right text-sm text-muted-foreground">
                        {percent(cat.total_cents, total)}
                      </span>
                    </div>
                    {hasSubs && open && (
                      <ul
                        aria-label={`Subcategorias de ${cat.name}`}
                        className="mt-2 mb-0 flex list-none flex-col gap-1 p-0 pl-4"
                      >
                        {cat.subcategories.map((sub) => (
                          <li key={sub.id} className="flex justify-between">
                            <span>{sub.name}</span>
                            <span>
                              {formatCents(sub.total_cents)}{" "}
                              <span className="text-sm text-muted-foreground">
                                {percent(sub.total_cents, total)}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
              {summary.uncategorized_cents > 0 && (
                <li className="flex min-h-13 items-center justify-between gap-2 border-b border-border py-1">
                  <span className="flex-1 text-[15px]">Sem categoria</span>
                  <span className={ROW_VALUE}>
                    {formatCents(summary.uncategorized_cents)}
                  </span>
                  <span className="w-12 text-right text-sm text-muted-foreground">
                    {percent(summary.uncategorized_cents, total)}
                  </span>
                </li>
              )}
            </ul>
          )}
        </>
      ) : null}
    </main>
  );
}
