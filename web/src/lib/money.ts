const BRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

/** Centavos inteiros → "R$ 1.234,56". */
export function formatCents(cents: number): string {
  return BRL.format(cents / 100);
}
