import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { MonthSummary } from "../api";
import type { Period } from "../lib/period";
import { MonthOverview } from "./MonthOverview";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const CARDS = [1, 2, 3, 4, 5].map((n) => ({
  payment_method_id: `m${n}`,
  name: `Cartão ${n}`,
  total_cents: n * 10000,
  closing_date: "2026-11-01",
  due_date: `2026-11-0${n}`,
  status: n % 2 ? ("aberta" as const) : ("fechada" as const),
}));

const SUMMARY: MonthSummary = {
  year: 2026,
  month: 11,
  total_cents: 100000,
  estimated: false,
  by_source: { cards: 60000, bills: 30000, cash: 10000 },
  cards: CARDS,
  bought_later: [],
  bills: { paid_count: 2, count: 4, total_cents: 45000 },
  income: {
    received_cents: 300000,
    expected_cents: 300000,
    leftover_cents: 200000,
    estimated: false,
    people: [],
    groups: [],
  },
};

const ZERO: MonthSummary = {
  ...SUMMARY,
  total_cents: 0,
  by_source: { cards: 0, bills: 0, cash: 0 },
  cards: [],
  bills: { paid_count: 0, count: 0, total_cents: 0 },
  income: {
    ...SUMMARY.income,
    received_cents: 0,
    expected_cents: 0,
    leftover_cents: 0,
  },
};

function mockApi(byPath: Record<string, unknown>) {
  const fn = vi.fn((path: string) =>
    Promise.resolve(
      path in byPath
        ? jsonResponse(200, byPath[path])
        : jsonResponse(404, { detail: "Não encontrado" }),
    ),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

function setup(summary: MonthSummary = SUMMARY) {
  mockApi({ "/api/months/2026/11/summary": summary });
  const onOpenInvoice = vi.fn();
  const onOpenBills = vi.fn();
  render(
    <MonthOverview
      period={{ year: 2026, month: 11 }}
      onPeriodChange={vi.fn()}
      onOpenInvoice={onOpenInvoice}
      onOpenBills={onOpenBills}
    />,
  );
  return { onOpenInvoice, onOpenBills };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("MonthOverview", () => {
  it("mostra os 5 cartões com valor e a legenda soma o total", async () => {
    setup();
    const list = await screen.findByRole("list", { name: "Cartões" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent("Cartão 1");
    expect(items[0]).toHaveTextContent(/R\$\s100,00/);
    expect(items[0]).toHaveTextContent("aberta · vence 01/11");
    expect(items[1]).toHaveTextContent("fechada");
    expect(items[4]).toHaveTextContent(/R\$\s500,00/);

    expect(screen.getByText("sua parte no mês")).toBeInTheDocument();
    expect(
      screen.getByText("sua parte no mês").nextElementSibling,
    ).toHaveTextContent(/^R\$\s1\.000,00$/);
    const legend = screen.getByRole("list", { name: "Por origem" });
    const values = within(legend)
      .getAllByRole("listitem")
      .map((li) => li.lastElementChild?.textContent ?? "");
    expect(values).toEqual([
      expect.stringMatching(/R\$\s600,00/),
      expect.stringMatching(/R\$\s300,00/),
      expect.stringMatching(/R\$\s100,00/),
    ]);
  });

  it("põe ~ no total e na sobra quando estimado", async () => {
    setup({
      ...SUMMARY,
      estimated: true,
      income: { ...SUMMARY.income, estimated: true },
    });
    expect(
      (await screen.findByText("sua parte no mês")).nextElementSibling,
    ).toHaveTextContent(/^~R\$\s1\.000,00$/);
    expect(screen.getByText(/valor estimado/)).toBeInTheDocument();
    expect(screen.getByText(/^~R\$\s2\.000,00$/)).toBeInTheDocument();
  });

  it("sobra negativa aparece como Falta, com o valor sem sinal", async () => {
    setup({
      ...SUMMARY,
      income: { ...SUMMARY.income, leftover_cents: -15000 },
    });
    await screen.findByText("Falta");
    expect(screen.queryByText("Sobra")).toBeNull();
    expect(screen.getByText(/^R\$\s150,00$/)).toBeInTheDocument();
  });

  it("mostra Previsto e Sobra prevista quando recebido e previsto diferem", async () => {
    setup({
      ...SUMMARY,
      income: { ...SUMMARY.income, received_cents: 100000 },
    });
    expect(await screen.findByText("Previsto")).toBeInTheDocument();
    expect(screen.getByText("Sobra prevista")).toBeInTheDocument();
  });

  it("não mostra grupo com total nulo, mas mostra o que tem valor", async () => {
    setup({
      ...SUMMARY,
      income: {
        ...SUMMARY.income,
        groups: [
          { group_id: "g1", name: "Casa", total_cents: 500000 },
          { group_id: "g2", name: "Escondido", total_cents: null },
        ],
      },
    });
    expect(await screen.findByText("Entradas de Casa")).toBeInTheDocument();
    expect(screen.queryByText(/Escondido/)).toBeNull();
  });

  it("tocar no cartão e nas contas chama as funções", async () => {
    const { onOpenInvoice, onOpenBills } = setup();
    fireEvent.click(await screen.findByRole("button", { name: /Cartão 3/ }));
    expect(onOpenInvoice).toHaveBeenCalledWith("m3");
    expect(screen.getByText("2 de 4 pagas")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /2 de 4 pagas/ }));
    expect(onOpenBills).toHaveBeenCalledTimes(1);
  });

  it("mostra o que vence depois e abre a fatura certa", async () => {
    const item = { year: 2026, month: 12, due_date: "2026-12-01" };
    const { onOpenInvoice } = setup({
      ...SUMMARY,
      bought_later: [
        {
          ...item,
          payment_method_id: "m1",
          name: "Cartão Azul",
          count: 1,
          total_cents: 5000,
        },
        {
          ...item,
          payment_method_id: "m2",
          name: "Cartão Verde",
          count: 3,
          total_cents: 12000,
        },
      ],
    });
    const list = await screen.findByRole("list", {
      name: "Comprado neste mês, vence depois",
    });
    const items = within(list).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("1 gasto · vence 01/12");
    expect(items[0]).toHaveTextContent(/R\$\s50,00/);
    expect(items[1]).toHaveTextContent("3 gastos · vence 01/12");
    expect(items[1]).toHaveTextContent(/R\$\s120,00/);
    fireEvent.click(screen.getByRole("button", { name: /Cartão Verde/ }));
    expect(onOpenInvoice).toHaveBeenCalledWith("m2", { year: 2026, month: 12 });
  });

  it("esconde o que vence depois quando não há nada", async () => {
    setup();
    await screen.findByRole("list", { name: "Cartões" });
    expect(screen.queryByText("Comprado neste mês, vence depois")).toBeNull();
  });

  it("troca de mês e não mostra dados do mês anterior", async () => {
    const fn = mockApi({
      "/api/months/2026/11/summary": SUMMARY,
      "/api/months/2026/12/summary": ZERO,
    });
    function Harness() {
      const [period, setPeriod] = useState<Period>({ year: 2026, month: 11 });
      return (
        <MonthOverview
          period={period}
          onPeriodChange={setPeriod}
          onOpenInvoice={vi.fn()}
          onOpenBills={vi.fn()}
        />
      );
    }
    render(<Harness />);
    await screen.findByText("Cartão 1");
    fireEvent.click(screen.getByRole("button", { name: "Próximo mês" }));
    expect(screen.queryByText("Cartão 1")).toBeNull();
    expect(
      await screen.findByRole("heading", { name: "dezembro de 2026" }),
    ).toBeInTheDocument();
    await screen.findByText("Nenhuma entrada lançada neste mês");
    expect(fn.mock.calls.map(([p]) => p)).toContain(
      "/api/months/2026/12/summary",
    );
  });

  it("mostra o erro da API", async () => {
    mockApi({});
    render(
      <MonthOverview
        period={{ year: 2026, month: 11 }}
        onPeriodChange={vi.fn()}
        onOpenInvoice={vi.fn()}
        onOpenBills={vi.fn()}
      />,
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não encontrado",
    );
  });

  it("tudo zerado não quebra e mantém as contas tocáveis", async () => {
    const { onOpenBills } = setup(ZERO);
    expect(
      await screen.findByText("Nenhuma entrada lançada neste mês"),
    ).toBeInTheDocument();
    expect(screen.getByText("Nenhum cartão neste mês.")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /Nenhuma conta neste mês/ }),
    );
    expect(onOpenBills).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toMatch(/NaN|Infinity/);
  });
});
