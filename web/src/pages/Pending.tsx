import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { MAX_INSTALLMENTS } from "@/lib/limits";
import { formatCents } from "@/lib/money";
import { MONTHS } from "@/lib/period";
import {
  ApiError,
  getGroup,
  listGroups,
  listPaymentMethods,
  listPurchases,
  updatePurchase,
  type GroupDetail,
  type PaymentMethod,
  type Purchase,
  type PurchaseInstallment,
  type PurchasePatch,
  type PurchaseShare,
} from "../api";
import { parseAmountCents } from "../components/DraftCard";
import { ScopePicker, type Scope } from "../components/ScopePicker";

type Props = { personId?: string | null; onCountChange?: (n: number) => void };

const LEFT_GROUP = "alguém que saiu do grupo";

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
  };
}

// Compra lançada a partir de uma parcela do meio (decisão 016).
function isOngoing(p: Purchase): boolean {
  return (p.first_installment ?? 1) > 1;
}

function remaining(p: Purchase): string {
  const first = p.first_installment!;
  return first === p.installments
    ? `parcela ${first} de ${p.installments}`
    : `parcelas ${first} a ${p.installments}`;
}

function invoicesText(list: PurchaseInstallment[]): string {
  const sorted = [...list].sort((a, b) => a.number - b.number);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const month = ({ invoice }: PurchaseInstallment) =>
    `${MONTHS[invoice.month - 1]} de ${invoice.year}`;
  return first === last
    ? `Parcela ${first.number} na fatura de ${month(first)}.`
    : `Parcela ${first.number} na fatura de ${month(first)}; parcela ${last.number} na de ${month(last)}.`;
}

function Invoices({ purchase }: { purchase: Purchase }) {
  if (!isOngoing(purchase) || purchase.installments_list.length === 0)
    return null;
  return (
    <p className="m-0 text-sm text-muted-foreground">
      {invoicesText(purchase.installments_list)}
    </p>
  );
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/** "hoje", "ontem" ou "dd/mm/aaaa", pela data do aparelho. */
function dayText(iso: string): string {
  const day = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    const month = String(d.getMonth() + 1).padStart(2, "0");
    return `${d.getFullYear()}-${month}-${String(d.getDate()).padStart(2, "0")}`;
  };
  if (iso === day(0)) return "hoje";
  if (iso === day(-1)) return "ontem";
  return formatDate(iso);
}

export function Pending({ personId = null, onCountChange }: Props) {
  const [items, setItems] = useState<Purchase[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // Erro do "Está certo" direto na lista, no cartão em que aconteceu.
  const [rowError, setRowError] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const [groups, setGroups] = useState<GroupDetail[]>([]);
  const [groupsFailed, setGroupsFailed] = useState(false);
  const [groupsTry, setGroupsTry] = useState(0);

  // Os grupos (com membros) carregam à parte: falhar não derruba a lista.
  useEffect(() => {
    let active = true;
    listGroups()
      .then((list) => Promise.all(list.map((g) => getGroup(g.id))))
      .then((details) => {
        if (!active) return;
        setGroups(details);
        setGroupsFailed(false);
      })
      .catch(() => {
        if (!active) return;
        setGroups([]);
        setGroupsFailed(true);
      });
    return () => {
      active = false;
    };
  }, [groupsTry]);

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

  // Meio de outra pessoa não está na lista: não aparece.
  const methodName = (id: string) => methods.find((m) => m.id === id)?.name;

  const groupOf = (p: Purchase) =>
    p.group_id ? groups.find((g) => g.id === p.group_id) : undefined;

  const isMine = (p: Purchase) =>
    personId === null || p.created_by_person_id === personId;

  // Quem lançou ou o dono do meio edita; os outros membros só conferem.
  const canEdit = (p: Purchase) =>
    isMine(p) || methodName(p.payment_method_id) !== undefined;

  const personName = (group: GroupDetail, id: string) =>
    group.members.find((m) => m.id === id)?.name ?? LEFT_GROUP;

  // Sem o grupo do gasto na lista, o seletor some e o escopo não é enviado.
  const canEditScope = (p: Purchase) =>
    isMine(p) && groups.length > 0 && (!p.group_id || groupOf(p) !== undefined);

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
    if (d.methodId !== p.payment_method_id)
      patch.payment_method_id = d.methodId;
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
      } else if (
        scope.groupId !== null &&
        !sameShares(scope.shares, p.shares)
      ) {
        patch.shares = scope.shares;
      }
    }
    return patch;
  }

  async function submit(p: Purchase, confirm: boolean) {
    if (!draft) return;
    // Quem só confere manda só o status, nada do que está na tela.
    const patch = canEdit(p) ? buildPatch(p, draft) : {};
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

  /** "Está certo" sem abrir: só muda o status. */
  async function confirmAsIs(p: Purchase) {
    setSaving(true);
    setRowError(null);
    try {
      await updatePurchase(p.id, { status: "conferido" });
      setItems((list) => list.filter((i) => i.id !== p.id));
    } catch (err) {
      setRowError({ id: p.id, message: errorMessage(err) });
    }
    setSaving(false);
  }

  function set<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => (d ? { ...d, [key]: value } : d));
  }

  return (
    <main className="mx-auto max-w-[480px] px-6 pt-7 pb-24 tabular-nums">
      <h1 className="m-0 font-display text-[32px] leading-tight font-medium tracking-[-0.01em]">
        Pra conferir
        {items.length > 0 && (
          <span aria-hidden="true" className="text-valor">
            {" "}
            {items.length}
          </span>
        )}
      </h1>
      <p className="mt-1.5 mb-5 text-[15px] text-muted-foreground">
        O que você lançou na correria. Veja se o valor e o cartão estão certos.
      </p>
      {loading ? (
        <p>Carregando…</p>
      ) : error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {!loading && !error && groupsFailed && (
        <p
          role="status"
          className="mb-3 flex flex-wrap items-center gap-2 text-sm text-aviso"
        >
          Não deu para carregar seus grupos. Dá para conferir, mas não para
          mudar o grupo ou a divisão.
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setGroupsTry((n) => n + 1)}
          >
            Tentar de novo
          </Button>
        </p>
      )}
      {loading || error ? null : items.length === 0 ? (
        <p className="text-muted-foreground">Nada pra conferir.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3.5 p-0">
          {items.map((p) => (
            <li
              key={p.id}
              className="rounded-[22px] border border-border bg-card p-[18px] text-card-foreground"
            >
              {editingId === p.id && draft && !canEdit(p) ? (
                <div className="flex flex-col gap-2">
                  <h2 className="m-0 font-display text-lg">{p.description}</h2>
                  <dl className="m-0 flex flex-col gap-1">
                    <ReadRow
                      label={isOngoing(p) ? "Valor que falta" : "Valor"}
                      value={formatCents(p.total_cents)}
                    />
                    <ReadRow label="Data" value={formatDate(p.purchase_date)} />
                    <ReadRow
                      label="Parcelas"
                      value={
                        isOngoing(p) ? remaining(p) : String(p.installments)
                      }
                    />
                    {groupOf(p) && (
                      <>
                        <ReadRow label="Grupo" value={groupOf(p)!.name} />
                        <ReadRow
                          label="Lançado por"
                          value={personName(
                            groupOf(p)!,
                            p.created_by_person_id,
                          )}
                        />
                        <ReadRow
                          label="Quem divide"
                          value={p.shares
                            .map(
                              (s) =>
                                `${personName(groupOf(p)!, s.person_id)} (${s.weight} ${s.weight === 1 ? "parte" : "partes"})`,
                            )
                            .join(", ")}
                        />
                      </>
                    )}
                  </dl>
                  <Invoices purchase={p} />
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
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={close}
                  >
                    Cancelar
                  </Button>
                </div>
              ) : editingId === p.id && draft ? (
                <form
                  className="flex flex-col gap-2"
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
                    max={MAX_INSTALLMENTS}
                    value={draft.installments}
                    onChange={(e) => set("installments", e.target.value)}
                  />
                  {isOngoing(p) && (
                    <>
                      <label
                        htmlFor={`first-${p.id}`}
                        className="font-semibold"
                      >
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
                      <Invoices purchase={p} />
                    </>
                  )}
                  {canEditScope(p) && (
                    <ScopePicker
                      groups={groups}
                      value={
                        draft.scope ?? { groupId: p.group_id, shares: p.shares }
                      }
                      onChange={(scope) => set("scope", scope)}
                    />
                  )}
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
                <div className="flex flex-col gap-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2
                        id={`title-${p.id}`}
                        className="m-0 font-display text-xl leading-snug font-normal break-words italic"
                      >
                        {p.description}
                      </h2>
                      <p className="m-0 mt-1 text-[13px] text-muted-foreground">
                        {methodName(p.payment_method_id) &&
                          `${methodName(p.payment_method_id)} · `}
                        {dayText(p.purchase_date)}
                        {isOngoing(p)
                          ? ` · ${remaining(p)}`
                          : p.installments > 1 && ` · ${p.installments}x`}
                        {groupOf(p) && ` · ${groupOf(p)!.name}`}
                      </p>
                    </div>
                    <span className="font-display text-[22px] whitespace-nowrap text-valor">
                      {formatCents(p.total_cents)}
                    </span>
                  </div>
                  {rowError?.id === p.id && (
                    <p role="alert" className="m-0 text-sm text-destructive">
                      {rowError.message}
                    </p>
                  )}
                  <div className="flex gap-2.5">
                    <Button
                      type="button"
                      variant="outline"
                      className="h-12 flex-1 rounded-full text-[15px]"
                      aria-label={`${canEdit(p) ? "Ajustar" : "Ver"} ${p.description}`}
                      disabled={saving}
                      onClick={() => open(p)}
                    >
                      {canEdit(p) ? "Ajustar" : "Ver"}
                    </Button>
                    <Button
                      type="button"
                      className="h-12 flex-1 rounded-full text-[15px]"
                      // O nome fica igual ao que se lê; a descrição diz de qual gasto é.
                      aria-describedby={`title-${p.id}`}
                      disabled={saving}
                      onClick={() => void confirmAsIs(p)}
                    >
                      Está certo
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {!loading && !error && items.length > 0 && (
        <p className="m-0 mt-6 text-center font-display text-[15px] text-muted-foreground italic">
          quando a lista zerar, as contas do mês batem
        </p>
      )}
    </main>
  );
}

function ReadRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-2">
      <dt className="font-semibold">{label}</dt>
      <dd className="m-0">{value}</dd>
    </div>
  );
}
