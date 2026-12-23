import { invoicesText, isOngoing } from "@/lib/purchase";
import type { Purchase } from "../api";

export function PurchaseInvoices({ purchase }: { purchase: Purchase }) {
  if (!isOngoing(purchase) || purchase.installments_list.length === 0)
    return null;
  return (
    <p className="m-0 text-sm text-muted-foreground">
      {invoicesText(purchase.installments_list)}
    </p>
  );
}
