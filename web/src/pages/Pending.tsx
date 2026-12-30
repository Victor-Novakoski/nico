import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatCents } from "@/lib/money";
import { isOngoing, remaining } from "@/lib/purchase";
import {
  ApiError,
  getGroup,
  listCategories,
  listGroups,
  listPaymentMethods,
  listPendingIncomes,
  listPurchases,
  updateIncome,
  updatePurchase,
  type Category,
  type GroupDetail,
  type Income,
  type PaymentMethod,
  type Purchase,
} from "../api";
import { IncomeSheet } from "../components/IncomeSheet";
import { PurchaseForm } from "../components/PurchaseForm";
import { PurchaseInvoices } from "../components/PurchaseInvoices";

type Props = { personId?: string | null; onCountChange?: (n: number) => void };

const LEFT_GROUP = "alguém que saiu do grupo";

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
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
  const [incomes, setIncomes] = useState<Income[]>([]);
  const [editingIncome, setEditingIncome] = useState<Income | null>(null);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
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
  const [categories, setCategories] = useState<Category[]>([]);

  // À parte: sem as categorias ainda dá para conferir e editar.
  useEffect(() => {
    let active = true;
    listCategories()
      .then((list) => {
        if (active) setCategories(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (active) setCategories([]);
      });
    return () => {
      active = false;
    };
  }, []);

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
    Promise.all([
      listPurchases("pendente"),
      // Com os arquivados: gasto antigo mostra o nome e continua editável.
      listPaymentMethods(true),
      listPendingIncomes(),
    ])
      .then(([ps, ms, received]) => {
        if (!active) return;
        setItems(ps);
        setIncomes(received);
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

  const count = items.length + incomes.length;
  useEffect(() => {
    if (!loading && !error) onCountChange?.(count);
  }, [count, loading, error, onCountChange]);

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
    setEditError(null);
  }

  function close() {
    setEditingId(null);
    setEditError(null);
  }

  /** Quem só confere manda só o status. */
  async function confirmOnly(p: Purchase) {
    setSaving(true);
    setEditError(null);
    try {
      await updatePurchase(p.id, { status: "conferido" });
      setItems((list) => list.filter((i) => i.id !== p.id));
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

  async function confirmIncome(income: Income) {
    setSaving(true);
    setRowError(null);
    try {
      await updateIncome(income.id, { status: "conferido" });
      setIncomes((list) => list.filter((i) => i.id !== income.id));
    } catch (err) {
      setRowError({ id: income.id, message: errorMessage(err) });
    }
    setSaving(false);
  }

  /** A folha editou, confirmou ou apagou: o servidor diz o que ainda falta. */
  async function reloadIncomes() {
    try {
      setIncomes(await listPendingIncomes());
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <main className="mx-auto max-w-[480px] px-6 pt-7 pb-24 tabular-nums">
      <h1 className="m-0 font-display text-[32px] leading-tight font-medium tracking-[-0.01em]">
        Pra conferir
        {count > 0 && (
          <span aria-hidden="true" className="text-valor">
            {" "}
            {count}
          </span>
        )}
      </h1>
      <p className="mt-1.5 mb-5 text-[15px] text-muted-foreground">
        O que você lançou na correria. Veja se está tudo certo.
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
      {loading || error ? null : count === 0 ? (
        <p className="text-muted-foreground">Nada pra conferir.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3.5 p-0">
          {items.map((p) => (
            <li
              key={p.id}
              className="rounded-[22px] border border-border bg-card p-[18px] text-card-foreground"
            >
              {editingId === p.id && !canEdit(p) ? (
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
                  <PurchaseInvoices purchase={p} />
                  {editError && (
                    <p role="alert" className="m-0 text-destructive">
                      {editError}
                    </p>
                  )}
                  <Button
                    type="button"
                    size="lg"
                    disabled={saving}
                    onClick={() => void confirmOnly(p)}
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
              ) : editingId === p.id ? (
                <PurchaseForm
                  purchase={p}
                  methods={methods}
                  groups={canEditScope(p) ? groups : []}
                  categories={categories}
                  onSaved={(updated, confirmed) => {
                    setItems((list) =>
                      confirmed
                        ? list.filter((i) => i.id !== p.id)
                        : list.map((i) => (i.id === p.id ? updated : i)),
                    );
                    close();
                  }}
                  onDeleted={() => {
                    setItems((list) => list.filter((i) => i.id !== p.id));
                    close();
                  }}
                  onCancel={close}
                />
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
          {incomes.map((income) => (
            <IncomeRow
              key={income.id}
              income={income}
              error={rowError?.id === income.id ? rowError.message : null}
              disabled={saving}
              onEdit={() => setEditingIncome(income)}
              onConfirm={() => void confirmIncome(income)}
            />
          ))}
        </ul>
      )}
      {!loading && !error && count > 0 && (
        <p className="m-0 mt-6 text-center font-display text-[15px] text-muted-foreground italic">
          quando a lista zerar, as contas do mês batem
        </p>
      )}
      <IncomeSheet
        target={editingIncome}
        defaultDate=""
        onClose={() => setEditingIncome(null)}
        onChanged={() => void reloadIncomes()}
      />
    </main>
  );
}

function IncomeRow({
  income,
  error,
  disabled,
  onEdit,
  onConfirm,
}: {
  income: Income;
  error: string | null;
  disabled: boolean;
  onEdit: () => void;
  onConfirm: () => void;
}) {
  return (
    <li className="flex flex-col gap-3.5 rounded-[22px] border border-border bg-card p-[18px] text-card-foreground">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2
            id={`title-${income.id}`}
            className="m-0 font-display text-xl leading-snug font-normal break-words italic"
          >
            {income.description}
          </h2>
          <p className="m-0 mt-1 text-[13px] text-muted-foreground">
            <span className="text-entrada">Entrada</span> ·{" "}
            {dayText(income.received_on)}
          </p>
        </div>
        <span className="font-display text-[22px] whitespace-nowrap text-entrada">
          {formatCents(income.amount_cents)}
        </span>
      </div>
      {error && (
        <p role="alert" className="m-0 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2.5">
        <Button
          type="button"
          variant="outline"
          className="h-12 flex-1 rounded-full text-[15px]"
          aria-label={`Ajustar ${income.description}`}
          disabled={disabled}
          onClick={onEdit}
        >
          Ajustar
        </Button>
        <Button
          type="button"
          className="h-12 flex-1 rounded-full text-[15px]"
          aria-describedby={`title-${income.id}`}
          disabled={disabled}
          onClick={onConfirm}
        >
          Está certo
        </Button>
      </div>
    </li>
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
