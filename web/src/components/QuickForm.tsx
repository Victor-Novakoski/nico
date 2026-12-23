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
  type PurchaseStatus,
} from "../api";
import { MAX_INSTALLMENTS } from "../lib/limits";
import { formatCents } from "../lib/money";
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
  onClose?: () => void;
  onSave: (
    input: QuickSaveInput,
    status: PurchaseStatus,
  ) => Promise<SaveResult>;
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
  onClose,
  onSave,
}: Props) {
  const [remembered] = useState(() => readRemembered(personId));
  // undefined = ainda carregando; null = sem principal (ou falhou).
  const [principal, setPrincipal] = useState<string | null | undefined>(
    undefined,
  );
  // Escolha da pessoa; enquanto for null vale o padrão calculado.
  const [pickedMethod, setPickedMethod] = useState<string | null>(null);
  const [pickedScope, setPickedScope] = useState<Scope | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [installments, setInstallments] = useState("1");
  const [ongoing, setOngoing] = useState(false);
  const [current, setCurrent] = useState("2");
  const [amountIs, setAmountIs] = useState<AmountIs>("parcela");
  const [date, setDate] = useState(today);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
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

  async function save(status: PurchaseStatus) {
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
      setDate(today());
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
      className="flex flex-col gap-2 rounded-[22px] border border-border bg-card p-4 text-card-foreground"
    >
      <div className="flex items-center justify-between">
        <h2 className="m-0 font-display text-xl font-medium">Lançar na mão</h2>
        {onClose && (
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Fechar
          </Button>
        )}
      </div>
      <label className="flex flex-col gap-2 font-semibold">
        Valor (R$)
        <Input
          ref={amountRef}
          inputMode="decimal"
          className="font-display text-valor"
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
      <label className="flex flex-col gap-2 font-semibold">
        Data
        <Input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </label>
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
    </section>
  );
}
