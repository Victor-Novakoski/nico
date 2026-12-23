import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  ApiError,
  getSettings,
  type Category,
  type GroupDetail,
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

type Props = {
  personId: string | null;
  methods: PaymentMethod[];
  groups: GroupDetail[];
  categories?: Category[];
  onSave: (input: SaveInput, status: PurchaseStatus) => Promise<SaveResult>;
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
        `${result === "stored" ? `${STORED_MESSAGE} Vai` : "Salvo"} como ${status}: ${desc} (${formatCents(totalCents)})${group ? ` em ${group.name}` : ""}`,
      );
      setCategoryId(null);
      setAmount("");
      setDescription("");
      setInstallments("1");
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
      className="mt-3 flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-card-foreground"
    >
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
          onChange={(e) => setPickedMethod(e.target.value)}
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
          />
        </label>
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
