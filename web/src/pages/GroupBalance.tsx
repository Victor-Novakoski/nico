import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  createSettlement,
  deleteSettlement,
  getGroupBalance,
  getGroupPurchases,
  type BalanceTransfer,
  type GroupBalance as GroupBalanceData,
  type GroupMember,
  type GroupPurchase,
} from "../api";
import { centsToInput, parseAmountCents } from "../components/DraftCard";
import { formatCents } from "../lib/money";

type Props = {
  groupId: string;
  groupName: string;
  members: GroupMember[];
  personId: string | null;
  onBack: () => void;
};

const MONTH_NAMES = [
  "janeiro",
  "fevereiro",
  "março",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

/** "2026-03-05" → "05/03" (por partes, sem Date, para não sofrer com fuso). */
function shortDate(isoDate: string): string {
  const [, month, day] = isoDate.split("-");
  return `${day}/${month}`;
}

function transferKey(t: BalanceTransfer): string {
  return `${t.from_person_id}>${t.to_person_id}`;
}

// Compra em andamento (decisão 016) mostra só as parcelas que faltam.
function installmentsText({
  installments,
  first_installment: first = 1,
}: GroupPurchase): string {
  if (first > 1) {
    return first === installments
      ? ` · parcela ${first} de ${installments}`
      : ` · parcelas ${first} a ${installments}`;
  }
  return installments > 1 ? ` · ${installments}x` : "";
}

export function GroupBalance({
  groupId,
  groupName,
  members,
  personId,
  onBack,
}: Props) {
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth() + 1);

  const [balance, setBalance] = useState<GroupBalanceData | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);

  const [purchases, setPurchases] = useState<GroupPurchase[] | null>(null);
  const [purchasesError, setPurchasesError] = useState<string | null>(null);

  const [openKey, setOpenKey] = useState<string | null>(null);
  const [amountText, setAmountText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [balanceTick, setBalanceTick] = useState(0);
  const [purchasesTick, setPurchasesTick] = useState(0);
  const loadBalance = () => setBalanceTick((t) => t + 1);

  useEffect(() => {
    let active = true;
    getGroupBalance(groupId)
      .then((data) => {
        if (!active) return;
        setBalance(data);
        setBalanceError(null);
      })
      .catch((err) => {
        if (active) setBalanceError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [groupId, balanceTick]);

  useEffect(() => {
    let active = true;
    getGroupPurchases(groupId, year, month)
      .then((data) => {
        if (!active) return;
        setPurchases(data);
        setPurchasesError(null);
      })
      .catch((err) => {
        if (active) setPurchasesError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [groupId, year, month, purchasesTick]);

  function shiftMonth(delta: number) {
    const index = year * 12 + (month - 1) + delta;
    setYear(Math.floor(index / 12));
    setMonth((index % 12) + 1);
    setPurchases(null);
    setPurchasesError(null);
  }

  function openForm(t: BalanceTransfer) {
    setOpenKey(transferKey(t));
    setAmountText(centsToInput(t.amount_cents));
    setRowError(null);
  }

  function closeForm() {
    setOpenKey(null);
    setRowError(null);
  }

  async function handleSettle(e: FormEvent, t: BalanceTransfer) {
    e.preventDefault();
    if (submitting) return;
    const cents = parseAmountCents(amountText);
    if (cents === null || cents <= 0) {
      setRowError("Informe um valor maior que zero.");
      return;
    }
    const iOwe = t.from_person_id === personId;
    setSubmitting(true);
    setRowError(null);
    try {
      await createSettlement(
        groupId,
        iOwe
          ? { to_person_id: t.to_person_id, amount_cents: cents }
          : {
              to_person_id: t.to_person_id,
              from_person_id: t.from_person_id,
              amount_cents: cents,
            },
      );
      setOpenKey(null);
      loadBalance();
    } catch (err) {
      setRowError(errorMessage(err));
    }
    setSubmitting(false);
  }

  async function handleUndo(id: string) {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteSettlement(groupId, id);
      setConfirmId(null);
      loadBalance();
    } catch (err) {
      setDeleteError(errorMessage(err));
      setConfirmId(null);
    }
    setDeleting(false);
  }

  const hasLogin = (id: string) =>
    members.find((m) => m.id === id)?.has_login !== false;

  const transfers = balance?.transfers ?? [];
  const mine = transfers.filter(
    (t) =>
      personId !== null &&
      (t.from_person_id === personId || t.to_person_id === personId),
  );
  const others = transfers.filter((t) => !mine.includes(t));

  function transferText(t: BalanceTransfer): string {
    const amount = formatCents(t.amount_cents);
    if (t.to_person_id === personId && personId !== null)
      return `${t.from_name} te deve ${amount}`;
    if (t.from_person_id === personId && personId !== null)
      return `Você deve ${amount} a ${t.to_name}`;
    return `${t.from_name} deve ${amount} a ${t.to_name}`;
  }

  function settlementText(s: GroupBalanceData["settlements"][number]): string {
    const amount = formatCents(s.amount_cents);
    const payer = s.from_person_id === personId ? "Você" : s.from_name;
    const receiver = s.to_person_id === personId ? "você" : s.to_name;
    return `${payer} pagou ${amount} a ${receiver} · ${shortDate(s.paid_on)}`;
  }

  function renderTransfer(t: BalanceTransfer, discreet: boolean) {
    const key = transferKey(t);
    const iOwe = personId !== null && t.from_person_id === personId;
    const owedToMe = personId !== null && t.to_person_id === personId;
    const canSettle = iOwe || (owedToMe && !hasLogin(t.from_person_id));
    const open = openKey === key;
    return (
      <li
        key={key}
        className={`flex flex-col gap-2 rounded-xl border border-border p-3 ${
          discreet ? "text-muted-foreground" : "bg-card text-card-foreground"
        }`}
      >
        <div className="flex min-h-11 items-center justify-between gap-2">
          <span>{transferText(t)}</span>
          {canSettle && !open && (
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => openForm(t)}
            >
              {iOwe ? "Acertar" : "Registrar pagamento"}
            </Button>
          )}
        </div>
        {open && (
          <form
            onSubmit={(e) => handleSettle(e, t)}
            className="flex flex-col gap-2"
          >
            <label htmlFor={`amount-${key}`} className="font-semibold">
              Valor
            </label>
            <Input
              id={`amount-${key}`}
              inputMode="decimal"
              className="h-11 text-valor"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
            />
            <p className="m-0 text-sm text-muted-foreground">
              Só registra que o pagamento foi feito. O app não move dinheiro.
            </p>
            {rowError && (
              <p role="alert" className="m-0 text-destructive">
                {rowError}
              </p>
            )}
            <div className="flex gap-2">
              <Button
                type="submit"
                className="h-11 flex-1"
                disabled={submitting}
              >
                {submitting ? "Registrando…" : "Registrar"}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-11 flex-1"
                disabled={submitting}
                onClick={closeForm}
              >
                Cancelar
              </Button>
            </div>
          </form>
        )}
      </li>
    );
  }

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <Button
        type="button"
        variant="ghost"
        className="mb-2 -ml-3"
        onClick={onBack}
      >
        ← Voltar
      </Button>
      <h1 className="mb-4 font-display text-3xl font-semibold">
        Saldo
        <span className="block text-base font-normal text-muted-foreground">
          {groupName}
        </span>
      </h1>

      <section className="mb-6 flex flex-col gap-2">
        {balanceError && (
          <>
            <p role="alert" className="m-0 text-destructive">
              {balanceError}
            </p>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={loadBalance}
            >
              Tentar de novo
            </Button>
          </>
        )}
        {!balance && !balanceError && <p>Carregando…</p>}
        {balance &&
          (transfers.length === 0 ? (
            <p className="m-0 font-semibold">Tudo acertado no grupo.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {mine.map((t) => renderTransfer(t, false))}
              {others.map((t) => renderTransfer(t, true))}
            </ul>
          ))}
      </section>

      <section className="mb-6">
        <h2 className="mb-2 font-display text-xl font-semibold">
          Gastos do grupo
        </h2>
        <nav className="mb-3 flex items-center justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            className="h-11"
            aria-label="Mês anterior"
            onClick={() => shiftMonth(-1)}
          >
            ‹
          </Button>
          <h3 className="text-center font-display text-lg font-semibold">
            {MONTH_NAMES[month - 1]} de {year}
          </h3>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            aria-label="Próximo mês"
            onClick={() => shiftMonth(1)}
          >
            ›
          </Button>
        </nav>
        {purchasesError ? (
          <div className="flex flex-col gap-2">
            <p role="alert" className="m-0 text-destructive">
              {purchasesError}
            </p>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() => {
                setPurchasesError(null);
                setPurchasesTick((t) => t + 1);
              }}
            >
              Tentar de novo
            </Button>
          </div>
        ) : !purchases ? (
          <p>Carregando…</p>
        ) : purchases.length === 0 ? (
          <p className="m-0">Nenhum gasto do grupo neste mês.</p>
        ) : (
          <ul
            aria-label="Gastos do grupo"
            className="m-0 flex list-none flex-col gap-2 p-0"
          >
            {purchases.map((p) => (
              <li
                key={p.id}
                className="flex flex-col gap-1 rounded-lg border border-border bg-surface p-3"
              >
                <div className="flex justify-between gap-2">
                  <span>{p.description}</span>
                  <span className="text-valor">
                    {formatCents(p.total_cents)}
                  </span>
                </div>
                <p className="m-0 text-sm text-muted-foreground">
                  {shortDate(p.purchase_date)} · pago por{" "}
                  {p.paid_by.person_id === personId ? "você" : p.paid_by.name}
                  {installmentsText(p)}
                  {p.status === "pendente" && " · pendente"}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {balance && balance.settlements.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="font-display text-xl font-semibold">Acertos</h2>
          {deleteError && (
            <p role="alert" className="m-0 text-destructive">
              {deleteError}
            </p>
          )}
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {balance.settlements.map((s) => (
              <li
                key={s.id}
                className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-card-foreground"
              >
                <div className="flex min-h-11 items-center justify-between gap-2">
                  <span>{settlementText(s)}</span>
                  {s.can_delete && confirmId !== s.id && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-11"
                      onClick={() => {
                        setDeleteError(null);
                        setConfirmId(s.id);
                      }}
                    >
                      Desfazer
                    </Button>
                  )}
                </div>
                {confirmId === s.id && (
                  <>
                    <p className="m-0">Desfazer este acerto?</p>
                    <Button
                      type="button"
                      variant="destructive"
                      className="h-11"
                      disabled={deleting}
                      onClick={() => handleUndo(s.id)}
                    >
                      {deleting ? "Desfazendo…" : "Sim, desfazer"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11"
                      disabled={deleting}
                      onClick={() => setConfirmId(null)}
                    >
                      Cancelar
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
