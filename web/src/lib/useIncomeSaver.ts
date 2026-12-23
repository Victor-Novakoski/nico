import { useRef } from "react";
import {
  createIncome,
  createRecurringIncome,
  markIncomeReceived,
  updateRecurringIncome,
  type PurchaseStatus,
} from "../api";
import { isFuture } from "./dates";

export type IncomeInput = {
  description: string;
  amountCents: number | null;
  date: string; // AAAA-MM-DD
  repeats: boolean;
  day: string; // dia do mês, quando repete
};

function isMonthDay(day: string): boolean {
  return /^\d{1,2}$/.test(day.trim()) && Number(day) >= 1 && Number(day) <= 31;
}

/** O que falta para salvar a entrada, ou null. */
export function incomeProblem(
  input: IncomeInput,
): { message: string; field: "day" | "other" } | null {
  const other = (message: string) => ({ message, field: "other" as const });
  const description = input.description.trim();
  if (input.amountCents === null || input.amountCents <= 0)
    return other("Informe um valor maior que zero.");
  if (!description) return other("Informe a descrição.");
  if (!input.date) return other("Informe a data.");
  if (input.repeats && !isMonthDay(input.day))
    return { message: "Diga em que dia cai, de 1 a 31.", field: "day" };
  if (input.repeats && description.length > 120)
    return other("O nome da renda fixa vai até 120 letras.");
  return null;
}

/**
 * Salva uma entrada avulsa ou fixa. Os ids são os mesmos em toda tentativa, para
 * salvar de novo depois de um erro não duplicar; `reset` começa outra entrada.
 */
export function useIncomeSaver() {
  const incomeId = useRef<string | null>(null);
  const recurringId = useRef<string | null>(null);

  /** Cadastra a renda fixa e, se já caiu, marca o mês da data como recebido. */
  async function saveRecurring(input: IncomeInput, amountCents: number) {
    const data = {
      name: input.description.trim(),
      day: Number(input.day),
      amount_cents: amountCents,
    };
    if (recurringId.current) {
      await updateRecurringIncome(recurringId.current, data);
    } else {
      recurringId.current = (await createRecurringIncome(data)).id;
    }
    if (isFuture(input.date)) return;
    const [year, month] = input.date.split("-").map(Number);
    await markIncomeReceived(
      recurringId.current,
      year,
      month,
      amountCents,
      input.date,
    );
  }

  /** Só chame com `incomeProblem` nulo. */
  async function save(input: IncomeInput, status: PurchaseStatus) {
    const amountCents = input.amountCents ?? 0;
    if (input.repeats) return saveRecurring(input, amountCents);
    incomeId.current ??= crypto.randomUUID();
    await createIncome({
      id: incomeId.current,
      description: input.description.trim(),
      amount_cents: amountCents,
      received_on: input.date,
      status,
    });
  }

  function reset() {
    incomeId.current = null;
    recurringId.current = null;
  }

  return { save, reset };
}
