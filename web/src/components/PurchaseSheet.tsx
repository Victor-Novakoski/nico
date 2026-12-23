import { useEffect, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { formatCents } from "@/lib/money";
import {
  ApiError,
  getGroup,
  getPurchase,
  listCategories,
  listGroups,
  type Category,
  type GroupDetail,
  type PaymentMethod,
  type Purchase,
} from "../api";
import { PurchaseForm } from "./PurchaseForm";

type Props = {
  purchaseId: string | null;
  personId: string | null;
  // Só os meios da própria pessoa.
  methods: PaymentMethod[];
  onClose: () => void;
  // Salvou ou apagou: a lista de trás precisa buscar de novo.
  onChanged: () => void;
};

/** Gasto aberto a partir de uma lista do mês. */
export function PurchaseSheet({ purchaseId, onClose, ...rest }: Props) {
  return (
    <Sheet
      open={purchaseId !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-[480px] overflow-y-auto pb-6"
      >
        <SheetHeader>
          <SheetTitle className="text-xl">Gasto</SheetTitle>
          <SheetDescription className="sr-only">
            Edite ou apague este gasto.
          </SheetDescription>
        </SheetHeader>
        {purchaseId && (
          <Loaded
            key={purchaseId}
            purchaseId={purchaseId}
            onClose={onClose}
            {...rest}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function Loaded({
  purchaseId,
  personId,
  methods,
  onClose,
  onChanged,
}: Props & { purchaseId: string }) {
  const [purchase, setPurchase] = useState<Purchase | null>(null);
  const [groups, setGroups] = useState<GroupDetail[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [error, setError] = useState<string | null>(null);

  // À parte: sem as categorias ainda dá para editar o resto.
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

  useEffect(() => {
    let active = true;
    // Sem os grupos ainda dá para editar o resto: o seletor só não aparece.
    const details = listGroups()
      .then((list) => Promise.all(list.map((g) => getGroup(g.id))))
      .catch((): GroupDetail[] => []);
    Promise.all([getPurchase(purchaseId), details])
      .then(([p, gs]) => {
        if (!active) return;
        setGroups(gs);
        setPurchase(p);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof ApiError
            ? err.message
            : "Sem conexão com o servidor. Tente de novo.",
        );
      });
    return () => {
      active = false;
    };
  }, [purchaseId]);

  if (error)
    return (
      <p role="alert" className="m-0 text-destructive">
        {error}
      </p>
    );
  if (!purchase) return <p className="m-0">Carregando…</p>;

  // Mesma regra do servidor: quem lançou; no grupo, também o dono do meio.
  const mine = purchase.created_by_person_id === personId;
  const canEdit =
    mine ||
    (purchase.group_id !== null &&
      methods.some((m) => m.id === purchase.payment_method_id));
  if (!canEdit)
    return (
      <div className="flex flex-col gap-1">
        <p className="m-0">
          {purchase.description} · {formatCents(purchase.total_cents)}
        </p>
        <p className="m-0 text-sm text-muted-foreground">
          Só quem lançou este gasto pode mudar ou apagar.
        </p>
      </div>
    );

  const knowsGroup =
    purchase.group_id === null ||
    groups.some((g) => g.id === purchase.group_id);
  const done = () => {
    onChanged();
    onClose();
  };
  return (
    <PurchaseForm
      purchase={purchase}
      methods={methods}
      groups={mine && knowsGroup ? groups : []}
      categories={categories}
      onSaved={done}
      onDeleted={done}
      onCancel={onClose}
    />
  );
}
