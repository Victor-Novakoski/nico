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

export function shiftPeriod(p: Period, delta: number): Period {
  // Índice contínuo de meses: dezembro + 1 vira janeiro do ano seguinte.
  const index = p.year * 12 + (p.month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}
