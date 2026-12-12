import { MONTHS, type Period } from "../lib/period";

export type BillsProps = {
  period: Period;
  onPeriodChange: (period: Period) => void;
};

export function Bills({ period }: BillsProps) {
  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">
        Contas do mês
      </h1>
      <h2 className="text-center font-display text-lg font-semibold">
        {MONTHS[period.month - 1]} de {period.year}
      </h2>
    </main>
  );
}
