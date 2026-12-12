import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { centsToInput, parseAmountCents } from "@/components/DraftCard";
import { PERSONAL, ScopePicker, type Scope } from "@/components/ScopePicker";
import { formatCents } from "@/lib/money";
import { MONTHS, currentPeriod } from "@/lib/period";
import {
  ApiError,
  closeBill,
  createBill,
  getGroup,
  listBills,
  listGroups,
  listPaymentMethods,
  me,
  updateBill,
  type Bill,
  type BillPatch,
  type GroupDetail,
  type NewBill,
  type PaymentMethod,
} from "../api";

// Cobre financiamento de imóvel, que passa de 400 parcelas.
const MAX_INSTALLMENTS = 600;

type FormState = {
  name: string;
  dueDay: string;
  amountKind: "fixo" | "varia";
  amount: string;
  paymentId: string;
  scope: Scope;
  parcelada: boolean;
  installments: string;
  startMonth: string;
  startYear: string;
};

type Parsed = {
  name: string;
  dueDay: number;
  amountCents: number | null;
  paymentId: string;
  installments: { total: number; month: number; year: number } | null;
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

// Inteiro dentro do intervalo; texto fora disso vira null.
function whole(text: string, min: number, max: number): number | null {
  const clean = text.trim();
  if (!/^\d+$/.test(clean)) return null;
  const n = Number(clean);
  return n >= min && n <= max ? n : null;
}

function emptyForm(): FormState {
  const today = currentPeriod();
  return {
    name: "",
    dueDay: "",
    amountKind: "fixo",
    amount: "",
    paymentId: "",
    scope: PERSONAL,
    parcelada: false,
    installments: "",
    startMonth: String(today.month),
    startYear: String(today.year),
  };
}

function formFromBill(bill: Bill): FormState {
  const today = currentPeriod();
  return {
    name: bill.name,
    dueDay: String(bill.due_day),
    amountKind: bill.amount_cents === null ? "varia" : "fixo",
    amount: bill.amount_cents === null ? "" : centsToInput(bill.amount_cents),
    paymentId: bill.payment_method_id,
    scope: { groupId: bill.group_id, shares: bill.shares },
    parcelada: bill.installments_total !== null,
    installments:
      bill.installments_total === null ? "" : String(bill.installments_total),
    startMonth: String(bill.start_month ?? today.month),
    startYear: String(bill.start_year ?? today.year),
  };
}

// Devolve o texto do aviso, ou os campos já conferidos.
function parseForm(f: FormState, paymentId: string): Parsed | string {
  const name = f.name.trim();
  if (!name) return "Diga o nome da conta.";
  const dueDay = whole(f.dueDay, 1, 31);
  if (dueDay === null) return "O dia de vencimento vai de 1 a 31.";

  let amountCents: number | null = null;
  if (f.amountKind === "fixo") {
    const cents = parseAmountCents(f.amount);
    if (cents === null || cents <= 0) {
      return "Digite o valor fixo, por exemplo 49,90.";
    }
    amountCents = cents;
  }

  if (!paymentId) return "Escolha o meio de pagamento.";
  if (f.scope.groupId !== null && f.scope.shares.length === 0) {
    return "Marque quem divide a conta.";
  }

  let installments: Parsed["installments"] = null;
  if (f.parcelada) {
    const total = whole(f.installments, 1, MAX_INSTALLMENTS);
    const month = whole(f.startMonth, 1, 12);
    const year = whole(f.startYear, 2000, 2100);
    if (total === null || month === null || year === null) {
      return `Confira o total de parcelas (1 a ${MAX_INSTALLMENTS}) e o mês e ano de início.`;
    }
    installments = { total, month, year };
  }

  return { name, dueDay, amountCents, paymentId, installments };
}

export function BillsSettings() {
  const [bills, setBills] = useState<Bill[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [groups, setGroups] = useState<GroupDetail[]>([]);
  const [personId, setPersonId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [groupsFailed, setGroupsFailed] = useState(false);

  const [form, setForm] = useState<FormState>(emptyForm);
  const [editing, setEditing] = useState<Bill | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const nameRef = useRef<HTMLInputElement>(null);

  const [closingId, setClosingId] = useState<string | null>(null);
  const [closeError, setCloseError] = useState<{
    id: string;
    message: string;
  } | null>(null);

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

  const mine = personId ? methods.filter((m) => m.owner_id === personId) : [];
  const selectedPayment = form.paymentId || mine[0]?.id || "";
  const currentOther = methods.find((m) => m.id === selectedPayment);
  // Meio da conta que não é meu: aparece como opção atual, sem trocar sozinho.
  const showCurrentOther =
    editing !== null && !mine.some((m) => m.id === selectedPayment);

  const methodName = (id: string) =>
    methods.find((m) => m.id === id)?.name ?? "—";
  const groupName = (id: string | null) =>
    groups.find((g) => g.id === id)?.name ?? "—";

  // Na edição, só o grupo da conta aparece e ele não muda.
  const showPicker = !(editing && editing.group_id === null);
  const pickerGroups = editing
    ? groups.filter((g) => g.id === editing.group_id)
    : groups;

  function changeScope(scope: Scope) {
    if (editing && scope.groupId !== editing.group_id) return;
    setForm((f) => ({ ...f, scope }));
  }

  function resetForm() {
    setEditing(null);
    setForm(emptyForm());
    setFormError(null);
  }

  function startEdit(bill: Bill) {
    const group = groups.find((g) => g.id === bill.group_id);
    // Quem saiu do grupo continua na divisão gravada, mas a API recusa enviar.
    const shares = group
      ? bill.shares.filter((s) =>
          group.members.some((m) => m.id === s.person_id),
        )
      : bill.shares;
    setEditing(bill);
    setForm(formFromBill({ ...bill, shares }));
    setFormError(null);
    // O formulário fica abaixo da lista: leva a pessoa até ele.
    nameRef.current?.focus();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const parsed = parseForm(form, selectedPayment);
    if (typeof parsed === "string") {
      setFormError(parsed);
      return;
    }
    const shares = form.scope.shares;
    const isGroup = form.scope.groupId !== null;
    const installments = {
      installments_total: parsed.installments?.total ?? null,
      start_year: parsed.installments?.year ?? null,
      start_month: parsed.installments?.month ?? null,
    };

    setSubmitting(true);
    setFormError(null);
    try {
      if (editing) {
        // O meio de outra pessoa só muda se a pessoa escolher outro.
        const body: BillPatch = {
          name: parsed.name,
          due_day: parsed.dueDay,
          amount_cents: parsed.amountCents,
          ...installments,
          ...(parsed.paymentId !== editing.payment_method_id
            ? { payment_method_id: parsed.paymentId }
            : {}),
          // Sem os membros carregados não dá para conferir a divisão: fica como está.
          ...(pickerGroups.length > 0 ? { shares } : {}),
        };
        const updated = await updateBill(editing.id, body);
        setBills((list) =>
          list.map((b) => (b.id === updated.id ? updated : b)),
        );
      } else {
        const body: NewBill = {
          name: parsed.name,
          due_day: parsed.dueDay,
          amount_cents: parsed.amountCents,
          payment_method_id: parsed.paymentId,
          group_id: form.scope.groupId,
          ...installments,
          ...(isGroup ? { shares } : {}),
        };
        const created = await createBill(body);
        setBills((list) => [...list, created]);
      }
      resetForm();
    } catch (err) {
      setFormError(errorMessage(err));
    }
    setSubmitting(false);
  }

  async function handleClose(bill: Bill) {
    setCloseError(null);
    try {
      await closeBill(bill.id);
      setBills((list) => list.filter((b) => b.id !== bill.id));
      setClosingId(null);
      if (editing?.id === bill.id) resetForm();
    } catch (err) {
      setCloseError({ id: bill.id, message: errorMessage(err) });
    }
  }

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

              {closingId === b.id ? (
                <div className="flex flex-col gap-2">
                  <p className="m-0">
                    Encerrar {b.name}? Os pagamentos antigos ficam.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      onClick={() => handleClose(b)}
                    >
                      Confirmar encerramento
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setClosingId(null)}
                    >
                      Cancelar
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => startEdit(b)}
                  >
                    Editar
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setCloseError(null);
                      setClosingId(b.id);
                    }}
                  >
                    Encerrar
                  </Button>
                </div>
              )}
              {closeError?.id === b.id && (
                <p role="alert" className="m-0 text-destructive">
                  {closeError.message}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      <h2 className="mb-2 font-display text-xl font-semibold">
        {editing ? "Editar conta fixa" : "Nova conta fixa"}
      </h2>
      {groupsFailed && (
        <p className="mb-2 text-muted-foreground">
          Não deu para carregar os grupos agora.
        </p>
      )}
      {/* noValidate: o aviso de validação é o nosso, em português. */}
      <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-2">
        <label htmlFor="bill-name" className="font-semibold">
          Nome
        </label>
        <Input
          id="bill-name"
          ref={nameRef}
          value={form.name}
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
        />

        <label htmlFor="bill-due" className="font-semibold">
          Dia de vencimento (1 a 31)
        </label>
        <Input
          id="bill-due"
          type="number"
          inputMode="numeric"
          min={1}
          max={31}
          value={form.dueDay}
          onChange={(e) => setForm((f) => ({ ...f, dueDay: e.target.value }))}
        />

        <label htmlFor="bill-kind" className="font-semibold">
          Tipo de valor
        </label>
        <Select
          id="bill-kind"
          value={form.amountKind}
          onChange={(e) =>
            setForm((f) => ({
              ...f,
              amountKind: e.target.value as FormState["amountKind"],
            }))
          }
        >
          <option value="fixo">Valor fixo</option>
          <option value="varia">Varia todo mês</option>
        </Select>
        {form.amountKind === "fixo" && (
          <>
            <label htmlFor="bill-amount" className="font-semibold">
              Valor em reais (ex.: 49,90)
            </label>
            <Input
              id="bill-amount"
              inputMode="decimal"
              value={form.amount}
              onChange={(e) =>
                setForm((f) => ({ ...f, amount: e.target.value }))
              }
            />
          </>
        )}

        <label htmlFor="bill-method" className="font-semibold">
          Meio de pagamento
        </label>
        {mine.length === 0 && !showCurrentOther && (
          <p className="m-0 text-muted-foreground">
            Você ainda não tem meio de pagamento. Cadastre em Mais › Meios de
            pagamento.
          </p>
        )}
        <Select
          id="bill-method"
          value={selectedPayment}
          onChange={(e) =>
            setForm((f) => ({ ...f, paymentId: e.target.value }))
          }
        >
          {mine.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
          {showCurrentOther && (
            <option value={selectedPayment}>
              {currentOther
                ? `${currentOther.name} (de outra pessoa)`
                : "Meio atual (de outra pessoa)"}
            </option>
          )}
        </Select>

        {showPicker && (
          <ScopePicker
            groups={pickerGroups}
            value={form.scope}
            onChange={changeScope}
          />
        )}

        {/* Nativo: o Checkbox do Radix pede ResizeObserver e ficaria sempre na tela. */}
        <div className="flex min-h-11 items-center gap-3">
          <input
            id="bill-parcelada"
            type="checkbox"
            className="size-6 shrink-0 accent-primary"
            checked={form.parcelada}
            onChange={(e) =>
              setForm((f) => ({ ...f, parcelada: e.target.checked }))
            }
          />
          <label
            htmlFor="bill-parcelada"
            className="flex min-h-11 items-center"
          >
            É parcelada
          </label>
        </div>
        {form.parcelada && (
          <>
            <label htmlFor="bill-installments" className="font-semibold">
              Total de parcelas
            </label>
            <Input
              id="bill-installments"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_INSTALLMENTS}
              value={form.installments}
              onChange={(e) =>
                setForm((f) => ({ ...f, installments: e.target.value }))
              }
            />
            <label htmlFor="bill-start-month" className="font-semibold">
              Mês de início
            </label>
            <Select
              id="bill-start-month"
              value={form.startMonth}
              onChange={(e) =>
                setForm((f) => ({ ...f, startMonth: e.target.value }))
              }
            >
              {MONTHS.map((name, i) => (
                <option key={name} value={String(i + 1)}>
                  {name}
                </option>
              ))}
            </Select>
            <label htmlFor="bill-start-year" className="font-semibold">
              Ano de início
            </label>
            <Input
              id="bill-start-year"
              type="number"
              inputMode="numeric"
              min={2000}
              max={2100}
              value={form.startYear}
              onChange={(e) =>
                setForm((f) => ({ ...f, startYear: e.target.value }))
              }
            />
          </>
        )}

        {formError && (
          <p role="alert" className="m-0 text-destructive">
            {formError}
          </p>
        )}
        <Button
          type="submit"
          size="lg"
          disabled={submitting || !selectedPayment}
        >
          {submitting
            ? "Salvando…"
            : editing
              ? "Salvar alterações"
              : "Cadastrar conta"}
        </Button>
        {editing && (
          <Button type="button" variant="outline" onClick={resetForm}>
            Cancelar edição
          </Button>
        )}
      </form>
    </main>
  );
}
