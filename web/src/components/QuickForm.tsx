import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  ApiError,
  getSettings,
  type PaymentMethod,
  type Person,
  type PurchaseStatus,
} from "../api";
import { formatCents } from "../lib/money";
import { parseAmountCents, type SaveInput } from "./DraftCard";

type Props = {
  personId: string | null;
  methods: PaymentMethod[];
  people: Person[];
  onSave: (input: SaveInput, status: PurchaseStatus) => Promise<void>;
};

type Remembered = { methodId: string; ownerId: string };

function storageKey(personId: string | null): string {
  return `nico:quick-form:${personId ?? "anon"}`;
}

function readRemembered(personId: string | null): Remembered {
  const empty = { methodId: "", ownerId: "" };
  try {
    const raw = window.localStorage.getItem(storageKey(personId));
    if (!raw) return empty;
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return empty;
    const { methodId, ownerId } = data as Record<string, unknown>;
    return {
      methodId: typeof methodId === "string" ? methodId : "",
      ownerId: typeof ownerId === "string" ? ownerId : "",
    };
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

export function QuickForm({ personId, methods, people, onSave }: Props) {
  const [remembered] = useState(() => readRemembered(personId));
  // undefined = ainda carregando; null = sem principal (ou falhou).
  const [principal, setPrincipal] = useState<string | null | undefined>(
    undefined,
  );
  // Escolha da pessoa; enquanto for null vale o padrão calculado.
  const [pickedMethod, setPickedMethod] = useState<string | null>(null);
  const [pickedOwner, setPickedOwner] = useState<string | null>(null);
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

  const ownerId =
    pickedOwner ??
    (people.some((p) => p.id === remembered.ownerId)
      ? remembered.ownerId
      : (personId ?? ""));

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
    setError(null);
    setMessage(null);
    busy.current = true;
    setSaving(true);
    try {
      const desc = description.trim();
      await onSave(
        {
          description: desc,
          totalCents,
          methodId,
          date,
          installments: isCredit ? parcels : 1,
          ownerId,
        },
        status,
      );
      writeRemembered(personId, { methodId, ownerId });
      setPickedMethod(methodId);
      setPickedOwner(ownerId);
      setMessage(`Salvo como ${status}: ${desc} (${formatCents(totalCents)})`);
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
            value={installments}
            onChange={(e) => setInstallments(e.target.value)}
          />
        </label>
      )}
      <label className="flex flex-col gap-2 font-semibold">
        De quem é
        <Select
          value={ownerId}
          onChange={(e) => setPickedOwner(e.target.value)}
        >
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </label>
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
