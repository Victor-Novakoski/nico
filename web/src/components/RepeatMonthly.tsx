import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { isFuture } from "@/lib/dates";

type Props = {
  on: boolean;
  day: string;
  // Quando caiu, ou cai, neste mês (AAAA-MM-DD).
  date: string;
  // O que a frase não deixou claro sobre o dia.
  doubt?: string | null;
  disabled?: boolean;
  onChange: (on: boolean, day: string) => void;
};

/** "Repete todo mês, dia N": ligado, salvar cadastra a renda fixa. */
export function RepeatMonthly({
  on,
  day,
  date,
  doubt,
  disabled,
  onChange,
}: Props) {
  const id = useId();
  const short = date.split("-").reverse().slice(0, 2).join("/");
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-11 items-center gap-2 text-[15px]">
        <label htmlFor={id}>Repete todo mês{on ? ", dia" : ""}</label>
        {on && (
          <Input
            aria-label="Dia em que cai todo mês"
            aria-invalid={(doubt && !day) || undefined}
            inputMode="numeric"
            maxLength={2}
            className={`h-11 w-14 text-center font-display text-entrada ${doubt ? "border-aviso" : ""}`}
            value={day}
            disabled={disabled}
            onChange={(e) => onChange(true, e.target.value)}
          />
        )}
        <Switch
          id={id}
          className="relative ml-auto after:absolute after:-inset-2 after:content-['']"
          checked={on}
          disabled={disabled}
          onCheckedChange={(next) =>
            onChange(next, day || doubt ? day : String(Number(date.slice(8))))
          }
        />
      </div>
      {on && doubt && <small className="text-aviso">{doubt}</small>}
      {on && date && (
        <small className="text-muted-foreground">
          {isFuture(date)
            ? `Fica prevista para ${short}. Quando cair, marque em Entradas.`
            : `Entra como recebida em ${short} e prevista nos outros meses.`}
        </small>
      )}
    </div>
  );
}
