import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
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

export const STORED_MESSAGE =
  "Guardado no celular. Envio quando a rede voltar.";

// "stored": sem rede, o gasto ficou na fila; nada: foi salvo no servidor.
export type SaveResult = "stored" | void;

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
  // Campos que o parser não achou (nomes do backend) e quem leu a frase
  // ("rules" ou o nome do provedor de IA).
  missing?: string[];
  origin?: string;
  methods: PaymentMethod[];
  personId: string | null;
  groups: GroupDetail[];
  categories?: Category[];
  // Sugestão de categoria do rascunho (histórico ou IA); só vale se couber no escopo do cartão.
  suggestion?: { category_id: string; source: "historico" | "ia" } | null;
  onSave: (input: SaveInput, status: PurchaseStatus) => Promise<SaveResult>;
};

const HINT = "Assumido pelo app, confira.";
const MISSING_HINT = "Não entendi, preencha.";
const AI_HINT = "Palpite da IA, confira.";
const DOUBT_CLASS = "border-aviso";

type Field = "amount" | "description" | "method" | "date" | "installments";

// Nomes de campo do backend (regras e IA) para os campos deste cartão.
const MISSING_FIELD: Record<string, Field> = {
  amount: "amount",
  amount_cents: "amount",
  description: "description",
  method_id: "method",
  card_id: "method",
  purchase_date: "date",
  installments: "installments",
};
const SOURCE_FIELD: Record<Field, string> = {
  amount: "amount_cents",
  description: "description",
  method: "method_id",
  date: "purchase_date",
  installments: "installments",
};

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
  missing = [],
  origin,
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
  const [stored, setStored] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Escolha da pessoa; enquanto for null vale o último escopo lembrado.
  const [pickedScope, setPickedScope] = useState<Scope | null>(null);
  const [pickedCategory, setPickedCategory] = useState<
    string | null | undefined
  >(undefined);
  const methodRef = useRef<HTMLSelectElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLInputElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const installmentsRef = useRef<HTMLInputElement>(null);

  const missingFields = missing
    .map((m) => MISSING_FIELD[m])
    .filter((f): f is Field => f !== undefined);
  const isMissing = (f: Field) => missingFields.includes(f);
  // Duvidoso: faltou ou a IA chutou. "padrao" já tem o aviso próprio abaixo.
  const isDoubtful = (f: Field) =>
    isMissing(f) || ["ia", "padrao"].includes(sources?.[SOURCE_FIELD[f]] ?? "");
  const doubtProps = (f: Field) => ({
    "aria-invalid": isMissing(f) || undefined,
    className: isDoubtful(f) ? DOUBT_CLASS : undefined,
  });
  const fieldRefs: Record<Field, RefObject<HTMLElement | null>> = {
    amount: amountRef,
    description: descriptionRef,
    method: methodRef,
    date: dateRef,
    installments: installmentsRef,
  };
  const firstMissing = missingFields[0];
  useEffect(() => {
    if (firstMissing) fieldRefs[firstMissing].current?.focus();
    // Só no primeiro render do cartão.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  // Aviso curto do campo: faltou ou foi palpite da IA.
  function doubtHint(f: Field) {
    if (isMissing(f)) {
      return <small className="-mt-2 text-aviso">{MISSING_HINT}</small>;
    }
    if (sources?.[SOURCE_FIELD[f]] === "ia") {
      return <small className="-mt-2 text-aviso">{AI_HINT}</small>;
    }
    return null;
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
      const result = await onSave(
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
      setStored(result === "stored");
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
        {stored && <p role="status">{STORED_MESSAGE}</p>}
        <p>
          {stored ? "Vai" : isIncome ? "Entrada salva" : "Salvo"} como {saved}:{" "}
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
      {origin && (
        <p className="m-0 text-xs text-muted-foreground">
          {origin === "rules" ? "Lido pelas regras" : "Lido pela IA"}
        </p>
      )}
      {isIncome && (
        <p className="m-0 font-display text-sm font-semibold text-entrada">
          Entrada
        </p>
      )}
      <label className="flex flex-col gap-2 font-semibold">
        Valor (R$)
        <Input
          ref={amountRef}
          inputMode="decimal"
          {...doubtProps("amount")}
          className={`font-display ${isIncome ? "text-entrada" : "text-valor"} ${isDoubtful("amount") ? DOUBT_CLASS : ""}`}
          value={values.amount}
          onChange={(e) => set("amount", e.target.value)}
        />
      </label>
      {doubtHint("amount")}
      <label className="flex flex-col gap-2 font-semibold">
        Descrição
        <Input
          ref={descriptionRef}
          {...doubtProps("description")}
          value={values.description}
          onChange={(e) => set("description", e.target.value)}
        />
      </label>
      {doubtHint("description")}
      {!isIncome && (
        <label className="flex flex-col gap-2 font-semibold">
          Meio de pagamento
          <Select
            ref={methodRef}
            {...doubtProps("method")}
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
      {!isIncome && isMissing("method") && doubtHint("method")}
      {!isIncome && methodHint()}
      <label className="flex flex-col gap-2 font-semibold">
        Data
        <Input
          ref={dateRef}
          type="date"
          {...doubtProps("date")}
          value={values.date}
          onChange={(e) => set("date", e.target.value)}
        />
      </label>
      {!isIncome && isMissing("date") && doubtHint("date")}
      {!isIncome && hint("purchase_date")}
      {!isIncome && !isCash && (
        <label className="flex flex-col gap-2 font-semibold">
          Parcelas
          <Input
            ref={installmentsRef}
            type="number"
            {...doubtProps("installments")}
            min={1}
            max={MAX_INSTALLMENTS}
            value={values.installments}
            onChange={(e) => set("installments", e.target.value)}
          />
        </label>
      )}
      {!isIncome && !isCash && doubtHint("installments")}
      {!isIncome && (
        <ScopePicker groups={groups} value={scope} onChange={changeScope} />
      )}
      {!isIncome && (
        <CategoryPicker
          categories={scopeCategories}
          value={categoryId}
          onChange={setPickedCategory}
          suggested={pickedCategory === undefined && suggestedId !== null}
          suggestedHint={
            suggestion?.source === "ia" ? AI_HINT : "Sugerida pelo histórico."
          }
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
