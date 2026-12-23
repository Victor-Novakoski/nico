/** A data (AAAA-MM-DD) ainda não chegou, pelo relógio do aparelho. */
export function isFuture(iso: string): boolean {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day) > new Date();
}
