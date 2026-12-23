import type { Ref } from "react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { MAX_INSTALLMENTS } from "@/lib/limits";
import type { NewPurchase } from "../api";

export type AmountIs = NonNullable<NewPurchase["amount_is"]>;

type Props = {
  // Menor parcela aceita: na mão é a 2 (a 1 é compra nova); a frase pode dizer "1 de 10".
  min: 1 | 2;
  count: number;
  current: string;
  amountIs: AmountIs;
  onCurrent: (value: string) => void;
  onAmountIs: (value: AmountIs) => void;
  currentRef?: Ref<HTMLInputElement>;
  doubt?: boolean;
};

export function validCurrent(current: string, count: number, min = 1): boolean {
  const first = Number(current);
  return Number.isInteger(first) && first >= min && first <= count;
}

/** Compra em andamento (decisão 016): em que parcela está e o que é o valor. */
export function OngoingFields({
  min,
  count,
  current,
  amountIs,
  onCurrent,
  onAmountIs,
  currentRef,
  doubt = false,
}: Props) {
  const first = Number(current);
  return (
    <>
      <label className="flex flex-col gap-2 font-semibold">
        Parcela atual
        <Input
          ref={currentRef}
          type="number"
          min={min}
          max={count}
          aria-invalid={doubt || undefined}
          className={doubt ? "border-aviso" : undefined}
          value={current}
          onChange={(e) => onCurrent(e.target.value)}
        />
      </label>
      {doubt && (
        <small className="-mt-2 text-aviso">Não entendi, preencha.</small>
      )}
      <label className="flex flex-col gap-2 font-semibold">
        O valor é
        <Select
          value={amountIs}
          onChange={(e) => onAmountIs(e.target.value as AmountIs)}
        >
          <option value="parcela">da parcela</option>
          <option value="total">total da compra</option>
        </Select>
      </label>
      {validCurrent(current, count, min) && count <= MAX_INSTALLMENTS && (
        <p className="m-0 text-sm text-muted-foreground">
          {first === count
            ? `Lança a parcela ${first}, em 1 fatura.`
            : `Lança as parcelas ${first} a ${count}, em ${count - first + 1} faturas.`}{" "}
          A parcela {first} entra na fatura aberta na data.
        </p>
      )}
    </>
  );
}
