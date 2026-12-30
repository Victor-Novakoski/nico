import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { BillForm } from "@/components/BillForm";
import { formatCents } from "@/lib/money";
import {
  ApiError,
  closeBill,
  deleteBillForever,
  getGroup,
  listBills,
  listGroups,
  listPaymentMethods,
  me,
  reopenBill,
  type Bill,
  type GroupDetail,
  type PaymentMethod,
} from "../api";

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

export function BillsSettings() {
  const [bills, setBills] = useState<Bill[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [groups, setGroups] = useState<GroupDetail[]>([]);
  const [personId, setPersonId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [groupsFailed, setGroupsFailed] = useState(false);

  const [editing, setEditing] = useState<Bill | null>(null);
  // Muda a cada "Editar" ou limpeza: o formulário recomeça.
  const [formVersion, setFormVersion] = useState(0);

  const [confirming, setConfirming] = useState<{
    id: string;
    action: "close" | "delete";
  } | null>(null);
  const [itemError, setItemError] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const [sending, setSending] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  // null: ainda não veio.
  const [closed, setClosed] = useState<Bill[] | null>(null);
  const [closedError, setClosedError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([me(), listBills(), listPaymentMethods()])
      .then(([user, bs, ms]) => {
        if (!active) return;
        setPersonId(user.person_id);
        setBills(bs);
        setMethods(ms);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setLoadError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Os grupos (com membros) carregam à parte: falhar não derruba as contas.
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
  }, []);

  const methodName = (id: string) =>
    methods.find((m) => m.id === id)?.name ?? "—";
  const groupName = (id: string | null) =>
    groups.find((g) => g.id === id)?.name ?? "—";

  function resetForm() {
    setEditing(null);
    setFormVersion((v) => v + 1);
  }

  function startEdit(bill: Bill) {
    setEditing(bill);
    setFormVersion((v) => v + 1);
  }

  function onSaved(saved: Bill) {
    setBills((list) =>
      list.some((b) => b.id === saved.id)
        ? list.map((b) => (b.id === saved.id ? saved : b))
        : [...list, saved],
    );
    resetForm();
  }

  async function toggleClosed() {
    const show = !showClosed;
    setShowClosed(show);
    if (!show) return;
    setClosed(null);
    setClosedError(null);
    try {
      const all = await listBills(true);
      setClosed(all.filter((b) => !b.active));
    } catch (err) {
      setClosedError(errorMessage(err));
    }
  }

  async function run(bill: Bill, action: () => Promise<void>) {
    setSending(true);
    setItemError(null);
    try {
      await action();
      setConfirming(null);
    } catch (err) {
      setItemError({ id: bill.id, message: errorMessage(err) });
    }
    setSending(false);
  }

  function drop(bill: Bill) {
    setBills((list) => list.filter((b) => b.id !== bill.id));
    if (editing?.id === bill.id) resetForm();
  }

  const handleClose = (bill: Bill) =>
    run(bill, async () => {
      await closeBill(bill.id);
      drop(bill);
      setClosed((list) => list && [...list, { ...bill, active: false }]);
    });

  const handleDelete = (bill: Bill) =>
    run(bill, async () => {
      await deleteBillForever(bill.id);
      drop(bill);
      setClosed((list) => list && list.filter((b) => b.id !== bill.id));
    });

  const handleReopen = (bill: Bill) =>
    run(bill, async () => {
      const reopened = await reopenBill(bill.id);
      setClosed((list) => list && list.filter((b) => b.id !== bill.id));
      setBills((list) => [...list, reopened]);
    });

  function ask(bill: Bill, action: "close" | "delete") {
    setItemError(null);
    setConfirming({ id: bill.id, action });
  }

  const confirmation = (bill: Bill) => {
    if (confirming?.id !== bill.id) return null;
    const remove = confirming.action === "delete";
    return (
      <div className="flex flex-col gap-2">
        <p className="m-0">
          {remove
            ? `Apagar ${bill.name} de vez? Não tem volta.`
            : `Encerrar ${bill.name}? Os pagamentos antigos ficam.`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="destructive"
            disabled={sending}
            onClick={() => (remove ? handleDelete(bill) : handleClose(bill))}
          >
            {remove ? "Sim, apagar" : "Confirmar encerramento"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={sending}
            onClick={() => setConfirming(null)}
          >
            Cancelar
          </Button>
        </div>
      </div>
    );
  };

  const deleteButton = (bill: Bill) =>
    bill.deletable && (
      <Button
        type="button"
        variant="ghost"
        className="text-destructive"
        disabled={sending}
        onClick={() => ask(bill, "delete")}
      >
        Apagar
      </Button>
    );

  const errorOf = (bill: Bill) =>
    itemError?.id === bill.id && (
      <p role="alert" className="m-0 text-destructive">
        {itemError.message}
      </p>
    );

  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">Contas fixas</h1>

      {loading ? (
        <p>Carregando…</p>
      ) : loadError ? (
        <p role="alert" className="m-0 text-destructive">
          {loadError}
        </p>
      ) : bills.length === 0 ? (
        <p>Nenhuma conta fixa cadastrada ainda.</p>
      ) : (
        <ul className="mb-6 flex list-none flex-col gap-3 p-0">
          {bills.map((b) => (
            <li
              key={b.id}
              className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-card-foreground"
            >
              <strong className="font-display text-lg">{b.name}</strong>
              <p className="my-1 text-muted-foreground">
                todo dia {b.due_day} ·{" "}
                {b.amount_cents === null
                  ? "varia"
                  : formatCents(b.amount_cents)}
              </p>
              <p className="my-1 text-muted-foreground">
                Meio: {methodName(b.payment_method_id)}
                {b.group_id && ` · Grupo: ${groupName(b.group_id)}`}
              </p>
              {b.installments_total !== null && (
                <p className="my-1 text-muted-foreground">
                  {b.installments_total} parcelas a partir de{" "}
                  {String(b.start_month).padStart(2, "0")}/{b.start_year}
                </p>
              )}

              {confirmation(b) ?? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={sending}
                    onClick={() => startEdit(b)}
                  >
                    Editar
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={sending}
                    onClick={() => ask(b, "close")}
                  >
                    Encerrar
                  </Button>
                  {deleteButton(b)}
                </div>
              )}
              {errorOf(b)}
            </li>
          ))}
        </ul>
      )}

      {!loading && !loadError && (
        <section aria-label="Contas encerradas" className="mb-6">
          <Button
            type="button"
            variant="ghost"
            aria-expanded={showClosed}
            onClick={toggleClosed}
          >
            {showClosed ? "Esconder encerradas" : "Ver encerradas"}
          </Button>
          {showClosed &&
            (closedError ? (
              <p role="alert" className="m-0 text-destructive">
                {closedError}
              </p>
            ) : closed === null ? (
              <p>Carregando…</p>
            ) : closed.length === 0 ? (
              <p>Nenhuma conta encerrada.</p>
            ) : (
              <ul className="mt-2 flex list-none flex-col gap-3 p-0">
                {closed.map((b) => (
                  <li
                    key={b.id}
                    className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-card-foreground"
                  >
                    <strong className="font-display text-lg">{b.name}</strong>
                    <p className="my-1 text-muted-foreground">
                      todo dia {b.due_day} ·{" "}
                      {b.amount_cents === null
                        ? "varia"
                        : formatCents(b.amount_cents)}
                    </p>
                    {confirmation(b) ?? (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={sending}
                          onClick={() => handleReopen(b)}
                        >
                          Reabrir
                        </Button>
                        {deleteButton(b)}
                      </div>
                    )}
                    {errorOf(b)}
                  </li>
                ))}
              </ul>
            ))}
        </section>
      )}

      <h2 className="mb-2 font-display text-xl font-semibold">
        {editing ? "Editar conta fixa" : "Nova conta fixa"}
      </h2>
      {/* O formulário fica abaixo da lista: ao editar, o foco leva até ele. */}
      <BillForm
        key={formVersion}
        bill={editing}
        methods={methods}
        groups={groups}
        groupsFailed={groupsFailed}
        personId={personId}
        focusName={editing !== null}
        onSaved={onSaved}
        onCancel={resetForm}
      />
    </main>
  );
}
