import {
  type Ref,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_INSTALLMENTS } from "@/lib/limits";
import { formatCents } from "@/lib/money";
import { incomeProblem, useIncomeSaver } from "@/lib/useIncomeSaver";
import { Select } from "@/components/ui/select";
import {
  ApiError,
  type Category,
  type DraftSources,
  type GroupDetail,
  type PaymentMethod,
  type Purchase,
  type PurchaseStatus,
} from "../api";
import {
  CategoryPicker,
  categoriesForScope,
  hasCategory,
} from "./CategoryPicker";
import { OngoingFields, validCurrent, type AmountIs } from "./OngoingFields";
import { RepeatMonthly } from "./RepeatMonthly";
import { SavedInvoice, type OpenInvoice } from "./SavedInvoice";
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
  // Compra em andamento: a parcela atual ("" se falta dizer) e o que é o valor.
  current?: string;
  amountIs?: AmountIs;
  kind?: "gasto" | "entrada";
  // Entrada que se repete todo mês, e em que dia (1 a 31).
  repeats?: boolean;
  day?: string;
};

export const STORED_MESSAGE =
  "Guardado no celular. Envio quando a rede voltar.";

// "stored": sem rede, o gasto ficou na fila; senão, a compra como o servidor gravou.
export type SaveResult = "stored" | Purchase | void;

export type SaveInput = {
  description: string;
  totalCents: number;
  methodId: string;
  date: string;
  installments: number;
  firstInstallment?: number;
  amountIs?: AmountIs;
  scope: Scope;
  categoryId?: string | null;
};

// O botão de salvar fica fora do cartão e salva todos de uma vez.
export type DraftHandle = {
  save: (status: PurchaseStatus) => Promise<boolean>;
};

type Props = {
  ref?: Ref<DraftHandle>;
  initial: DraftValues;
  sources?: DraftSources;
  // Campos que o parser não achou (nomes do backend) e quem leu a frase
  // ("rules" ou o nome do provedor de IA).
  missing?: string[];
  looksRecurring?: boolean;
  origin?: string;
  methods: PaymentMethod[];
  personId: string | null;
  groups: GroupDetail[];
  categories?: Category[];
  // Sugestão de categoria do rascunho (histórico ou IA); só vale se couber no escopo do cartão.
  suggestion?: { category_id: string; source: "historico" | "ia" } | null;
  onSave: (input: SaveInput, status: PurchaseStatus) => Promise<SaveResult>;
  onOpenInvoice?: OpenInvoice;
  // A entrada é salva aqui mesmo, sem passar por `onSave`.
  onIncomeSaved?: (status: PurchaseStatus) => void;
  onRemove?: () => void;
};

const HINT = "Assumido pelo app, confira.";
const MISSING_HINT = "Não entendi, preencha.";
const AI_HINT = "Palpite da IA, confira.";
const DOUBT_CLASS = "border-aviso";
const CHIP =
  "inline-flex min-h-8 items-center rounded-full border px-2.5 text-[13px]";
const KIND_NAMES: Record<PaymentMethod["kind"], string> = {
  credito: "crédito",
  debito: "débito",
  pix: "Pix",
  dinheiro: "dinheiro",
};

/** "Azul · crédito"; sem repetir quando o nome já é o tipo ("Pix"). */
function methodLabel(m: PaymentMethod): string {
  const kind = KIND_NAMES[m.kind];
  return m.name.toLowerCase().includes(kind.toLowerCase())
    ? m.name
    : `${m.name} · ${kind}`;
}

/** "●○○ 3× R$ 40,00"; quando não divide certo, o valor é aproximado. */
function installmentLabel(totalCents: number, count: number): string {
  const each = formatCents(Math.floor(totalCents / count));
  const dots = count <= 12 ? `●${"○".repeat(count - 1)} ` : "";
  return `${dots}${count}× ${totalCents % count ? "~" : ""}${each}`;
}

function dayLabel(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const now = new Date();
  const days = Math.round(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(year, month - 1, day).getTime()) /
      86_400_000,
  );
  if (days === 0) return "hoje";
  if (days === 1) return "ontem";
  const short = `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}`;
  return year === now.getFullYear() ? short : `${short}/${year}`;
}

type Field =
  "amount" | "description" | "method" | "date" | "installments" | "current";

// Nomes de campo do backend (regras e IA) para os campos deste cartão.
const MISSING_FIELD: Record<string, Field> = {
  amount: "amount",
  amount_cents: "amount",
  description: "description",
  method_id: "method",
  card_id: "method",
  purchase_date: "date",
  installments: "installments",
  first_installment: "current",
};
const SOURCE_FIELD: Record<Field, string> = {
  amount: "amount_cents",
  description: "description",
  method: "method_id",
  date: "purchase_date",
  installments: "installments",
  current: "first_installment",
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
  ref,
  initial,
  sources,
  missing = [],
  looksRecurring = false,
  origin,
  methods,
  personId,
  groups,
  categories = [],
  suggestion = null,
  onSave,
  onOpenInvoice,
  onIncomeSaved,
  onRemove,
}: Props) {
  const [values, setValues] = useState<DraftValues>(initial);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<PurchaseStatus | null>(null);
  const [stored, setStored] = useState(false);
  const [purchase, setPurchase] = useState<Purchase | null>(null);
  const busy = useRef(false);
  const incomeSaver = useIncomeSaver();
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
  const currentRef = useRef<HTMLInputElement>(null);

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
    current: currentRef,
  };
  const firstMissing = missingFields[0];
  // A frase falou em dividir, e quem escolhe com quem é a pessoa.
  const saidShare = missing.includes("shares");
  // O meio dá para escolher no cartão curto; o resto pede o formulário.
  const [open, setOpen] = useState(
    initial.amount === "" ||
      saidShare ||
      missingFields.some((f) => f !== "method"),
  );
  useEffect(() => {
    if (open && firstMissing) fieldRefs[firstMissing].current?.focus();
    // Só no primeiro render do cartão.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isIncome = values.kind === "entrada";
  const method = methods.find((m) => m.id === values.methodId);
  const isCash = method !== undefined && method.kind !== "credito";
  const isOngoing =
    !isIncome &&
    !isCash &&
    values.current !== undefined &&
    Number(values.installments) >= 2;
  const amountIs = values.amountIs ?? "parcela";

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

  useImperativeHandle(ref, () => ({
    save: async (status) => {
      if (saved) return true;
      if (busy.current) return false;
      busy.current = true;
      try {
        return await save(status);
      } finally {
        busy.current = false;
      }
    },
  }));

  // Erro num campo: abre o formulário para a pessoa ver onde.
  function fail(message: string | null): false {
    setError(message);
    setOpen(true);
    return false;
  }

  async function save(status: PurchaseStatus): Promise<boolean> {
    const totalCents = parseAmountCents(values.amount);
    if (isIncome) {
      const income = {
        description: values.description,
        amountCents: totalCents,
        date: values.date,
        repeats: values.repeats ?? false,
        day: values.day ?? "",
      };
      const problem = incomeProblem(income);
      if (problem?.field === "day") {
        setError(problem.message);
        return false;
      }
      if (problem) return fail(problem.message);
      setError(null);
      setSaving(true);
      try {
        await incomeSaver.save(income, status);
        // A renda fixa já entra como recebida: não fica nada pendente.
        onIncomeSaved?.(values.repeats ? "conferido" : status);
        setSaved(status);
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : "Sem conexão com o servidor. Tente de novo.",
        );
        return false;
      } finally {
        setSaving(false);
      }
      return true;
    }
    const installments = Number(values.installments);
    if (totalCents === null || totalCents <= 0) {
      return fail("Informe um valor maior que zero.");
    }
    if (!values.description.trim()) {
      return fail("Informe a descrição.");
    }
    if (!values.methodId) {
      setError(
        methods.length === 0 ? NO_METHOD_HINT : "Escolha o meio de pagamento.",
      );
      return false;
    }
    if (!Number.isInteger(installments) || installments < 1) {
      return fail("Parcelas deve ser 1 ou mais.");
    }
    if (!isCash && installments > MAX_INSTALLMENTS) {
      return fail(`Parcelas vão de 1 a ${MAX_INSTALLMENTS}.`);
    }
    if (isOngoing && !validCurrent(values.current ?? "", installments)) {
      return fail(`A parcela atual vai de 1 a ${installments}.`);
    }
    if (scope.groupId && scope.shares.length === 0) {
      return fail(null); // O seletor já mostra "Marque quem participa."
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
          ...(isOngoing
            ? { firstInstallment: Number(values.current), amountIs }
            : {}),
          scope,
          categoryId,
        },
        status,
      );
      rememberScope(personId, scope);
      setStored(result === "stored");
      setPurchase(result && result !== "stored" ? result : null);
      setSaved(status);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Sem conexão com o servidor. Tente de novo.",
      );
      return false;
    } finally {
      setSaving(false);
    }
    return true;
  }

  if (saved) {
    return (
      <li className="flex flex-col gap-2 rounded-[18px] border border-border bg-card px-4 py-3.5 text-card-foreground">
        {stored && <p role="status">{STORED_MESSAGE}</p>}
        <p>
          {isIncome && values.repeats
            ? `Renda fixa salva, todo dia ${Number(values.day)}`
            : `${stored ? "Vai" : isIncome ? "Entrada salva" : "Salvo"} como ${saved}`}
          : {values.description} (R${" "}
          <span
            className={`font-display ${isIncome ? "text-entrada" : "text-valor"}`}
          >
            {values.amount}
          </span>
          {isOngoing && amountIs === "parcela" ? " por parcela" : ""})
          {group ? ` em ${group.name}` : ""}
        </p>
        <SavedInvoice purchase={purchase} onOpen={onOpenInvoice} />
      </li>
    );
  }

  const cents = parseAmountCents(values.amount);
  const count = Number(values.installments);
  const guessed = Object.values(sources ?? {}).includes("ia");
  const category = scopeCategories
    .flatMap((c) => [c, ...c.children])
    .find((c) => c.id === categoryId);

  const repeat = isIncome && (
    <RepeatMonthly
      on={values.repeats ?? false}
      day={values.day ?? ""}
      date={values.date}
      doubt={
        missing.includes("recurring_day")
          ? "O dia útil muda a cada mês. Escolha um dia."
          : sources?.recurring_day === "padrao"
            ? "Você não disse o dia, confira."
            : null
      }
      disabled={saving}
      onChange={(repeats, day) => {
        setValues((v) => ({ ...v, repeats, day }));
        setError(null);
      }}
    />
  );

  const recurringNote = !isIncome && looksRecurring && (
    <small className="text-muted-foreground">
      Parece conta fixa. Para repetir todo mês, cadastre em Mais › Contas fixas.
    </small>
  );

  if (!open) {
    return (
      <li
        aria-busy={saving}
        className="flex flex-col gap-2.5 rounded-[18px] border border-border bg-card px-4 py-3.5 text-card-foreground"
      >
        <div className="flex items-baseline justify-between gap-3">
          <span
            className={`min-w-0 text-[17px] break-words ${isIncome ? "text-entrada" : "text-oque"}`}
          >
            {values.description}
          </span>
          <span
            className={`font-display text-2xl whitespace-nowrap tabular-nums ${isIncome ? "text-entrada" : "text-valor"}`}
          >
            {cents === null ? values.amount : formatCents(cents)}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isIncome ? (
            <span className={`${CHIP} border-entrada text-entrada`}>
              Entrada
            </span>
          ) : (
            <select
              ref={methodRef}
              aria-label="Meio de pagamento"
              aria-invalid={!values.methodId || undefined}
              className={`${CHIP} max-w-full cursor-pointer bg-card outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                !values.methodId
                  ? "border-aviso text-aviso"
                  : `border-meio text-meio ${sources?.method_id === "padrao" ? "border-dashed" : ""}`
              }`}
              value={values.methodId}
              onChange={(e) => {
                set("methodId", e.target.value);
                setError(null);
              }}
            >
              <option value="">Pagou com quê?</option>
              {methods.map((m) => (
                <option key={m.id} value={m.id}>
                  {methodLabel(m)}
                </option>
              ))}
            </select>
          )}
          {!isIncome && !isCash && cents !== null && count > 1 && (
            <span className={`${CHIP} border-parcelas text-parcelas`}>
              {!isOngoing
                ? installmentLabel(cents, count)
                : `parcela ${values.current || "?"} de ${count}${amountIs === "parcela" ? `, ${formatCents(cents)} cada` : ""}`}
            </span>
          )}
          {!isIncome && groups.length > 0 && (
            <span className={`${CHIP} border-pessoa-1 text-pessoa-1`}>
              {group ? group.name : "só meu"}
            </span>
          )}
          {category && !isIncome && (
            <span className={`${CHIP} border-border text-muted-foreground`}>
              {category.name}
            </span>
          )}
        </div>
        {!isIncome && values.methodId !== "" && methodHint()}
        {!isIncome && methods.length === 0 && (
          <small className="text-aviso">{NO_METHOD_HINT}</small>
        )}
        {repeat}
        {recurringNote}
        {guessed && <small className="text-aviso">{AI_HINT}</small>}
        {error && (
          <p role="alert" className="m-0 text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="-mt-1 -mr-3 -mb-2 flex items-center">
          <span className="mr-auto text-[13px] text-muted-foreground">
            {dayLabel(values.date)}
          </span>
          <Button
            type="button"
            variant="ghost"
            className="h-11 px-3 font-medium text-muted-foreground"
            aria-label={`Ajustar ${values.description}`}
            disabled={saving}
            onClick={() => setOpen(true)}
          >
            Ajustar
          </Button>
          {onRemove && (
            <Button
              type="button"
              variant="ghost"
              className="h-11 px-3 font-medium text-muted-foreground"
              aria-label={`Tirar ${values.description}`}
              disabled={saving}
              onClick={onRemove}
            >
              Tirar
            </Button>
          )}
        </div>
      </li>
    );
  }

  return (
    <li className="flex flex-col gap-2 rounded-[18px] border border-border bg-card px-4 py-3.5 text-card-foreground">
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
      {repeat}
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
      {isOngoing && (
        <OngoingFields
          min={1}
          count={count}
          current={values.current ?? ""}
          amountIs={amountIs}
          onCurrent={(value) => set("current", value)}
          onAmountIs={(value) => set("amountIs", value)}
          currentRef={currentRef}
          doubt={isMissing("current")}
        />
      )}
      {!isIncome && saidShare && !pickedScope?.groupId && (
        <p className="m-0 text-sm text-aviso">
          {groups.length > 0
            ? "Você falou em dividir: escolha com quem."
            : "Você falou em dividir. Para dividir, crie um grupo em Mais › Grupos."}
        </p>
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
          suggestedHint={
            suggestion?.source === "ia" ? AI_HINT : "Sugerida pelo histórico."
          }
        />
      )}
      {!isIncome &&
        pickedScope === null &&
        groups.length > 0 &&
        hint("person_id")}
      {recurringNote}
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          className="flex-1 rounded-full"
          disabled={saving}
          onClick={() => {
            setError(null);
            setOpen(false);
          }}
        >
          Pronto
        </Button>
        {onRemove && (
          <Button
            type="button"
            variant="ghost"
            className="flex-1 rounded-full"
            disabled={saving}
            onClick={onRemove}
          >
            Tirar
          </Button>
        )}
      </div>
    </li>
  );
}
