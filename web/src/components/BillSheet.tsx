import { useEffect, useState, type FormEvent } from "react";
import { BillForm } from "@/components/BillForm";
import { centsToInput, parseAmountCents } from "@/components/DraftCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { MONTHS, type Period } from "@/lib/period";
import {
  ApiError,
  closeBill,
  getGroup,
  listBills,
  listGroups,
  listPaymentMethods,
  me,
  updatePurchase,
  type Bill,
  type GroupDetail,
  type MonthBill,
  type PaymentMethod,
} from "../api";

type Props = {
  // null: conta nova.
  monthBill: MonthBill | null;
  period: Period;
  onClose: () => void;
  onChanged: () => void;
};

type Data = {
  bill: Bill | null;
  methods: PaymentMethod[];
  groups: GroupDetail[];
  groupsFailed: boolean;
  personId: string;
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

// Falhar nos grupos não impede mexer na conta.
function loadGroups() {
  return listGroups()
    .then((list) => Promise.all(list.map((g) => getGroup(g.id))))
    .then((groups) => ({ groups, groupsFailed: false }))
    .catch(() => ({ groups: [] as GroupDetail[], groupsFailed: true }));
}

/** Adicionar, editar e encerrar conta fixa sem sair do mês. */
export function BillSheet({ monthBill, period, onClose, onChanged }: Props) {
  const billId = monthBill?.bill_id ?? null;
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    // Conta encerrada ainda aparece no mês em que foi paga.
    Promise.all([
      me(),
      listPaymentMethods(),
      billId === null ? Promise.resolve([]) : listBills(true),
      loadGroups(),
    ])
      .then(([user, methods, bills, groups]) => {
        if (!active) return;
        const bill = bills.find((b) => b.id === billId) ?? null;
        if (billId !== null && !bill) {
          setLoadError("Não encontramos essa conta. Feche e tente de novo.");
          return;
        }
        setData({ bill, methods, personId: user.person_id, ...groups });
      })
      .catch((err) => {
        if (active) setLoadError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [billId]);

  async function handleCloseBill(id: string) {
    setBusy(true);
    setCloseError(null);
    try {
      await closeBill(id);
      onChanged();
    } catch (err) {
      setCloseError(errorMessage(err));
      setBusy(false);
    }
  }

  const bill = data?.bill ?? null;

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-[480px] overflow-y-auto pb-6"
      >
        <SheetHeader>
          <SheetTitle className="text-xl">
            {monthBill ? "Editar conta fixa" : "Nova conta fixa"}
          </SheetTitle>
          <SheetDescription>
            {monthBill
              ? "As mudanças na conta valem para o cadastro dela."
              : "Ela passa a aparecer nas contas do mês."}
          </SheetDescription>
        </SheetHeader>

        {monthBill?.status === "paga" && monthBill.purchase_id && (
          <PaidValueForm
            purchaseId={monthBill.purchase_id}
            cents={monthBill.amount_cents}
            period={period}
            disabled={busy}
            onBusyChange={setBusy}
            onSaved={onChanged}
          />
        )}

        {loadError ? (
          <p role="alert" className="m-0 text-destructive">
            {loadError}
          </p>
        ) : !data ? (
          <p className="m-0">Carregando…</p>
        ) : (
          <div className="flex flex-col gap-2">
            <BillForm
              bill={data.bill}
              methods={data.methods}
              groups={data.groups}
              groupsFailed={data.groupsFailed}
              personId={data.personId}
              disabled={busy}
              onBusyChange={setBusy}
              onSaved={onChanged}
            />

            {bill &&
              (!bill.active ? (
                <p className="m-0 text-muted-foreground">
                  Esta conta já foi encerrada.
                </p>
              ) : confirming ? (
                <div className="flex flex-col gap-2">
                  <p className="m-0">
                    Encerrar {bill.name}? Os pagamentos antigos ficam.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={busy}
                      onClick={() => handleCloseBill(bill.id)}
                    >
                      Confirmar encerramento
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setConfirming(false)}
                    >
                      Cancelar
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setCloseError(null);
                    setConfirming(true);
                  }}
                >
                  Encerrar conta
                </Button>
              ))}
            {closeError && (
              <p role="alert" className="m-0 text-destructive">
                {closeError}
              </p>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

type PaidValueProps = {
  purchaseId: string;
  cents: number | null;
  period: Period;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onSaved: () => void;
};

// O valor pago é o total da compra criada ao marcar: corrige só este mês.
function PaidValueForm({
  purchaseId,
  cents,
  period,
  disabled,
  onBusyChange,
  onSaved,
}: PaidValueProps) {
  const [value, setValue] = useState(cents === null ? "" : centsToInput(cents));
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const total = parseAmountCents(value);
    if (total === null || total <= 0) {
      setError("Digite um valor válido, como 120,50.");
      return;
    }
    setError(null);
    onBusyChange(true);
    try {
      await updatePurchase(purchaseId, { total_cents: total });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      onBusyChange(false);
    }
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      className="flex flex-col gap-2 border-b border-border pb-4"
    >
      <label htmlFor="bill-paid-value" className="font-semibold">
        Valor pago em {MONTHS[period.month - 1].toLowerCase()} de {period.year}
      </label>
      <Input
        id="bill-paid-value"
        inputMode="decimal"
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" variant="outline" disabled={disabled}>
        Corrigir valor pago
      </Button>
    </form>
  );
}
