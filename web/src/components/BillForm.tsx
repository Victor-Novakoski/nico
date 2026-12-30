import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { centsToInput, parseAmountCents } from "@/components/DraftCard";
import { PERSONAL, ScopePicker, type Scope } from "@/components/ScopePicker";
import { MONTHS, currentPeriod } from "@/lib/period";
import {
  ApiError,
  createBill,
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

// Quem saiu do grupo continua na divisão gravada, mas a API recusa enviar.
function initialForm(bill: Bill | null, groups: GroupDetail[]): FormState {
  if (!bill) return emptyForm();
  const group = groups.find((g) => g.id === bill.group_id);
  const shares = group
    ? bill.shares.filter((s) => group.members.some((m) => m.id === s.person_id))
    : bill.shares;
  return formFromBill({ ...bill, shares });
}

type BillFormProps = {
  // null: conta nova.
  bill: Bill | null;
  methods: PaymentMethod[];
  groups: GroupDetail[];
  groupsFailed: boolean;
  personId: string | null;
  focusName?: boolean;
  // Outra ação em andamento: o envio espera.
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onSaved: (bill: Bill) => void;
  onCancel?: () => void;
};

// Os campos iniciais vêm de `bill` só na montagem: troque a `key` para recomeçar.
export function BillForm({
  bill,
  methods,
  groups,
  groupsFailed,
  personId,
  focusName,
  disabled,
  onBusyChange,
  onSaved,
  onCancel,
}: BillFormProps) {
  const [form, setForm] = useState<FormState>(() => initialForm(bill, groups));
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const mine = personId ? methods.filter((m) => m.owner_id === personId) : [];
  const selectedPayment = form.paymentId || mine[0]?.id || "";
  const currentOther = methods.find((m) => m.id === selectedPayment);
  // Meio da conta que não é meu: aparece como opção atual, sem trocar sozinho.
  const showCurrentOther =
    bill !== null && !mine.some((m) => m.id === selectedPayment);

  // Na edição, só o grupo da conta aparece e ele não muda.
  const showPicker = !(bill && bill.group_id === null);
  const pickerGroups = bill
    ? groups.filter((g) => g.id === bill.group_id)
    : groups;

  function changeScope(scope: Scope) {
    if (bill && scope.groupId !== bill.group_id) return;
    setForm((f) => ({ ...f, scope }));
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
    onBusyChange?.(true);
    try {
      let saved: Bill;
      if (bill) {
        // O meio de outra pessoa só muda se a pessoa escolher outro.
        const body: BillPatch = {
          name: parsed.name,
          due_day: parsed.dueDay,
          amount_cents: parsed.amountCents,
          ...installments,
          ...(parsed.paymentId !== bill.payment_method_id
            ? { payment_method_id: parsed.paymentId }
            : {}),
          // Sem os membros carregados não dá para conferir a divisão: fica como está.
          ...(pickerGroups.length > 0 ? { shares } : {}),
        };
        saved = await updateBill(bill.id, body);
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
        saved = await createBill(body);
      }
      onSaved(saved);
    } catch (err) {
      setFormError(errorMessage(err));
    }
    setSubmitting(false);
    onBusyChange?.(false);
  }

  return (
    <>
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
          autoFocus={focusName}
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
          disabled={submitting || disabled || !selectedPayment}
        >
          {submitting
            ? "Salvando…"
            : bill
              ? "Salvar alterações"
              : "Cadastrar conta"}
        </Button>
        {bill && onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancelar edição
          </Button>
        )}
      </form>
    </>
  );
}
