import type { ReactNode } from "react";
import { formatCents } from "@/lib/money";
import { MONTHS, type Period } from "@/lib/period";

/** Peças comuns das telas da aba Mês (prancheta "Noturno · versão autoral"). */

export const MONTH_MAIN =
  "mx-auto flex max-w-[480px] flex-col gap-5 px-6 pt-6 pb-24 tabular-nums";
/** Linha de lista: sem caixa, só um traço embaixo. */
export const LIST_ROW =
  "flex min-h-12 items-center gap-2.5 border-b border-border py-2.5";
export const ROW_VALUE = "font-display text-[17px] whitespace-nowrap";
export const SECTION_TITLE =
  "m-0 mb-1 text-xs font-semibold tracking-[0.06em] text-muted-foreground uppercase";

const PERSON_TEXT = [
  "text-pessoa-1",
  "text-pessoa-2",
  "text-pessoa-3",
  "text-pessoa-4",
];
const PERSON_BG = ["bg-pessoa-1", "bg-pessoa-2", "bg-pessoa-3", "bg-pessoa-4"];

export function MonthHeader({
  title,
  prefix = "",
  period,
  onShift,
  tabs,
}: {
  /** Nome da visão, para leitor de tela; na imagem quem diz é a aba. */
  title: string;
  prefix?: string;
  period: Period | null;
  onShift: (delta: number) => void;
  tabs?: ReactNode;
}) {
  const arrow =
    "flex size-11 items-center justify-center rounded-full text-xl outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <header>
      <h1 className="sr-only">{title}</h1>
      <div className="flex min-h-11 items-center justify-between">
        {period ? (
          <>
            <h2 className="m-0 font-display text-[32px] leading-none font-medium tracking-[-0.01em]">
              <span className="sr-only">
                {`${prefix}${MONTHS[period.month - 1]} de ${period.year}`}
              </span>
              <span
                aria-hidden="true"
                className="inline-block first-letter:uppercase"
              >
                {MONTHS[period.month - 1]}
              </span>
            </h2>
            <div className="-mr-3 flex items-center text-sm text-muted-foreground">
              <button
                type="button"
                className={arrow}
                aria-label="Mês anterior"
                onClick={() => onShift(-1)}
              >
                ‹
              </button>
              <span aria-hidden="true">{period.year}</span>
              <button
                type="button"
                className={arrow}
                aria-label="Próximo mês"
                onClick={() => onShift(1)}
              >
                ›
              </button>
            </div>
          </>
        ) : null}
      </div>
      {tabs}
    </header>
  );
}

export function MonthTabs<T extends string>({
  views,
  value,
  onChange,
}: {
  views: { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    // Rola de lado dentro da própria fila; a página não alarga.
    <div className="-mx-6 mt-2 overflow-x-auto border-b border-border [scrollbar-width:none]">
      <div className="flex w-max gap-5 px-6">
        {views.map(({ id, label }) => (
          <button
            key={id}
            // A aba escolhida fica à vista quando a fila não cabe.
            ref={(el) => {
              if (el && value === id)
                el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
            }}
            type="button"
            aria-pressed={value === id}
            className={`-mb-px min-h-11 border-b-2 text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              value === id
                ? "border-foreground font-semibold text-foreground"
                : "border-transparent text-muted-foreground"
            }`}
            onClick={() => onChange(id)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** O número grande da tela, com os centavos menores. */
export function BigMoney({
  label,
  cents,
  approximate = false,
  note,
  testId,
  tone = "text-foreground",
}: {
  label: string;
  cents: number;
  approximate?: boolean;
  note?: ReactNode;
  testId?: string;
  tone?: string;
}) {
  const text = formatCents(cents);
  const comma = text.lastIndexOf(",");
  // Valor de milhão não cabe no tamanho cheio.
  const size = text.length > 12 ? "text-[40px]" : "text-[52px]";
  return (
    <div className="flex flex-col gap-1">
      <p className="m-0 text-[13px] text-muted-foreground">{label}</p>
      <p
        data-testid={testId}
        className={`m-0 font-display ${size} leading-none font-medium tracking-[-0.03em] whitespace-nowrap ${tone}`}
      >
        {approximate && "~"}
        {text.slice(0, comma)}
        <span className="text-[0.47em] text-muted-foreground">
          {text.slice(comma)}
        </span>
      </p>
      {note && (
        <p className="m-0 mt-1 font-display text-[15px] text-muted-foreground italic">
          {note}
        </p>
      )}
    </div>
  );
}

/** Barra com a parte de cada pessoa, na cor de cada uma. */
export function PeopleBar({
  perPerson,
  personName,
}: {
  perPerson: Record<string, number>;
  personName: (id: string) => string;
}) {
  const entries = Object.entries(perPerson);
  if (entries.length === 0) return null;
  const total = entries.reduce((sum, [, cents]) => sum + cents, 0);
  return (
    <section>
      <h3 className="sr-only">Por pessoa</h3>
      {total > 0 && (
        <div
          aria-hidden="true"
          className="mb-2.5 flex h-2.5 gap-[3px] overflow-hidden rounded-full"
        >
          {entries.map(([id, cents], i) => (
            <div
              key={id}
              className={PERSON_BG[i % PERSON_BG.length]}
              style={{ width: `${(cents / total) * 100}%` }}
            />
          ))}
        </div>
      )}
      <ul
        aria-label="Total por pessoa"
        className="m-0 flex list-none flex-wrap justify-between gap-x-4 gap-y-1 p-0 text-[15px]"
      >
        {entries.map(([id, cents], i) => (
          <li key={id} className="flex items-baseline gap-1.5">
            <span className={PERSON_TEXT[i % PERSON_TEXT.length]}>
              {personName(id)}
            </span>
            <span
              data-testid={`person-total-${id}`}
              className="font-display text-lg"
            >
              {formatCents(cents)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "●●●○○": quantas já foram. Só enfeite; o texto ao lado diz o número. */
export function Dots({ done, total }: { done: number; total: number }) {
  if (total < 1 || total > 12) return null;
  return (
    <span
      aria-hidden="true"
      className="text-[11px] tracking-[2px] text-parcelas"
    >
      {"●".repeat(done)}
      {"○".repeat(Math.max(total - done, 0))}
    </span>
  );
}

const DAY_MS = 86_400_000;

function dayNumber(iso: string): number {
  const [year, month, day] = iso.split("-").map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

function dayMonth(iso: string): string {
  const [, month, day] = iso.split("-");
  return `${day}/${month}`;
}

/** Linha do tempo da fatura: abriu, hoje, fecha, vence. */
export function InvoiceTimeline({
  opens,
  closes,
  due,
  today,
}: {
  opens: string;
  closes: string;
  due: string;
  today: string;
}) {
  const start = dayNumber(opens);
  const span = Math.max(dayNumber(due) - start, 1);
  const at = (iso: string) => ((dayNumber(iso) - start) / span) * 100;
  const now = at(today);
  const showToday = now >= 0 && now <= 100;
  const dot =
    "absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-background";
  // Perto da ponta o texto bateria no vizinho.
  const closesLabel = Math.min(Math.max(at(closes), 24), 74);
  return (
    <div className="text-xs leading-tight text-muted-foreground">
      <div aria-hidden="true" className="relative mb-1 h-4">
        {showToday && (
          <span
            className="absolute whitespace-nowrap text-valor"
            style={
              now > 80
                ? { right: 0 }
                : now < 12
                  ? { left: 0 }
                  : { left: `${now}%`, transform: "translateX(-50%)" }
            }
          >
            hoje, {dayMonth(today)}
          </span>
        )}
      </div>
      <div aria-hidden="true" className="relative mx-[5px] mb-1.5 h-4">
        <span className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 bg-border" />
        <span
          className="absolute left-0 top-1/2 h-0.5 -translate-y-1/2 bg-foreground"
          style={{ width: `${Math.min(Math.max(now, 0), 100)}%` }}
        />
        <span
          className={`${dot} border-foreground bg-foreground`}
          style={{ left: 0 }}
        />
        <span
          className={`${dot} border-foreground`}
          style={{ left: `${at(closes)}%` }}
        />
        <span
          className={`${dot} border-muted-foreground`}
          style={{ left: "100%" }}
        />
        {showToday && (
          <span
            className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-valor"
            style={{ left: `${now}%` }}
          />
        )}
      </div>
      <dl className="relative m-0 h-8">
        <div className="absolute left-0">
          <dt>abriu</dt>
          <dd className="m-0">{dayMonth(opens)}</dd>
        </div>
        <div
          className="absolute -translate-x-1/2 text-center text-foreground"
          style={{ left: `${closesLabel}%` }}
        >
          <dt>fecha</dt>
          <dd className="m-0">{dayMonth(closes)}</dd>
        </div>
        <div className="absolute right-0 text-right">
          <dt>vence</dt>
          <dd className="m-0">{dayMonth(due)}</dd>
        </div>
      </dl>
    </div>
  );
}
