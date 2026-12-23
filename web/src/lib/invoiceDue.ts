// Só para mostrar na tela o efeito dos dias do cartão. Quem decide a fatura de cada
// compra é o servidor: `invoice_for` em `backend/src/nico/billing.py` (mesma regra).

function clamped(year: number, month: number, day: number): Date {
  const last = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(day, last));
}

/** Vencimento da fatura em que entra uma compra feita em `purchase`. */
export function dueDateFor(
  closingDay: number,
  dueDay: number,
  purchase: Date,
): Date | null {
  const valid = (d: number) => Number.isInteger(d) && d >= 1 && d <= 31;
  if (!valid(closingDay) || !valid(dueDay)) return null;
  const year = purchase.getFullYear();
  let month = purchase.getMonth();
  // Compra no dia do fechamento já entra na fatura seguinte.
  if (clamped(year, month, closingDay).getDate() <= purchase.getDate())
    month += 1;
  if (dueDay <= closingDay) month += 1;
  const first = new Date(year, month, 1);
  return clamped(first.getFullYear(), first.getMonth(), dueDay);
}
