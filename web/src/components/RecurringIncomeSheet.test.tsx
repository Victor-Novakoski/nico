import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Incomes } from "../pages/Incomes";

const SALARY = {
  id: "r1",
  name: "Salário",
  day: 5,
  amount_cents: 300000 as number | null,
  active: true,
  suggested_cents: 300000,
};

const MONTH = {
  year: 2026,
  month: 11,
  recurring: [
    {
      recurring_income_id: "r1",
      name: "Salário",
      due_date: "2026-11-05",
      status: "recebida",
      amount_cents: 300000,
      estimated: false,
      income_id: "i1",
    },
  ],
  extras: [],
  received_cents: 300000,
  expected_cents: 300000,
  spending_cents: 0,
  leftover_cents: 300000,
  estimated: false,
  people: [],
  groups: [],
};

function mockApi(active: unknown[] = [SALARY]) {
  const fn = vi.fn((path: string, init?: RequestInit) => {
    if (init?.method === "DELETE")
      return Promise.resolve(new Response(null, { status: 204 }));
    const body = path === "/api/incomes/recurring" ? active : MONTH;
    return Promise.resolve(new Response(JSON.stringify(body)));
  });
  vi.stubGlobal("fetch", fn);
  render(
    <Incomes period={{ year: 2026, month: 11 }} onPeriodChange={() => {}} />,
  );
  return fn;
}

const sent = (fn: ReturnType<typeof mockApi>, method: string) =>
  fn.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([path, init]) => ({
      path,
      body: init?.body ? JSON.parse(init.body as string) : null,
    }));
const months = (fn: ReturnType<typeof mockApi>) =>
  fn.mock.calls.filter(([path]) => path === "/api/incomes/month/2026/11");

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

async function openSalary() {
  fireEvent.click(await screen.findByRole("button", { name: /^Salário/ }));
}

afterEach(() => vi.unstubAllGlobals());

describe("renda fixa", () => {
  it("cadastra pela tela de adicionar, em Todo mês", async () => {
    const fn = mockApi();
    fireEvent.click(
      await screen.findByRole("button", { name: "Adicionar entrada" }),
    );
    click("Todo mês");
    type("Nome", "Bolsa");
    type("Dia em que cai (1 a 31)", "32");
    type("Valor (R$)", "900");
    click("Adicionar");
    expect(screen.getByRole("alert")).toHaveTextContent("1 a 31");
    type("Dia em que cai (1 a 31)", "10");
    click("Adicionar");
    await waitFor(() => expect(months(fn)).toHaveLength(2));
    expect(sent(fn, "POST")).toEqual([
      {
        path: "/api/incomes/recurring",
        body: { name: "Bolsa", day: 10, amount_cents: 90000 },
      },
    ]);
  });

  it("tocar no nome edita, sem mexer na bolinha", async () => {
    const fn = mockApi();
    await openSalary();
    expect(await screen.findByLabelText("Valor (R$)")).toHaveValue("3000,00");
    fireEvent.change(screen.getByLabelText("Tipo de valor"), {
      target: { value: "varia" },
    });
    expect(screen.queryByLabelText("Valor (R$)")).toBeNull();
    click("Salvar");
    await waitFor(() => expect(months(fn)).toHaveLength(2));
    expect(sent(fn, "PATCH")).toEqual([
      {
        path: "/api/incomes/recurring/r1",
        body: { name: "Salário", day: 5, amount_cents: null },
      },
    ]);
    expect(sent(fn, "DELETE")).toHaveLength(0);
    expect(sent(fn, "PUT")).toHaveLength(0);
  });

  it("encerra depois de avisar que o que entrou fica", async () => {
    const fn = mockApi();
    await openSalary();
    fireEvent.click(await screen.findByRole("button", { name: "Encerrar" }));
    expect(screen.getByText(/já entrou não é apagado/)).toBeInTheDocument();
    expect(sent(fn, "DELETE")).toHaveLength(0);
    click("Sim, encerrar");
    await waitFor(() => expect(months(fn)).toHaveLength(2));
    expect(sent(fn, "DELETE")[0].path).toBe("/api/incomes/recurring/r1");
  });

  it("renda já encerrada só avisa", async () => {
    mockApi([]);
    await openSalary();
    expect(await screen.findByText(/já foi encerrada/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Encerrar" })).toBeNull();
  });
});
