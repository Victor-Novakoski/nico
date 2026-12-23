import type { ReactNode } from "react";
import type { DraftSpan } from "../api";

const FIELDS: Record<string, { color: string; label: string }> = {
  amount_cents: { color: "var(--valor)", label: "Valor" },
  description: { color: "var(--oque)", label: "O quê" },
  method_id: { color: "var(--meio)", label: "Meio" },
  installments: { color: "var(--parcelas)", label: "Parcelas" },
  recurring_day: { color: "var(--entrada)", label: "Repete" },
};

type Props = { phrase: string; spans?: DraftSpan[] };

export function PhraseHighlight({ phrase, spans = [] }: Props) {
  const valid = [...spans]
    .filter(
      (s) =>
        s.field in FIELDS &&
        s.start >= 0 &&
        s.start < s.end &&
        s.end <= phrase.length,
    )
    .sort((a, b) => a.start - b.start);

  const parts: ReactNode[] = [];
  let pos = 0;
  for (const s of valid) {
    if (s.start < pos) continue; // sobrepõe o anterior
    if (s.start > pos) parts.push(phrase.slice(pos, s.start));
    parts.push(
      <span
        key={`${s.field}-${s.start}`}
        data-field={s.field}
        className="underline decoration-2 underline-offset-[6px]"
        style={{ color: FIELDS[s.field].color }}
      >
        {phrase.slice(s.start, s.end)}
      </span>,
    );
    pos = s.end;
  }
  if (pos < phrase.length) parts.push(phrase.slice(pos));

  const used = Object.entries(FIELDS)
    .filter(([field]) => valid.some((s) => s.field === field))
    .map(([, f]) => f);

  return (
    <div>
      <p className="font-display text-2xl leading-[1.6] break-words">{parts}</p>
      {used.length > 0 && (
        <ul className="mt-3 flex list-none flex-wrap gap-x-3.5 gap-y-1 p-0 text-xs text-muted-foreground">
          {used.map((f) => (
            <li key={f.label} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block size-[7px] rounded-full"
                style={{ backgroundColor: f.color }}
              />
              {f.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
