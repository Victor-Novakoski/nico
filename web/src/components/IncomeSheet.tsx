import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  ApiError,
  createIncome,
  deleteIncome,
  makeIncomeRecurring,
  updateIncome,
  type IncomePatch,
  type MonthIncomeExtra,
} from "../api";
import { centsToInput, parseAmountCents } from "./DraftCard";
import { RecurringIncomeForm } from "./RecurringIncomeSheet";

type Props = {
  // "new": adicionar; null: fechada.
  target: MonthIncomeExtra | "new" | null;
  // Data que já vem preenchida ao adicionar (AAAA-MM-DD).
  defaultDate: string;
  onClose: () => void;
  // Salvou ou apagou: a tela de trás busca de novo. A data diz em que mês ela ficou.
  onChanged: (receivedOn?: string) => void;
};

/** Adicionar entrada (avulsa ou fixa), e editar ou apagar uma avulsa. */
export function IncomeSheet({ target, onClose, ...rest }: Props) {
  const isNew = target === "new";
  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-[480px] overflow-y-auto pb-6"
      >
        <SheetHeader>
          <SheetTitle className="text-xl">
            {isNew ? "Nova entrada" : "Entrada"}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {isNew
              ? "Adicione dinheiro que você recebeu."
              : "Edite ou apague esta entrada."}
          </SheetDescription>
        </SheetHeader>
        {isNew ? (
          <NewIncome onClose={onClose} {...rest} />
        ) : (
          target && (
            <IncomeForm
              key={target.id}
              income={target}
              onClose={onClose}
              {...rest}
            />
          )
        )}
      </SheetContent>
    </Sheet>
  );
}

function NewIncome(props: Omit<Props, "target">) {
  const [everyMonth, setEveryMonth] = useState(false);
  return (
    <>
      <div role="group" aria-label="Repetição" className="flex gap-2">
        {[false, true].map((option) => (
          <Button
            key={String(option)}
            type="button"
            variant={everyMonth === option ? "default" : "outline"}
            aria-pressed={everyMonth === option}
            className="flex-1"
            onClick={() => setEveryMonth(option)}
          >
            {option ? "Todo mês" : "Só desta vez"}
          </Button>
        ))}
      </div>
      {everyMonth ? (
        <RecurringIncomeForm
          income={null}
          onClose={props.onClose}
          onChanged={() => props.onChanged()}
        />
      ) : (
        <IncomeForm income={null} {...props} />
      )}
    </>
  );
}

function IncomeForm({
  income,
  defaultDate,
  onClose,
  onChanged,
}: Omit<Props, "target"> & { income: MonthIncomeExtra | null }) {
  // O mesmo id em toda tentativa: tocar de novo depois de um erro não duplica.
  const [newId] = useState(() => crypto.randomUUID());
  const [description, setDescription] = useState(income?.description ?? "");
  const [value, setValue] = useState(
    income ? centsToInput(income.amount_cents) : "",
  );
  const [date, setDate] = useState(income?.received_on ?? defaultDate);
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = income?.status === "pendente";

  async function run(action: () => Promise<unknown>, receivedOn?: string) {
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Sem conexão com o servidor. Tente de novo.",
      );
      setSaving(false);
      return;
    }
    onChanged(receivedOn);
    onClose();
  }

  // "monthly": salva o que mudou e a transforma em renda fixa.
  function submit(action?: "confirm" | "monthly") {
    const text = description.trim();
    const cents = parseAmountCents(value);
    if (!text) return setError("Informe a descrição.");
    if (cents === null || cents <= 0)
      return setError("Informe um valor válido.");
    if (!date) return setError("Informe a data.");
    if (!income) {
      return void run(
        () =>
          createIncome({
            id: newId,
            description: text,
            amount_cents: cents,
            received_on: date,
            status: "conferido",
          }),
        date,
      );
    }
    const patch: IncomePatch = {};
    if (text !== income.description) patch.description = text;
    if (cents !== income.amount_cents) patch.amount_cents = cents;
    if (date !== income.received_on) patch.received_on = date;
    if (action === "confirm") patch.status = "conferido";
    const changed = Object.keys(patch).length > 0;
    if (action === "monthly") {
      return void run(async () => {
        if (changed) await updateIncome(income.id, patch);
        await makeIncomeRecurring(income.id);
      }, date);
    }
    if (!changed) return onClose();
    void run(() => updateIncome(income.id, patch), date);
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-2"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor="income-description" className="font-semibold">
        Descrição
      </label>
      <Input
        id="income-description"
        maxLength={200}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <label htmlFor="income-value" className="font-semibold">
        Valor (R$)
      </label>
      <Input
        id="income-value"
        inputMode="decimal"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <label htmlFor="income-date" className="font-semibold">
        Data
      </label>
      <Input
        id="income-date"
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      {pending && (
        <Button
          type="button"
          size="lg"
          disabled={saving}
          onClick={() => submit("confirm")}
        >
          Conferir
        </Button>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant={pending ? "outline" : "default"}
          className="flex-1"
          disabled={saving}
        >
          {income ? "Salvar" : "Adicionar"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          onClick={onClose}
        >
          Cancelar
        </Button>
      </div>
      {income && date && (
        <div className="mt-1 flex flex-col gap-1">
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            aria-describedby="income-monthly-help"
            onClick={() => submit("monthly")}
          >
            Repete todo mês
          </Button>
          <small id="income-monthly-help" className="text-muted-foreground">
            Vira renda fixa, prevista para todo dia {Number(date.slice(8))}. O
            mês dela não conta em dobro.
          </small>
        </div>
      )}
      {income &&
        (asking ? (
          <div
            role="group"
            aria-label="Apagar entrada"
            className="mt-1 flex flex-col gap-2 rounded-xl border border-destructive p-3"
          >
            <p className="m-0 text-sm">
              Apagar “{income.description}”? Não dá para desfazer.
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="destructive"
                className="flex-1 text-background"
                disabled={saving}
                onClick={() => void run(() => deleteIncome(income.id))}
              >
                Sim, apagar
              </Button>
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                disabled={saving}
                onClick={() => setAsking(false)}
              >
                Não apagar
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            variant="ghost"
            className="text-destructive"
            disabled={saving}
            onClick={() => setAsking(true)}
          >
            Apagar entrada
          </Button>
        ))}
    </form>
  );
}
