import { Checkbox } from "radix-ui";
import { CheckIcon } from "lucide-react";

/** Bolinha de pago ou recebido: 24 px à vista, 44 px para o dedo. */
export function RoundCheck({
  tone,
  ...props
}: Omit<React.ComponentProps<typeof Checkbox.Root>, "className"> & {
  tone: "parcelas" | "entrada";
}) {
  const color =
    tone === "parcelas"
      ? "border-parcelas group-data-[state=checked]:bg-parcelas"
      : "border-entrada group-data-[state=checked]:bg-entrada";
  return (
    <Checkbox.Root
      className="group -my-2 -ml-2.5 flex size-11 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      {...props}
    >
      <span
        className={`flex size-6 items-center justify-center rounded-full border-2 text-background ${color}`}
      >
        <Checkbox.Indicator>
          <CheckIcon aria-hidden="true" strokeWidth={3} className="size-3.5" />
        </Checkbox.Indicator>
      </span>
    </Checkbox.Root>
  );
}
