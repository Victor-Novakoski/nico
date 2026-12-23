import type { Purchase } from "../api";
import type { Period } from "../lib/period";

export type OpenInvoice = (cardId: string, at: Period) => void;

/** Diz em que fatura a compra salva entrou; tocar abre a fatura. À vista não mostra nada. */
export function SavedInvoice({
  purchase,
  onOpen,
}: {
  purchase: Purchase | null;
  onOpen?: OpenInvoice;
}) {
  const first = purchase?.installments_list?.[0];
  if (!purchase || !first) return null;
  const { year, month, due_date } = first.invoice;
  const [, dueMonth, dueDay] = due_date.split("-");
  const subject =
    purchase.installments > 1 ? `A parcela ${first.number} entrou` : "Entrou";
  const text = `${subject} na fatura que vence em ${dueDay}/${dueMonth}`;
  if (!onOpen) return <p className="m-0 text-sm text-meio">{text}</p>;
  return (
    <button
      type="button"
      className="-my-1 min-h-11 self-start text-left text-sm text-meio underline underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => onOpen(purchase.payment_method_id, { year, month })}
    >
      {text}
    </button>
  );
}
