import { Input } from "@/components/ui/input";
import { dueDateFor } from "../lib/invoiceDue";

type Props = {
  idPrefix: string;
  closingDay: string;
  dueDay: string;
  onClosingDay: (value: string) => void;
  onDueDay: (value: string) => void;
};

/** Os dois dias do cartão e o que eles fazem com uma compra de hoje. */
export function CardDays({
  idPrefix,
  closingDay,
  dueDay,
  onClosingDay,
  onDueDay,
}: Props) {
  const due = dueDateFor(Number(closingDay), Number(dueDay), new Date());
  return (
    <>
      <label htmlFor={`${idPrefix}-closing`} className="font-semibold">
        Dia de fechamento (1 a 31)
      </label>
      <small className="-mt-1 text-muted-foreground">
        Quando a fatura vira: as compras vão para a próxima.
      </small>
      <Input
        id={`${idPrefix}-closing`}
        type="number"
        inputMode="numeric"
        min={1}
        max={31}
        required
        value={closingDay}
        onChange={(e) => onClosingDay(e.target.value)}
      />
      <label htmlFor={`${idPrefix}-due`} className="font-semibold">
        Dia de vencimento (1 a 31)
      </label>
      <small className="-mt-1 text-muted-foreground">
        Quando você paga a fatura.
      </small>
      <Input
        id={`${idPrefix}-due`}
        type="number"
        inputMode="numeric"
        min={1}
        max={31}
        required
        value={dueDay}
        onChange={(e) => onDueDay(e.target.value)}
      />
      {due && (
        <p role="status" className="m-0 text-sm text-parcelas">
          Uma compra feita hoje vence em {due.toLocaleDateString("pt-BR")}.
        </p>
      )}
    </>
  );
}
