import { MONTHS, type Period } from "../lib/period";

export type MonthOverviewProps = {
  period: Period;
  onPeriodChange: (period: Period) => void;
  // Abrem a fatura do cartão e as contas no mesmo mês do resumo.
  onOpenInvoice: (cardId: string) => void;
  onOpenBills: () => void;
};

export function MonthOverview({ period }: MonthOverviewProps) {
  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">
        O mês inteiro
      </h1>
      <h2 className="text-center font-display text-lg font-semibold">
        {MONTHS[period.month - 1]} de {period.year}
      </h2>
    </main>
  );
}
