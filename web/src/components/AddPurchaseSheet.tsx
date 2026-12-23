import { useEffect, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  getGroup,
  listCategories,
  listGroups,
  type Category,
  type GroupDetail,
  type PaymentMethod,
} from "../api";
import { savePurchase } from "../lib/savePurchase";
import { QuickForm } from "./QuickForm";
import type { OpenInvoice } from "./SavedInvoice";

type Props = {
  open: boolean;
  personId: string | null;
  // Os meios que cabem na tela de trás.
  methods: PaymentMethod[];
  methodId?: string;
  date?: string; // AAAA-MM-DD; sem ela, hoje
  onClose: () => void;
  // Chegou ao servidor: a tela de trás busca de novo.
  onSaved: () => void;
  onOpenInvoice?: OpenInvoice;
};

/** Lançar um gasto sem sair da tela do mês. Fica aberta para lançar outro. */
export function AddPurchaseSheet({ open, onClose, ...rest }: Props) {
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[92dvh] max-w-[480px] overflow-y-auto pb-6"
      >
        <SheetHeader>
          <SheetTitle className="text-xl">Adicionar gasto</SheetTitle>
          <SheetDescription className="sr-only">
            Preencha o gasto para lançar neste mês.
          </SheetDescription>
        </SheetHeader>
        <Loaded {...rest} />
      </SheetContent>
    </Sheet>
  );
}

function Loaded({
  personId,
  methods,
  methodId,
  date,
  onSaved,
  onOpenInvoice,
}: Omit<Props, "open" | "onClose">) {
  const [groups, setGroups] = useState<GroupDetail[]>([]);
  const [groupsFailed, setGroupsFailed] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);

  // Grupos e categorias carregam à parte: sem eles ainda dá para lançar.
  useEffect(() => {
    let active = true;
    listGroups()
      .then((list) => Promise.all(list.map((g) => getGroup(g.id))))
      .then((details) => {
        if (active) setGroups(details);
      })
      .catch(() => {
        if (active) setGroupsFailed(true);
      });
    listCategories()
      .then((list) => {
        if (active) setCategories(Array.isArray(list) ? list : []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  if (methods.length === 0)
    return (
      <p className="m-0 text-muted-foreground">
        Cadastre como você paga em Mais › Meios de pagamento.
      </p>
    );

  return (
    <>
      {groupsFailed && (
        <p role="status" className="m-0 text-sm text-aviso">
          Não deu para carregar seus grupos. O gasto será salvo como só seu.
        </p>
      )}
      <QuickForm
        embedded
        personId={personId}
        methods={methods}
        groups={groups}
        categories={categories}
        initialMethodId={methodId}
        initialDate={date}
        onSave={async (input, status) => {
          const saved = await savePurchase(input, status, personId);
          if (saved !== "stored") onSaved();
          return saved;
        }}
        onOpenInvoice={onOpenInvoice}
      />
    </>
  );
}
