import type { Purchase, PurchaseInstallment } from "../api";
import { MONTHS } from "./period";

// Compra lançada a partir de uma parcela do meio (decisão 016).
export function isOngoing(p: Purchase): boolean {
  return (p.first_installment ?? 1) > 1;
}

export function remaining(p: Purchase): string {
  const first = p.first_installment!;
  return first === p.installments
    ? `parcela ${first} de ${p.installments}`
    : `parcelas ${first} a ${p.installments}`;
}

export function invoicesText(list: PurchaseInstallment[]): string {
  const sorted = [...list].sort((a, b) => a.number - b.number);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const month = ({ invoice }: PurchaseInstallment) =>
    `${MONTHS[invoice.month - 1]} de ${invoice.year}`;
  return first === last
    ? `Parcela ${first.number} na fatura de ${month(first)}.`
    : `Parcela ${first.number} na fatura de ${month(first)}; parcela ${last.number} na de ${month(last)}.`;
}
