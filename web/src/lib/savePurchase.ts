import {
  createPurchase,
  me,
  type NewPurchase,
  type PurchaseStatus,
} from "../api";
import type { SaveResult } from "../components/DraftCard";
import type { QuickSaveInput } from "../components/QuickForm";
import { queueFor } from "../queue";

/** Salva um gasto novo; sem rede, ele fica guardado na fila da pessoa ("stored"). */
export async function savePurchase(
  input: QuickSaveInput,
  status: PurchaseStatus,
  personId: string | null,
): Promise<SaveResult> {
  // Logo depois do login a pessoa ainda não chegou: pergunta agora. Sem
  // saber quem é, manda direto, sem fila.
  const owner =
    personId ??
    (await me()
      .then((u) => u.person_id)
      .catch(() => null));
  const purchase: NewPurchase = {
    id: crypto.randomUUID(),
    payment_method_id: input.methodId,
    description: input.description,
    total_cents: input.totalCents,
    purchase_date: input.date,
    installments: input.installments,
    ...(input.firstInstallment
      ? {
          first_installment: input.firstInstallment,
          amount_is: input.amountIs,
        }
      : {}),
    status,
    ...(input.categoryId ? { category_id: input.categoryId } : {}),
    ...(input.scope.groupId
      ? { group_id: input.scope.groupId, shares: input.scope.shares }
      : owner
        ? { shares: [{ person_id: owner, weight: 1 }] }
        : {}),
  };
  return owner
    ? await queueFor(owner).submit(purchase)
    : await createPurchase(purchase);
}
