import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  ApiError,
  closeRecurringIncome,
  createRecurringIncome,
  listRecurringIncomes,
  updateRecurringIncome,
  type RecurringIncome,
} from "../api";
import { centsToInput, parseAmountCents } from "./DraftCard";

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

type FormProps = {
  onClose: () => void;
  // Salvou ou encerrou: a tela de trás busca de novo.
  onChanged: () => void;
};

/** Renda fixa aberta pelo nome dela na lista do mês. */
export function RecurringIncomeSheet({
  recurringId,
  onClose,
  onChanged,
}: FormProps & { recurringId: string | null }) {
  return (
    <Sheet
      open={recurringId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-[480px] overflow-y-auto pb-6"
      >
        <SheetHeader>
          <SheetTitle className="text-xl">Renda fixa</SheetTitle>
          <SheetDescription className="sr-only">
            Edite ou encerre esta renda fixa.
          </SheetDescription>
        </SheetHeader>
        {recurringId && (
          <Loaded
            key={recurringId}
            recurringId={recurringId}
            onClose={onClose}
            onChanged={onChanged}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function Loaded({ recurringId, ...rest }: FormProps & { recurringId: string }) {
  // undefined: carregando; null: já encerrada (a lista só traz as ativas).
  const [item, setItem] = useState<RecurringIncome | null | undefined>();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listRecurringIncomes()
      .then((list) => {
        if (active) setItem(list.find((r) => r.id === recurringId) ?? null);
      })
      .catch((err) => {
        if (active) setError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [recurringId]);

  if (error)
    return (
      <p role="alert" className="m-0 text-destructive">
        {error}
      </p>
    );
  if (item === undefined) return <p className="m-0">Carregando…</p>;
  if (item === null)
    return (
      <p className="m-0">
        Esta renda já foi encerrada. O que entrou continua no mês em que entrou.
      </p>
    );
  return <RecurringIncomeForm income={item} {...rest} />;
}

/** Cadastra (sem `income`), edita ou encerra uma renda fixa. */
export function RecurringIncomeForm({
  income,
  onClose,
  onChanged,
}: FormProps & { income: RecurringIncome | null }) {
  const [name, setName] = useState(income?.name ?? "");
  const [day, setDay] = useState(income ? String(income.day) : "");
  const [kind, setKind] = useState(
    income && income.amount_cents === null ? "varia" : "fixo",
  );
  const [value, setValue] = useState(
    income?.amount_cents ? centsToInput(income.amount_cents) : "",
  );
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
      return;
    }
    onChanged();
    onClose();
  }

  function submit() {
    const text = name.trim();
    const dayNumber = /^\d+$/.test(day.trim()) ? Number(day) : 0;
    const cents = kind === "varia" ? null : parseAmountCents(value);
    if (!text) return setError("Informe o nome.");
    if (dayNumber < 1 || dayNumber > 31)
      return setError("O dia vai de 1 a 31.");
    if (kind === "fixo" && !cents) return setError("Informe um valor válido.");
    const data = { name: text, day: dayNumber, amount_cents: cents };
    void run(() =>
      income
        ? updateRecurringIncome(income.id, data)
        : createRecurringIncome(data),
    );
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
      <label htmlFor="recurring-name" className="font-semibold">
        Nome
      </label>
      <Input
        id="recurring-name"
        maxLength={120}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <label htmlFor="recurring-day" className="font-semibold">
        Dia em que cai (1 a 31)
      </label>
      <Input
        id="recurring-day"
        type="number"
        inputMode="numeric"
        min={1}
        max={31}
        value={day}
        onChange={(e) => setDay(e.target.value)}
      />
      <label htmlFor="recurring-kind" className="font-semibold">
        Tipo de valor
      </label>
      <Select
        id="recurring-kind"
        value={kind}
        onChange={(e) => setKind(e.target.value)}
      >
        <option value="fixo">Valor fixo</option>
        <option value="varia">Varia todo mês</option>
      </Select>
      {kind === "fixo" && (
        <>
          <label htmlFor="recurring-value" className="font-semibold">
            Valor (R$)
          </label>
          <Input
            id="recurring-value"
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </>
      )}
      <p className="m-0 text-sm text-muted-foreground">
        {income
          ? "O valor dos meses já recebidos não muda."
          : "Aparece como prevista em todos os meses. Quando cair, marque a bolinha."}
      </p>
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" className="flex-1" disabled={saving}>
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
      {income &&
        (asking ? (
          <div
            role="group"
            aria-label="Encerrar renda fixa"
            className="mt-1 flex flex-col gap-2 rounded-xl border border-destructive p-3"
          >
            <p className="m-0 text-sm">
              Encerrar “{income.name}”? Ela deixa de ser prevista. O que já
              entrou não é apagado.
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="destructive"
                className="flex-1 text-background"
                disabled={saving}
                onClick={() => void run(() => closeRecurringIncome(income.id))}
              >
                Sim, encerrar
              </Button>
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                disabled={saving}
                onClick={() => setAsking(false)}
              >
                Não encerrar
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
            Encerrar
          </Button>
        ))}
    </form>
  );
}
