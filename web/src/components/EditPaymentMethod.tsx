import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CardDays } from "./CardDays";
import {
  ApiError,
  updatePaymentMethod,
  type PaymentMethod,
  type PaymentMethodPatch,
} from "../api";

type Props = {
  method: PaymentMethod;
  onSaved: (method: PaymentMethod) => void;
  onCancel: () => void;
};

export function EditPaymentMethod({ method, onSaved, onCancel }: Props) {
  const isCredit = method.kind === "credito";
  const [name, setName] = useState(method.name);
  const [closingDay, setClosingDay] = useState(
    String(method.closing_day ?? ""),
  );
  const [dueDay, setDueDay] = useState(String(method.due_day ?? ""));
  const [invoices, setInvoices] = useState<"refazer" | "manter" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const daysChanged =
    isCredit &&
    (Number(closingDay) !== method.closing_day ||
      Number(dueDay) !== method.due_day);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const body: PaymentMethodPatch = { name };
    if (daysChanged) {
      if (!invoices) return;
      body.closing_day = Number(closingDay);
      body.due_day = Number(dueDay);
      body.invoices = invoices;
    }
    setSaving(true);
    setError(null);
    try {
      onSaved(await updatePaymentMethod(method.id, body));
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Sem conexão com o servidor. Tente de novo.",
      );
      setSaving(false);
    }
  }

  const id = `edit-${method.id}`;
  return (
    <form
      aria-label={`Editar ${method.name}`}
      onSubmit={handleSubmit}
      className="flex flex-col gap-2"
    >
      <label htmlFor={`${id}-name`} className="font-semibold">
        Nome do meio
      </label>
      <Input
        id={`${id}-name`}
        required
        maxLength={80}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {isCredit && (
        <CardDays
          idPrefix={id}
          closingDay={closingDay}
          dueDay={dueDay}
          onClosingDay={setClosingDay}
          onDueDay={setDueDay}
        />
      )}
      {daysChanged && (
        <fieldset className="m-0 mt-1 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-1 font-semibold">Por que mudou o dia?</legend>
          {(
            [
              [
                "refazer",
                "Estava errado aqui",
                "Refaz todas as faturas deste cartão com os dias novos.",
              ],
              [
                "manter",
                "O banco mudou a data",
                "As faturas que já existem ficam como estão.",
              ],
            ] as const
          ).map(([value, title, detail]) => (
            <label key={value} className="flex items-start gap-2">
              <input
                type="radio"
                name={`${id}-invoices`}
                required
                className="mt-1 size-4 accent-primary"
                checked={invoices === value}
                onChange={() => setInvoices(value)}
              />
              <span>
                {title}
                <small className="block text-muted-foreground">{detail}</small>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      <div className="mt-1 flex gap-2">
        <Button type="submit" disabled={saving}>
          {saving ? "Salvando…" : "Salvar"}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
