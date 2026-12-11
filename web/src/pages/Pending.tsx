import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { formatCents } from "@/lib/money";
import {
  ApiError,
  listPaymentMethods,
  listPurchases,
  updatePurchase,
  type PaymentMethod,
  type Purchase,
  type PurchasePatch,
} from "../api";

type Props = { onCountChange?: (n: number) => void };

type Draft = {
  description: string;
  value: string;
  date: string;
  methodId: string;
  installments: string;
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

function toDraft(p: Purchase): Draft {
  return {
    description: p.description,
    value: (p.total_cents / 100).toFixed(2).replace(".", ","),
    date: p.purchase_date,
    methodId: p.payment_method_id,
    installments: String(p.installments),
  };
}

/** "12,50" ou "12.50" → centavos inteiros; null se inválido. */
function parseReais(value: string): number | null {
  const text = value.trim();
  const normalized = text.includes(",")
    ? text.replace(/\./g, "").replace(",", ".")
    : text;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return Math.round(Number(normalized) * 100);
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

export function Pending({ onCountChange }: Props) {
  const [items, setItems] = useState<Purchase[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([listPurchases("pendente"), listPaymentMethods()])
      .then(([ps, ms]) => {
        if (!active) return;
        setItems(ps);
        setMethods(ms);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!loading && !error) onCountChange?.(items.length);
  }, [items.length, loading, error, onCountChange]);

  const methodName = (id: string) =>
    methods.find((m) => m.id === id)?.name ?? "—";

  function open(p: Purchase) {
    setEditingId(p.id);
    setDraft(toDraft(p));
    setEditError(null);
  }

  function close() {
    setEditingId(null);
    setDraft(null);
    setEditError(null);
  }

  function buildPatch(p: Purchase, d: Draft): PurchasePatch | string {
    const cents = parseReais(d.value);
    if (cents === null || cents <= 0) return "Informe um valor válido.";
    const installments = Number(d.installments);
    if (!Number.isInteger(installments) || installments < 1)
      return "Informe um número de parcelas válido.";
    if (!d.description.trim()) return "Informe a descrição.";
    if (!d.date) return "Informe a data.";
    const patch: PurchasePatch = {};
    if (d.description.trim() !== p.description)
      patch.description = d.description.trim();
    if (cents !== p.total_cents) patch.total_cents = cents;
    if (d.date !== p.purchase_date) patch.purchase_date = d.date;
    if (d.methodId !== p.payment_method_id)
      patch.payment_method_id = d.methodId;
    if (installments !== p.installments) patch.installments = installments;
    return patch;
  }

  async function submit(p: Purchase, confirm: boolean) {
    if (!draft) return;
    const patch = buildPatch(p, draft);
    if (typeof patch === "string") {
      setEditError(patch);
      return;
    }
    if (confirm) patch.status = "conferido";
    if (Object.keys(patch).length === 0) {
      close();
      return;
    }
    setSaving(true);
    setEditError(null);
    try {
      const updated = await updatePurchase(p.id, patch);
      setItems((list) =>
        confirm
          ? list.filter((i) => i.id !== p.id)
          : list.map((i) => (i.id === p.id ? updated : i)),
      );
      close();
    } catch (err) {
      setEditError(errorMessage(err));
    }
    setSaving(false);
  }

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => (d ? { ...d, [key]: value } : d));
  }

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">Pra conferir</h1>
      {loading ? (
        <p>Carregando…</p>
      ) : error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : items.length === 0 ? (
        <p className="text-muted-foreground">Nada pra conferir.</p>
      ) : (
        <ul className="flex list-none flex-col gap-3 p-0">
          {items.map((p) => (
            <li
              key={p.id}
              className="rounded-xl border border-border bg-card text-card-foreground"
            >
              {editingId === p.id && draft ? (
                <form
                  className="flex flex-col gap-2 p-3"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    submit(p, false);
                  }}
                >
                  <label htmlFor={`desc-${p.id}`} className="font-semibold">
                    Descrição
                  </label>
                  <Input
                    id={`desc-${p.id}`}
                    value={draft.description}
                    onChange={(e) => set("description", e.target.value)}
                  />
                  <label htmlFor={`value-${p.id}`} className="font-semibold">
                    Valor (R$)
                  </label>
                  <Input
                    id={`value-${p.id}`}
                    inputMode="decimal"
                    value={draft.value}
                    onChange={(e) => set("value", e.target.value)}
                  />
                  <label htmlFor={`date-${p.id}`} className="font-semibold">
                    Data
                  </label>
                  <Input
                    id={`date-${p.id}`}
                    type="date"
                    value={draft.date}
                    onChange={(e) => set("date", e.target.value)}
                  />
                  <label htmlFor={`method-${p.id}`} className="font-semibold">
                    Meio de pagamento
                  </label>
                  <Select
                    id={`method-${p.id}`}
                    value={draft.methodId}
                    onChange={(e) => set("methodId", e.target.value)}
                  >
                    {methods.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </Select>
                  <label htmlFor={`inst-${p.id}`} className="font-semibold">
                    Parcelas
                  </label>
                  <Input
                    id={`inst-${p.id}`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    value={draft.installments}
                    onChange={(e) => set("installments", e.target.value)}
                  />
                  {editError && (
                    <p role="alert" className="m-0 text-destructive">
                      {editError}
                    </p>
                  )}
                  <Button
                    type="button"
                    size="lg"
                    disabled={saving}
                    onClick={() => submit(p, true)}
                  >
                    Conferir
                  </Button>
                  <div className="flex gap-2">
                    <Button
                      type="submit"
                      variant="outline"
                      className="flex-1"
                      disabled={saving}
                    >
                      Salvar
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="flex-1"
                      onClick={close}
                    >
                      Cancelar
                    </Button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  className="flex w-full flex-col gap-1 rounded-xl p-3 text-left"
                  onClick={() => open(p)}
                >
                  <span className="flex items-baseline justify-between gap-2">
                    <strong className="font-display text-lg">
                      {p.description}
                    </strong>
                    <span className="font-semibold text-valor">
                      {formatCents(p.total_cents)}
                    </span>
                  </span>
                  <span className="text-muted-foreground">
                    {formatDate(p.purchase_date)} ·{" "}
                    {methodName(p.payment_method_id)}
                    {p.installments > 1 && ` · ${p.installments}x`}
                  </span>
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
