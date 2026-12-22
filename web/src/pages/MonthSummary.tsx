import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  ApiError,
  getMonthCategories,
  listPeople,
  type CategorySummary,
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

/** Parte do total em porcentagem inteira, só para exibir. */
function percent(cents: number, total: number): string {
  if (total <= 0) return "0%";
  return `${Math.round((cents * 100) / total)}%`;
}

export function MonthSummary() {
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
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">Categorias</h1>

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

      <label className="mb-4 flex flex-col gap-1 text-sm">
        Pessoa
        <select
          className="h-11 rounded-md border border-border bg-surface px-2"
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
          <section className="mb-4 rounded-lg border border-border bg-surface p-4">
            <p className="m-0 text-sm text-muted-foreground">Total do mês</p>
            <p className="m-0 font-display text-4xl font-semibold text-valor">
              {formatCents(summary.total_cents)}
            </p>
          </section>

          {isEmpty ? (
            <p>Nenhum gasto neste mês.</p>
          ) : (
            <ul
              aria-label="Total por categoria"
              className="m-0 flex list-none flex-col gap-2 p-0"
            >
              {summary.categories.map((cat) => {
                const open = expanded.has(cat.id);
                const hasSubs = cat.subcategories.length > 0;
                return (
                  <li
                    key={cat.id}
                    className="rounded-lg border border-border bg-surface p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      {hasSubs ? (
                        <button
                          type="button"
                          className="min-h-11 flex-1 text-left font-semibold"
                          aria-expanded={open}
                          onClick={() => toggle(cat.id)}
                        >
                          {open ? "▾" : "▸"} {cat.name}
                        </button>
                      ) : (
                        <span className="flex-1 font-semibold">{cat.name}</span>
                      )}
                      <span>{formatCents(cat.total_cents)}</span>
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
                <li className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface p-3">
                  <span className="flex-1 font-semibold">Sem categoria</span>
                  <span>{formatCents(summary.uncategorized_cents)}</span>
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
