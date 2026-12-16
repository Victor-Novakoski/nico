import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_INSTALLMENTS } from "@/lib/limits";
import { Select } from "@/components/ui/select";
import {
  ApiError,
  createIncome,
  type Category,
  type DraftSources,
  type GroupDetail,
  type PaymentMethod,
  type PurchaseStatus,
} from "../api";
import {
  CategoryPicker,
  categoriesForScope,
  hasCategory,
} from "./CategoryPicker";
import {
  ScopePicker,
  readLastScope,
  rememberScope,
  type Scope,
} from "./ScopePicker";

const NO_METHOD_HINT =
  "Nenhum meio cadastrado. Cadastre em Mais › Meios de pagamento.";

export type DraftValues = {
  description: string;
  amount: string; // em reais, como a pessoa digita ("120,50")
  methodId: string;
  date: string; // AAAA-MM-DD
  installments: string;
  kind?: "gasto" | "entrada";
};

export type SaveInput = {
  description: string;
  totalCents: number;
  methodId: string;
  date: string;
  installments: number;
  scope: Scope;
  categoryId?: string | null;
};

type Props = {
  initial: DraftValues;
  sources?: DraftSources;
  methods: PaymentMethod[];
  personId: string | null;
  groups: GroupDetail[];
  categories?: Category[];
  // Sugestão de categoria do rascunho (histórico ou IA); ainda sem origem no backend.
  suggestion?: { category_id: string; source: "historico" | "ia" } | null;
  onSave: (input: SaveInput, status: PurchaseStatus) => Promise<void>;
};

const HINT = "Assumido pelo app, confira.";

export function parseAmountCents(text: string): number | null {
  const raw = text.trim();
  // Sem vírgula, um ponto seguido de 1 ou 2 dígitos no fim é decimal ("12.50",
  // teclado do Android); fora isso, ponto é separador de milhar ("1.234,56").
  const clean =
    !raw.includes(",") && /^\d+\.\d{1,2}$/.test(raw)
      ? raw
      : raw.replace(/\./g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const [reais, cents = ""] = clean.split(".");
  return Number(reais) * 100 + Number(cents.padEnd(2, "0"));
}

export function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

export function DraftCard({
  initial,
  sources,
  methods,
  personId,
  groups,
  categories = [],
  suggestion = null,
  onSave,
}: Props) {
  const [values, setValues] = useState<DraftValues>(initial);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<PurchaseStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Escolha da pessoa; enquanto for null vale o último escopo lembrado.
  const [pickedScope, setPickedScope] = useState<Scope | null>(null);
  const [pickedCategory, setPickedCategory] = useState<
    string | null | undefined
  >(undefined);
  const methodRef = useRef<HTMLSelectElement>(null);

  const isIncome = values.kind === "entrada";
  const method = methods.find((m) => m.id === values.methodId);
  const isCash = method !== undefined && method.kind !== "credito";

  // Lido uma vez por lista de grupos: salvar outro cartão não muda este.
  const lastScope = useMemo(
    () => readLastScope(personId, groups),
    [personId, groups],
  );
  const scope = pickedScope ?? lastScope;
  const group = groups.find((g) => g.id === scope.groupId);

  const scopeCategories = categoriesForScope(categories, scope.groupId);
  const suggestedId =
    suggestion && hasCategory(scopeCategories, suggestion.category_id)
      ? suggestion.category_id
      : null;
  const categoryId =
    pickedCategory === undefined ? suggestedId : pickedCategory;

  function changeScope(next: Scope) {
    setPickedScope(next);
    const nextCategories = categoriesForScope(categories, next.groupId);
    if (categoryId && !hasCategory(nextCategories, categoryId)) {
      setPickedCategory(null);
    }
  }

  function set<K extends keyof DraftValues>(key: K, value: DraftValues[K]) {
    setValues((v) => ({ ...v, [key]: value }));
  }

  function hint(field: string) {
    return sources?.[field] === "padrao" ? (
      <small className="-mt-2 text-aviso">{HINT}</small>
    ) : null;
  }

  // Meio veio do padrão: aviso leve que abre a escolha do meio ao tocar.
  function methodHint() {
    if (sources?.method_id !== "padrao") return null;
    return (
      <button
        type="button"
        className="-mt-2 self-start font-display text-sm italic text-muted-foreground underline-offset-4 hover:underline"
        onClick={openMethod}
      >
        seu principal, você não disse
      </button>
    );
  }

  function openMethod() {
    const select = methodRef.current;
    if (!select) return;
    select.focus();
    try {
      (
        select as HTMLSelectElement & { showPicker?: () => void }
      ).showPicker?.();
    } catch {
      // Navegador sem showPicker ou sem gesto do usuário: o foco já basta.
    }
  }

  async function save(status: PurchaseStatus) {
    const totalCents = parseAmountCents(values.amount);
    if (isIncome) {
      if (totalCents === null || totalCents <= 0) {
        setError("Informe um valor maior que zero.");
        return;
      }
      if (!values.description.trim()) {
        setError("Informe a descrição.");
        return;
      }
      setError(null);
      setSaving(true);
      try {
        await createIncome({
          id: crypto.randomUUID(),
          description: values.description.trim(),
          amount_cents: totalCents,
          received_on: values.date,
          status,
        });
        setSaved(status);
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : "Sem conexão com o servidor. Tente de novo.",
        );
      } finally {
        setSaving(false);
      }
      return;
    }
    const installments = Number(values.installments);
    if (totalCents === null || totalCents <= 0) {
      setError("Informe um valor maior que zero.");
      return;
    }
    if (!values.description.trim()) {
      setError("Informe a descrição.");
      return;
    }
    if (!values.methodId) {
      setError(
        methods.length === 0 ? NO_METHOD_HINT : "Escolha o meio de pagamento.",
      );
      return;
    }
    if (!Number.isInteger(installments) || installments < 1) {
      setError("Parcelas deve ser 1 ou mais.");
      return;
    }
    if (!isCash && installments > MAX_INSTALLMENTS) {
      setError(`Parcelas vão de 1 a ${MAX_INSTALLMENTS}.`);
      return;
    }
    if (scope.groupId && scope.shares.length === 0) {
      setError(null); // O seletor já mostra "Marque quem participa."
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await onSave(
        {
          description: values.description.trim(),
          totalCents,
          methodId: values.methodId,
          date: values.date,
          installments: isCash ? 1 : installments,
          scope,
          categoryId,
        },
        status,
      );
      rememberScope(personId, scope);
      setSaved(status);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Sem conexão com o servidor. Tente de novo.",
      );
    } finally {
      setSaving(false);
    }
  }

  if (saved) {
    return (
      <li className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-card-foreground">
        <p>
          {isIncome ? "Entrada salva" : "Salvo"} como {saved}:{" "}
          {values.description} (R${" "}
          <span
            className={`font-display ${isIncome ? "text-entrada" : "text-valor"}`}
          >
            {values.amount}
          </span>
          ){group ? ` em ${group.name}` : ""}
        </p>
      </li>
    );
  }

  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-card-foreground">
      {isIncome && (
        <p className="m-0 font-display text-sm font-semibold text-entrada">
          Entrada
        </p>
      )}
      <label className="flex flex-col gap-2 font-semibold">
        Valor (R$)
        <Input
          inputMode="decimal"
          className={`font-display ${isIncome ? "text-entrada" : "text-valor"}`}
          value={values.amount}
          onChange={(e) => set("amount", e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-2 font-semibold">
        Descrição
        <Input
          value={values.description}
          onChange={(e) => set("description", e.target.value)}
        />
      </label>
      {!isIncome && (
        <label className="flex flex-col gap-2 font-semibold">
          Meio de pagamento
          <Select
            ref={methodRef}
            value={values.methodId}
            onChange={(e) => set("methodId", e.target.value)}
          >
            <option value="">Escolha…</option>
            {methods.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </Select>
        </label>
      )}
      {!isIncome && methods.length === 0 && (
        <small className="-mt-2 text-aviso">{NO_METHOD_HINT}</small>
      )}
      {!isIncome && methodHint()}
      <label className="flex flex-col gap-2 font-semibold">
        Data
        <Input
          type="date"
          value={values.date}
          onChange={(e) => set("date", e.target.value)}
        />
      </label>
      {!isIncome && hint("purchase_date")}
      {!isIncome && !isCash && (
        <label className="flex flex-col gap-2 font-semibold">
          Parcelas
          <Input
            type="number"
            min={1}
            max={MAX_INSTALLMENTS}
            value={values.installments}
            onChange={(e) => set("installments", e.target.value)}
          />
        </label>
      )}
      {!isIncome && (
        <ScopePicker groups={groups} value={scope} onChange={changeScope} />
      )}
      {!isIncome && (
        <CategoryPicker
          categories={scopeCategories}
          value={categoryId}
          onChange={setPickedCategory}
          suggested={pickedCategory === undefined && suggestedId !== null}
        />
      )}
      {!isIncome &&
        pickedScope === null &&
        groups.length > 0 &&
        hint("person_id")}
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      <Button
        type="button"
        size="lg"
        disabled={saving}
        onClick={() => save("pendente")}
      >
        Salvar como pendente
      </Button>
      <Button
        type="button"
        variant="outline"
        size="lg"
        disabled={saving}
        onClick={() => save("conferido")}
      >
        Conferido
      </Button>
    </li>
  );
}
