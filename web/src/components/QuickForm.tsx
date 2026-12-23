import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  ApiError,
  getSettings,
  type Category,
  type GroupDetail,
  type NewPurchase,
  type PaymentMethod,
  type Purchase,
  type PurchaseStatus,
} from "../api";
import { MAX_INSTALLMENTS } from "../lib/limits";
import { formatCents } from "../lib/money";
import { incomeProblem, useIncomeSaver } from "../lib/useIncomeSaver";
import {
  STORED_MESSAGE,
  parseAmountCents,
  type SaveInput,
  type SaveResult,
} from "./DraftCard";
import {
  CategoryPicker,
  categoriesForScope,
  hasCategory,
} from "./CategoryPicker";
import { RepeatMonthly } from "./RepeatMonthly";
import { SavedInvoice, type OpenInvoice } from "./SavedInvoice";
import {
  PERSONAL,
  ScopePicker,
  equalShares,
  readLastScope,
  rememberScope,
  type Scope,
} from "./ScopePicker";

export type QuickSaveInput = SaveInput & {
  firstInstallment?: number;
  amountIs?: NewPurchase["amount_is"];
};

type AmountIs = NonNullable<NewPurchase["amount_is"]>;

type Props = {
  personId: string | null;
  methods: PaymentMethod[];
  groups: GroupDetail[];
  categories?: Category[];
  // Dentro de uma tela do mês: só gasto, sem moldura nem título próprios.
  embedded?: boolean;
  // Meio e data que já vêm escolhidos; sem eles, o principal e hoje.
  initialMethodId?: string;
  initialDate?: string;
  onClose?: () => void;
  onSave: (
    input: QuickSaveInput,
    status: PurchaseStatus,
  ) => Promise<SaveResult>;
  onOpenInvoice?: OpenInvoice;
  // A entrada é salva aqui mesmo, sem passar por `onSave`.
  onIncomeSaved?: (status: PurchaseStatus) => void;
};

type Remembered = { methodId: string };

function storageKey(personId: string | null): string {
  return `nico:quick-form:${personId ?? "anon"}`;
}

function readRemembered(personId: string | null): Remembered {
  const empty = { methodId: "" };
  try {
    const raw = window.localStorage.getItem(storageKey(personId));
    if (!raw) return empty;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return empty;
    // Um valor antigo pode ter ownerId; é ignorado.
    const { methodId } = data as Record<string, unknown>;
    return { methodId: typeof methodId === "string" ? methodId : "" };
  } catch {
    return empty;
  }
}

function writeRemembered(personId: string | null, value: Remembered) {
  try {
    window.localStorage.setItem(storageKey(personId), JSON.stringify(value));
  } catch {
    // Armazenamento indisponível: só deixa de lembrar.
  }
}

function today(): string {
  const d = new Date();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

export function QuickForm({
  personId,
  methods,
  groups,
  categories = [],
  embedded = false,
  initialMethodId,
  initialDate,
  onClose,
  onSave,
  onOpenInvoice,
  onIncomeSaved,
}: Props) {
  const startDate = () => initialDate ?? today();
  const [kind, setKind] = useState<"gasto" | "entrada">("gasto");
  const isIncome = kind === "entrada";
  const [repeats, setRepeats] = useState(false);
  const [day, setDay] = useState("");
  const incomeSaver = useIncomeSaver();
  const [remembered] = useState(() => readRemembered(personId));
  // undefined = ainda carregando; null = sem principal (ou falhou).
  const [principal, setPrincipal] = useState<string | null | undefined>(
    undefined,
  );
  // Escolha da pessoa; enquanto for null vale o padrão calculado.
  const [pickedMethod, setPickedMethod] = useState<string | null>(
    initialMethodId ?? null,
  );
  const [pickedScope, setPickedScope] = useState<Scope | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [installments, setInstallments] = useState("1");
  const [ongoing, setOngoing] = useState(false);
  const [current, setCurrent] = useState("2");
  const [amountIs, setAmountIs] = useState<AmountIs>("parcela");
  const [date, setDate] = useState(startDate);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // A última compra salva, para dizer em que fatura entrou.
  const [purchase, setPurchase] = useState<Purchase | null>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const busy = useRef(false);

  useEffect(() => {
    amountRef.current?.focus();
  }, []);

  useEffect(() => {
    let active = true;
    getSettings()
      .then((s) => {
        if (active) setPrincipal(s.default_method_id ?? null);
      })
      .catch(() => {
        if (active) setPrincipal(null);
      });
    return () => {
      active = false;
    };
  }, []);

  const exists = (id: string | null | undefined) =>
    !!id && methods.some((m) => m.id === id);

  let defaultMethod = "";
  if (principal !== undefined) {
    if (exists(principal)) defaultMethod = principal as string;
    else if (exists(remembered.methodId)) defaultMethod = remembered.methodId;
  }
  const methodId = pickedMethod ?? defaultMethod;

  // Lido uma vez por lista de grupos: salvar outro cartão não muda este.
  const lastScope = useMemo(
    () => readLastScope(personId, groups),
    [personId, groups],
  );
  const scope = pickedScope ?? lastScope;
  const group = groups.find((g) => g.id === scope.groupId);

  const scopeCategories = categoriesForScope(categories, scope.groupId);

  function changeScope(next: Scope) {
    setPickedScope(next);
    if (
      categoryId &&
      !hasCategory(categoriesForScope(categories, next.groupId), categoryId)
    ) {
      setCategoryId(null);
    }
  }

  const method = methods.find((m) => m.id === methodId);
  const isCredit = method?.kind === "credito";
  const count = Number(installments);
  const canBeOngoing = isCredit && Number.isInteger(count) && count >= 2;
  const isOngoing = canBeOngoing && ongoing;
  const first = Number(current);
  const validFirst = Number.isInteger(first) && first >= 2 && first <= count;

  function resetOngoing() {
    setOngoing(false);
    setCurrent("2");
    setAmountIs("parcela");
  }

  function changeKind(next: typeof kind) {
    setKind(next);
    setError(null);
    setMessage(null);
    setPurchase(null);
  }

  async function saveIncome(status: PurchaseStatus) {
    if (busy.current) return;
    const name = description.trim();
    const amountCents = parseAmountCents(amount);
    const income = { description, amountCents, date, repeats, day };
    const problem = incomeProblem(income);
    setError(problem?.message ?? null);
    setMessage(null);
    if (problem) return;
    busy.current = true;
    setSaving(true);
    try {
      await incomeSaver.save(income, status);
      incomeSaver.reset();
      onIncomeSaved?.(status);
      setMessage(
        `${repeats ? `Renda fixa salva, todo dia ${Number(day)}` : `Entrada salva como ${status}`}: ${name} (${formatCents(amountCents ?? 0)})`,
      );
      setAmount("");
      setDescription("");
      setRepeats(false);
      setDay("");
      setDate(startDate());
      amountRef.current?.focus();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Sem conexão com o servidor. Tente de novo.",
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function save(status: PurchaseStatus) {
    if (isIncome) return saveIncome(status);
    if (busy.current) return;
    const totalCents = parseAmountCents(amount);
    const parcels = Number(installments);
    if (totalCents === null || totalCents <= 0) {
      setError("Informe um valor maior que zero.");
      return;
    }
    if (!description.trim()) {
      setError("Informe a descrição.");
      return;
    }
    if (!methodId) {
      setError("Escolha o meio de pagamento.");
      return;
    }
    if (!Number.isInteger(parcels) || parcels < 1) {
      setError("Parcelas deve ser 1 ou mais.");
      return;
    }
    if (isCredit && parcels > MAX_INSTALLMENTS) {
      setError(`Parcelas vão de 1 a ${MAX_INSTALLMENTS}.`);
      return;
    }
    if (isOngoing && !validFirst) {
      setError(
        count === 2
          ? "A parcela atual deve ser 2."
          : `A parcela atual vai de 2 a ${count}.`,
      );
      return;
    }
    if (scope.groupId && scope.shares.length === 0) {
      setError(null); // O seletor já mostra "Marque quem participa."
      return;
    }
    setError(null);
    setMessage(null);
    setPurchase(null);
    busy.current = true;
    setSaving(true);
    try {
      const desc = description.trim();
      const result = await onSave(
        {
          description: desc,
          totalCents,
          methodId,
          date,
          installments: isCredit ? parcels : 1,
          scope,
          categoryId,
          ...(isOngoing ? { firstInstallment: first, amountIs } : {}),
        },
        status,
      );
      setPurchase(result && result !== "stored" ? result : null);
      writeRemembered(personId, { methodId });
      rememberScope(personId, scope);
      setPickedMethod(methodId);
      // A escolha continua; as partes voltam a iguais.
      setPickedScope(
        group ? { groupId: group.id, shares: equalShares(group) } : PERSONAL,
      );
      setMessage(
        `${result === "stored" ? `${STORED_MESSAGE} Vai` : "Salvo"} como ${status}: ${desc} (${formatCents(totalCents)}${isOngoing && amountIs === "parcela" ? " por parcela" : ""})${group ? ` em ${group.name}` : ""}`,
      );
      setCategoryId(null);
      setAmount("");
      setDescription("");
      setInstallments("1");
      resetOngoing();
      setDate(startDate());
      amountRef.current?.focus();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Sem conexão com o servidor. Tente de novo.",
      );
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return (
    <section
      aria-label="Lançar na mão"
      className={`flex flex-col gap-2 ${embedded ? "" : "rounded-[22px] border border-border bg-card p-4 text-card-foreground"}`}
    >
      {!embedded && (
        <>
          <div className="flex items-center justify-between">
            <h2 className="m-0 font-display text-xl font-medium">
              Lançar na mão
            </h2>
            {onClose && (
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                Fechar
              </Button>
            )}
          </div>
          <div role="group" aria-label="Tipo" className="flex gap-2">
            {(["gasto", "entrada"] as const).map((option) => (
              <Button
                key={option}
                type="button"
                variant={kind === option ? "default" : "outline"}
                aria-pressed={kind === option}
                className="flex-1"
                disabled={saving}
                onClick={() => changeKind(option)}
              >
                {option === "gasto" ? "Gasto" : "Entrada"}
              </Button>
            ))}
          </div>
        </>
      )}
      <label className="flex flex-col gap-2 font-semibold">
        Valor (R$)
        <Input
          ref={amountRef}
          inputMode="decimal"
          className={`font-display ${isIncome ? "text-entrada" : "text-valor"}`}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </label>
      <label className="flex flex-col gap-2 font-semibold">
        Descrição
        <Input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      {!isIncome && (
        <>
          <label className="flex flex-col gap-2 font-semibold">
            Meio de pagamento
            <Select
              value={methodId}
              onChange={(e) => {
                setPickedMethod(e.target.value);
                const next = methods.find((m) => m.id === e.target.value);
                if (next?.kind !== "credito") resetOngoing();
              }}
            >
              <option value="">Escolha…</option>
              {methods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </label>
          {isCredit && (
            <label className="flex flex-col gap-2 font-semibold">
              Parcelas
              <Input
                type="number"
                min={1}
                max={MAX_INSTALLMENTS}
                value={installments}
                onChange={(e) => setInstallments(e.target.value)}
                // Só ao sair do campo: digitar "12" passa por "1".
                onBlur={() => {
                  if (!canBeOngoing) resetOngoing();
                }}
              />
            </label>
          )}
          {canBeOngoing && (
            <label className="flex min-h-11 items-center gap-3 font-semibold">
              <Checkbox
                checked={ongoing}
                onCheckedChange={(v) => setOngoing(v === true)}
              />
              Já está em andamento
            </label>
          )}
          {isOngoing && (
            <>
              <label className="flex flex-col gap-2 font-semibold">
                Parcela atual
                <Input
                  type="number"
                  min={2}
                  max={count}
                  value={current}
                  onChange={(e) => setCurrent(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-2 font-semibold">
                O valor é
                <Select
                  value={amountIs}
                  onChange={(e) => setAmountIs(e.target.value as AmountIs)}
                >
                  <option value="parcela">da parcela</option>
                  <option value="total">total da compra</option>
                </Select>
              </label>
              {validFirst && count <= MAX_INSTALLMENTS && (
                <p className="m-0 text-sm text-muted-foreground">
                  {first === count
                    ? `Lança a parcela ${first}, em 1 fatura.`
                    : `Lança as parcelas ${first} a ${count}, em ${count - first + 1} faturas.`}{" "}
                  A parcela {first} entra na fatura aberta na data.
                </p>
              )}
            </>
          )}
          <ScopePicker groups={groups} value={scope} onChange={changeScope} />
          <CategoryPicker
            categories={scopeCategories}
            value={categoryId}
            onChange={setCategoryId}
          />
        </>
      )}
      <label className="flex flex-col gap-2 font-semibold">
        Data
        <Input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </label>
      {isIncome && (
        <RepeatMonthly
          on={repeats}
          day={day}
          date={date}
          disabled={saving}
          onChange={(on, nextDay) => {
            setRepeats(on);
            setDay(nextDay);
          }}
        />
      )}
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="m-0 text-sm text-aviso">
          {message}
        </p>
      )}
      <SavedInvoice purchase={purchase} onOpen={onOpenInvoice} />
      {isIncome && repeats ? (
        // A renda fixa não fica pendente: é prevista ou já recebida.
        <Button
          type="button"
          size="lg"
          disabled={saving}
          onClick={() => save("conferido")}
        >
          Salvar renda fixa
        </Button>
      ) : (
        <>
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
        </>
      )}
    </section>
  );
}
