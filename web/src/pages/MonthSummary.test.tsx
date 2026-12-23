import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MonthSummary } from "./MonthSummary";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const PEOPLE = [
  { id: "p1", name: "Ana" },
  { id: "p2", name: "Beto" },
];

const ALL = {
  total_cents: 20000,
  categories: [
    {
      id: "c1",
      name: "Mercado",
      total_cents: 12000,
      subcategories: [
        { id: "s1", name: "Feira", total_cents: 7000 },
        { id: "s2", name: "Padaria", total_cents: 5000 },
      ],
    },
    { id: "c2", name: "Lazer", total_cents: 5000, subcategories: [] },
  ],
  uncategorized_cents: 3000,
};

const ONLY_P2 = {
  total_cents: 4000,
  categories: [
    { id: "c2", name: "Lazer", total_cents: 4000, subcategories: [] },
  ],
  uncategorized_cents: 0,
};

function mockApi() {
  const fn = vi.fn((path: string) => {
    if (path === "/api/people")
      return Promise.resolve(jsonResponse(200, PEOPLE));
    if (path === "/api/months/2026/11/categories")
      return Promise.resolve(jsonResponse(200, ALL));
    if (path === "/api/months/2026/11/categories?person_id=p2")
      return Promise.resolve(jsonResponse(200, ONLY_P2));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function setToday(date: Date) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(date);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("MonthSummary", () => {
  it("mostra total e porcentagem por categoria, batendo com a API", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi();
    render(<MonthSummary />);

    expect(
      await screen.findByRole("heading", {
        name: "Gastos de novembro de 2026",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("total do mês").nextElementSibling,
    ).toHaveTextContent(/^R\$\s200,00$/);

    const list = screen.getByRole("list", { name: "Total por categoria" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("Mercado");
    expect(rows[0]).toHaveTextContent(/R\$\s120,00/);
    expect(rows[0]).toHaveTextContent("60%");
    expect(rows[1]).toHaveTextContent("Lazer");
    expect(rows[1]).toHaveTextContent("25%");
    expect(rows[2]).toHaveTextContent("Sem categoria");
    expect(rows[2]).toHaveTextContent(/R\$\s30,00/);
    expect(rows[2]).toHaveTextContent("15%");
  });

  it("abre as subcategorias ao tocar na categoria", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi();
    render(<MonthSummary />);

    const button = await screen.findByRole("button", { name: /Mercado/ });
    expect(screen.queryByText("Feira")).not.toBeInTheDocument();
    fireEvent.click(button);

    const subs = screen.getByRole("list", {
      name: "Subcategorias de Mercado",
    });
    const items = within(subs).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Feira");
    expect(items[0]).toHaveTextContent(/R\$\s70,00/);
    expect(items[0]).toHaveTextContent("35%");
    expect(items[1]).toHaveTextContent("Padaria");
  });

  it("filtrar por pessoa busca de novo com person_id", async () => {
    setToday(new Date(2026, 10, 15));
    const fn = mockApi();
    render(<MonthSummary />);

    await screen.findByText("Mercado", { exact: false });
    await screen.findByRole("option", { name: "Beto" });
    fireEvent.change(screen.getByLabelText("Pessoa"), {
      target: { value: "p2" },
    });

    expect(
      (await screen.findByText("total do mês")).nextElementSibling,
    ).toHaveTextContent(/^R\$\s40,00$/);
    expect(fn.mock.calls.map((c) => c[0])).toContain(
      "/api/months/2026/11/categories?person_id=p2",
    );
    expect(
      screen.queryByText("Mercado", { exact: false }),
    ).not.toBeInTheDocument();
  });
});
