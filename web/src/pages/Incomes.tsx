import { Button } from "@/components/ui/button";
import { MONTHS, shiftPeriod, type Period } from "../lib/period";

export type IncomesProps = {
  period: Period;
  onPeriodChange: (period: Period) => void;
};

// Esqueleto: a tela de entradas vem na #138.
export function Incomes({ period, onPeriodChange }: IncomesProps) {
  return (
    <main className="mx-auto max-w-[480px] p-4 pb-24">
      <h1 className="mb-4 font-display text-3xl font-semibold">
        Entradas do mês
      </h1>

      <nav className="mb-4 flex items-center justify-between gap-2">
        <Button
          variant="outline"
          aria-label="Mês anterior"
          onClick={() => onPeriodChange(shiftPeriod(period, -1))}
        >
          ‹
        </Button>
        <h2 className="text-center font-display text-lg font-semibold">
          {MONTHS[period.month - 1]} de {period.year}
        </h2>
        <Button
          variant="outline"
          aria-label="Próximo mês"
          onClick={() => onPeriodChange(shiftPeriod(period, 1))}
        >
          ›
        </Button>
      </nav>
    </main>
  );
}
