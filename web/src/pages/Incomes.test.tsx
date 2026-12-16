import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Incomes } from "./Incomes";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

function recurring(over: Record<string, unknown> = {}) {
  return {
    recurring_income_id: "r1",
    name: "Salário",
    due_date: "2026-11-05",
    status: "a_receber",
    amount_cents: 300000,
    estimated: false,
    income_id: null,
    ...over,
  };
}

function month(over: Record<string, unknown> = {}) {
  return {
    year: 2026,
    month: 11,
    recurring: [recurring()],
    extras: [],
    received_cents: 0,
    expected_cents: 300000,
    spending_cents: 120000,
    leftover_cents: 180000,
    estimated: false,
    people: [],
    groups: [],
    ...over,
  };
}

type Call = { path: string; method: string; body: string | null };

function mockApi(responses: unknown[]) {
  const calls: Call[] = [];
  let n = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({
        path,
        method,
        body: (init?.body as string | undefined) ?? null,
      });
      if (method !== "GET") return Promise.resolve(jsonResponse(200, {}));
      const body = responses[Math.min(n++, responses.length - 1)];
      return Promise.resolve(jsonResponse(200, body));
    }),
  );
  return calls;
}

const PERIOD = { year: 2026, month: 11 };
const PATH = "/api/incomes/recurring/r1/2026/11";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Incomes", () => {
  it("quadro da sobra usa o previsto com os nomes certos", async () => {
    mockApi([month({ estimated: true })]);
    render(<Incomes period={PERIOD} onPeriodChange={() => {}} />);
    const box = await screen.findByRole("region", { name: "Sobra do mês" });
    expect(box.textContent).toContain(
      "Previsto − sua parte dos gastos = sobra prevista",
    );
    expect(box.textContent).toContain("Previsto~R$");
    expect(box.textContent).toContain("Sobra prevista~R$");
    expect(box.textContent).not.toContain("Entrou");
  });

  it("marca renda fixa com PUT e atualiza os totais", async () => {
    const calls = mockApi([
      month(),
      month({
        recurring: [recurring({ status: "recebida" })],
        received_cents: 300000,
      }),
    ]);
    render(<Incomes period={PERIOD} onPeriodChange={() => {}} />);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Marcar Salário como recebida",
      }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PUT")).toBe(true),
    );
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.path).toBe(PATH);
    expect(JSON.parse(put.body!)).toEqual({ amount_cents: 300000 });
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Marcar Salário como recebida" }),
      ).toBeChecked(),
    );
    expect(screen.getAllByText(/R\$\s*3\.000,00/).length).toBeGreaterThan(1);
  });

  it("desmarcar chama DELETE e atualiza", async () => {
    const calls = mockApi([
      month({
        recurring: [recurring({ status: "recebida" })],
        received_cents: 300000,
      }),
      month(),
    ]);
    render(<Incomes period={PERIOD} onPeriodChange={() => {}} />);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Marcar Salário como recebida",
      }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE")).toBe(true),
    );
    expect(calls.find((c) => c.method === "DELETE")!.path).toBe(PATH);
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Marcar Salário como recebida" }),
      ).not.toBeChecked(),
    );
  });

  it("valor que varia pede o valor antes de enviar", async () => {
    const calls = mockApi([
      month({
        recurring: [recurring({ estimated: true, amount_cents: null })],
      }),
    ]);
    render(<Incomes period={PERIOD} onPeriodChange={() => {}} />);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Marcar Salário como recebida",
      }),
    );
    const input = await screen.findByLabelText("Valor recebido");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    fireEvent.change(input, { target: { value: "2800,50" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Marcar como recebida" }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PUT")).toBe(true),
    );
    expect(JSON.parse(calls.find((c) => c.method === "PUT")!.body!)).toEqual({
      amount_cents: 280050,
    });
  });

  it("pessoa que não compartilha não mostra valor", async () => {
    mockApi([
      month({
        extras: [
          {
            id: "e1",
            description: "Venda de bicicleta",
            amount_cents: 45000,
            received_on: "2026-11-10",
            status: "conferido",
          },
        ],
        people: [
          { person_id: "p1", name: "Ana", shared: true, total_cents: 500000 },
          { person_id: "p2", name: "Beto", shared: false, total_cents: null },
        ],
      }),
    ]);
    render(<Incomes period={PERIOD} onPeriodChange={() => {}} />);
    expect(
      await screen.findByText("Beto não mostra a renda"),
    ).toBeInTheDocument();
    expect(screen.getByText("Venda de bicicleta")).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*5\.000,00/)).toBeInTheDocument();
  });
});
