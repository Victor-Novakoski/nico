import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  ApiError,
  updateGroupPrivacy,
  type GroupDetail,
  type PrivacyChange,
} from "../api";

type Privacy = GroupDetail["my_privacy"];

type Props = {
  groupId: string;
  groupName: string;
  privacy: Privacy;
  onChange: (privacy: Privacy) => void;
  onBack: () => void;
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

export function GroupPrivacy({
  groupId,
  groupName,
  privacy,
  onChange,
  onBack,
}: Props) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const showsAllExpenses = privacy.show_expenses === "todos";
  const showsIncome = privacy.show_income;

  async function save(change: PrivacyChange) {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await updateGroupPrivacy(groupId, change);
      onChange(saved);
      setNotice("Salvo.");
    } catch (err) {
      setError(errorMessage(err));
    }
    setSaving(false);
  }

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <Button
        type="button"
        variant="ghost"
        className="mb-2 -ml-3"
        onClick={onBack}
      >
        ← Voltar
      </Button>
      <h1 className="mb-2 font-display text-3xl font-semibold">
        Privacidade em {groupName}
      </h1>
      <p className="mb-6 text-muted-foreground">
        Esta escolha vale só para este grupo.
      </p>

      <div className="mb-6 flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="show-all-expenses" className="font-semibold">
              Mostrar todos os meus gastos
            </label>
            <p
              id="show-all-expenses-help"
              className="m-0 text-sm text-muted-foreground"
            >
              {showsAllExpenses
                ? "O grupo também vê seus gastos pessoais, sem poder mudar nada."
                : "O grupo vê só os gastos lançados nele."}
            </p>
          </div>
          <Switch
            id="show-all-expenses"
            aria-describedby="show-all-expenses-help"
            className="relative after:absolute after:-inset-2 after:content-['']"
            checked={showsAllExpenses}
            disabled={saving}
            onCheckedChange={(on) =>
              save({ show_expenses: on ? "todos" : "grupo" })
            }
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <label htmlFor="show-income" className="font-semibold">
              Mostrar minha renda
            </label>
            <p
              id="show-income-help"
              className="m-0 text-sm text-muted-foreground"
            >
              {showsIncome
                ? "O grupo vê o total que entra para você no mês, sem a lista."
                : "O grupo não vê quanto você recebe."}
            </p>
          </div>
          <Switch
            id="show-income"
            aria-describedby="show-income-help"
            className="relative after:absolute after:-inset-2 after:content-['']"
            checked={showsIncome}
            disabled={saving}
            onCheckedChange={(on) => save({ show_income: on })}
          />
        </div>
      </div>

      {error && (
        <p role="alert" className="mb-4 text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-4 text-muted-foreground">
          {notice}
        </p>
      )}

      <section className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-card-foreground">
        <h2 className="font-display text-xl font-semibold">
          O que o grupo {groupName} vê
        </h2>
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          <li>Gastos do grupo: sempre</li>
          <li>Seus gastos pessoais: {showsAllExpenses ? "sim" : "não"}</li>
          <li>Sua renda: {showsIncome ? "o total do mês" : "não"}</li>
        </ul>
      </section>
    </main>
  );
}
