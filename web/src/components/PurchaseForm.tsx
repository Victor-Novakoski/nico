import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { MAX_INSTALLMENTS } from "@/lib/limits";
import { isOngoing } from "@/lib/purchase";
import {
  ApiError,
  deletePurchase,
  updatePurchase,
  type Category,
  type GroupDetail,
  type PaymentMethod,
  type Purchase,
  type PurchasePatch,
  type PurchaseShare,
} from "../api";
import {
  CategoryPicker,
  categoriesForScope,
  hasCategory,
} from "./CategoryPicker";
import { parseAmountCents } from "./DraftCard";
import { PurchaseInvoices } from "./PurchaseInvoices";
import { ScopePicker, type Scope } from "./ScopePicker";

type Props = {
  purchase: Purchase;
  methods: PaymentMethod[];
  // Vazio: o seletor de grupo some e o escopo não é enviado.
  groups: GroupDetail[];
  categories?: Category[];
  onSaved: (updated: Purchase, confirmed: boolean) => void;
  onDeleted: () => void;
  onCancel: () => void;
};

type Draft = {
  description: string;
  value: string;
  date: string;
  methodId: string;
  installments: string;
  // Só usado em compra que já estava em andamento.
  first: string;
  // Null: a pessoa não mexeu no escopo, e ele não vai no PATCH.
  scope: Scope | null;
  // Undefined: a pessoa não mexeu na categoria.
  categoryId: string | null | undefined;
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

function sameShares(a: PurchaseShare[], b: PurchaseShare[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((x) =>
    b.some((y) => y.person_id === x.person_id && y.weight === x.weight),
  );
}

function toDraft(p: Purchase): Draft {
  return {
    description: p.description,
    value: (p.total_cents / 100).toFixed(2).replace(".", ","),
    date: p.purchase_date,
    methodId: p.payment_method_id,
    installments: String(p.installments),
    first: String(p.first_installment ?? 1),
    scope: null,
    categoryId: undefined,
  };
}

function buildPatch(p: Purchase, d: Draft): PurchasePatch | string {
  const cents = parseAmountCents(d.value);
  if (cents === null || cents <= 0) return "Informe um valor válido.";
  const installments = Number(d.installments);
  if (!Number.isInteger(installments) || installments < 1)
    return "Informe um número de parcelas válido.";
  if (installments > MAX_INSTALLMENTS)
    return `Parcelas vão de 1 a ${MAX_INSTALLMENTS}.`;
  const first = Number(d.first);
  if (
    isOngoing(p) &&
    (!Number.isInteger(first) || first < 1 || first > installments)
  )
    return `A parcela atual vai de 1 a ${installments}.`;
  if (!d.description.trim()) return "Informe a descrição.";
  if (!d.date) return "Informe a data.";
  const patch: PurchasePatch = {};
  if (d.description.trim() !== p.description)
    patch.description = d.description.trim();
  if (cents !== p.total_cents) patch.total_cents = cents;
  if (d.date !== p.purchase_date) patch.purchase_date = d.date;
  if (d.methodId !== p.payment_method_id) patch.payment_method_id = d.methodId;
  if (installments !== p.installments) patch.installments = installments;
  if (isOngoing(p) && first !== p.first_installment)
    patch.first_installment = first;
  const scope = d.scope;
  if (scope) {
    if (scope.groupId !== null && scope.shares.length === 0)
      return "Marque quem participa.";
    if (scope.groupId !== (p.group_id ?? null)) {
      patch.group_id = scope.groupId;
      if (scope.groupId !== null) patch.shares = scope.shares;
    } else if (scope.groupId !== null && !sameShares(scope.shares, p.shares)) {
      patch.shares = scope.shares;
    }
  }
  const saved = p.category_id ?? null;
  // A categoria antiga não vale no outro grupo: o servidor recusa se ficar.
  if (patch.group_id !== undefined && saved !== null)
    patch.category_id = d.categoryId ?? null;
  else if (d.categoryId !== undefined && d.categoryId !== saved)
    patch.category_id = d.categoryId;
  return patch;
}

/** Edita ou apaga um gasto já salvo. */
export function PurchaseForm({
  purchase: p,
  methods,
  groups,
  categories = [],
  onSaved,
  onDeleted,
  onCancel,
}: Props) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(p));
  const [saving, setSaving] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = p.status === "pendente";
  const savedGroupId = p.group_id ?? null;
  const groupId = draft.scope ? draft.scope.groupId : savedGroupId;
  // Em outro grupo, a categoria salva não aparece.
  const categoryId =
    draft.categoryId !== undefined
      ? draft.categoryId
      : groupId === savedGroupId
        ? (p.category_id ?? null)
        : null;

  async function submit(confirm: boolean) {
    const patch = buildPatch(p, draft);
    if (typeof patch === "string") {
      setError(patch);
      return;
    }
    if (confirm) patch.status = "conferido";
    if (Object.keys(patch).length === 0) {
      onCancel();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      onSaved(await updatePurchase(p.id, patch), confirm);
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  async function remove() {
    setSaving(true);
    setError(null);
    try {
      await deletePurchase(p.id);
      onDeleted();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function changeScope(scope: Scope) {
    const fits = categoriesForScope(categories, scope.groupId);
    setDraft((d) => ({
      ...d,
      scope,
      categoryId:
        d.categoryId && !hasCategory(fits, d.categoryId)
          ? undefined
          : d.categoryId,
    }));
  }

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void submit(false);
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
        {isOngoing(p) ? "Valor que falta (R$)" : "Valor (R$)"}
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
        {methods
          // Arquivado não recebe gasto; o que já está nele continua.
          .filter((m) => !m.archived || m.id === p.payment_method_id)
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.archived && " (arquivado)"}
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
        max={MAX_INSTALLMENTS}
        value={draft.installments}
        onChange={(e) => set("installments", e.target.value)}
      />
      {isOngoing(p) && (
        <>
          <label htmlFor={`first-${p.id}`} className="font-semibold">
            Parcela atual
          </label>
          <Input
            id={`first-${p.id}`}
            type="number"
            inputMode="numeric"
            min={1}
            max={draft.installments}
            value={draft.first}
            onChange={(e) => set("first", e.target.value)}
          />
          <PurchaseInvoices purchase={p} />
        </>
      )}
      {groups.length > 0 && (
        <ScopePicker
          groups={groups}
          value={draft.scope ?? { groupId: p.group_id, shares: p.shares }}
          onChange={changeScope}
        />
      )}
      <CategoryPicker
        categories={categoriesForScope(categories, groupId)}
        value={categoryId}
        onChange={(id) => set("categoryId", id)}
      />
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      {pending && (
        <Button
          type="button"
          size="lg"
          disabled={saving}
          onClick={() => void submit(true)}
        >
          Conferir
        </Button>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant={pending ? "outline" : "default"}
          className="flex-1"
          disabled={saving}
        >
          Salvar
        </Button>
        <Button
          type="button"
          variant="outline"
          className="flex-1"
          onClick={onCancel}
        >
          Cancelar
        </Button>
      </div>
      {asking ? (
        <div
          role="group"
          aria-label="Apagar gasto"
          className="mt-1 flex flex-col gap-2 rounded-xl border border-destructive p-3"
        >
          <p className="m-0 text-sm">
            Apagar “{p.description}”
            {p.installments_list.length > 1 &&
              `, com as ${p.installments_list.length} parcelas`}
            ? Não dá para desfazer.
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="destructive"
              className="flex-1 text-background"
              disabled={saving}
              onClick={() => void remove()}
            >
              Sim, apagar
            </Button>
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              disabled={saving}
              onClick={() => setAsking(false)}
            >
              Não apagar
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
          Apagar gasto
        </Button>
      )}
    </form>
  );
}
