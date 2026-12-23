export type Period = { year: number; month: number };

export const MONTHS = [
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

export function currentPeriod(): Period {
  const today = new Date();
  return { year: today.getFullYear(), month: today.getMonth() + 1 };
}

/** Hoje, no mês de hoje; nos outros, o dia 1º (AAAA-MM-DD, pela data do aparelho). */
export function defaultDateIn(p: Period): string {
  const today = new Date();
  const now = currentPeriod();
  const day =
    p.year === now.year && p.month === now.month ? today.getDate() : 1;
  return [p.year, p.month, day]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
}

export function shiftPeriod(p: Period, delta: number): Period {
  // Índice contínuo de meses: dezembro + 1 vira janeiro do ano seguinte.
  const index = p.year * 12 + (p.month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}
