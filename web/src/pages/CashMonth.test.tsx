import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { CashMonth } from "./CashMonth";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const PEOPLE = [
  { id: "p1", name: "Ana" },
  { id: "p2", name: "Beto" },
];

const METHODS = [
  {
    id: "m1",
    name: "Débito da casa",
    owner_id: "p1",
    kind: "debito",
    closing_day: null,
    due_day: null,
    aliases: [],
  },
];

const NOVEMBER = {
  year: 2026,
  month: 11,
  total_cents: 15000,
  per_person: { p1: 9000, p2: 6000 },
  pending_count: 1,
  items: [
    {
      purchase_id: "c1",
      description: "Pão",
      purchase_date: "2026-11-05",
      amount_cents: 9000,
      status: "pendente",
      payment_method_id: "m1",
      shares: { p1: 9000 },
    },
    {
      purchase_id: "c2",
      description: "Feira",
      purchase_date: "2026-11-20",
      amount_cents: 6000,
      status: "conferido",
      payment_method_id: "m1",
      shares: { p2: 6000 },
    },
  ],
};

const EMPTY_MONTH = {
  year: 2027,
  month: 1,
  total_cents: 0,
  per_person: {},
  pending_count: 0,
  items: [],
};

function mockApi(cashByPath: Record<string, unknown> = {}) {
  const fn = vi.fn((path: string) => {
    if (path === "/api/people")
      return Promise.resolve(jsonResponse(200, PEOPLE));
    if (path === "/api/payment-methods?include_archived=true")
      return Promise.resolve(jsonResponse(200, METHODS));
    if (path in cashByPath)
      return Promise.resolve(jsonResponse(200, cashByPath[path]));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function setToday(date: Date) {
  // Só a data é simulada; timers continuam reais para o testing-library.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(date);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("CashMonth", () => {
  it("mostra o total, o total por pessoa e os itens, batendo com a API", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({ "/api/months/2026/11/cash": NOVEMBER });
    render(<CashMonth />);

    expect(
      await screen.findByRole("heading", {
        name: "Gastos de novembro de 2026",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("total à vista").nextElementSibling,
    ).toHaveTextContent(/^R\$\s150,00$/);

    const perPerson = screen.getByRole("list", { name: "Total por pessoa" });
    const rows = within(perPerson).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Ana");
    expect(rows[0]).toHaveTextContent(/R\$\s90,00/);
    expect(rows[1]).toHaveTextContent("Beto");
    expect(rows[1]).toHaveTextContent(/R\$\s60,00/);

    const list = screen.getByRole("list", { name: "Gastos à vista" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Pão");
    expect(items[0]).toHaveTextContent("05/11 · Débito da casa");
    expect(items[0]).toHaveTextContent(/R\$\s90,00/);
    expect(items[1]).toHaveTextContent("Feira");
  });

  it("avisa quantos lançamentos ainda estão pra conferir", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({ "/api/months/2026/11/cash": NOVEMBER });
    render(<CashMonth />);

    expect(
      await screen.findByText("1 lançamento ainda pra conferir"),
    ).toBeInTheDocument();
  });

  it("mostra mensagem quando não há gastos no mês", async () => {
    setToday(new Date(2027, 0, 10));
    mockApi({ "/api/months/2027/1/cash": EMPTY_MONTH });
    render(<CashMonth />);

    expect(
      await screen.findByText("Nenhum gasto à vista neste mês."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/ainda pra conferir/)).toBeNull();
  });

  it("de dezembro, avançar vai para janeiro do ano seguinte", async () => {
    setToday(new Date(2026, 11, 10));
    const fn = mockApi({
      "/api/months/2026/12/cash": { ...NOVEMBER, year: 2026, month: 12 },
      "/api/months/2027/1/cash": EMPTY_MONTH,
    });
    render(<CashMonth />);
    await screen.findByRole("heading", { name: "Gastos de dezembro de 2026" });

    fireEvent.click(screen.getByRole("button", { name: "Próximo mês" }));

    expect(
      await screen.findByRole("heading", { name: "Gastos de janeiro de 2027" }),
    ).toBeInTheDocument();
    const cashCalls = fn.mock.calls
      .map(([path]) => path)
      .filter((path) => path.startsWith("/api/months/"));
    expect(cashCalls).toContain("/api/months/2027/1/cash");
    expect(cashCalls).not.toContain("/api/months/2027/0/cash");
  });

  it("voltar um mês de janeiro vai para dezembro do ano anterior", async () => {
    setToday(new Date(2027, 0, 10));
    const fn = mockApi({
      "/api/months/2027/1/cash": EMPTY_MONTH,
      "/api/months/2026/12/cash": { ...NOVEMBER, year: 2026, month: 12 },
    });
    render(<CashMonth />);
    await screen.findByText("Nenhum gasto à vista neste mês.");

    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));

    expect(
      await screen.findByRole("heading", {
        name: "Gastos de dezembro de 2026",
      }),
    ).toBeInTheDocument();
    const paths = fn.mock.calls.map(([path]) => path);
    expect(paths).toContain("/api/months/2026/12/cash");
  });

  it("adiciona um gasto só com meios à vista e busca o mês de novo", async () => {
    setToday(new Date(2026, 10, 15));
    const base = mockApi({ "/api/months/2026/11/cash": NOVEMBER });
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string, init?: RequestInit) => {
        if (path === "/api/payment-methods?include_archived=true")
          return Promise.resolve(
            jsonResponse(200, [
              ...METHODS,
              { ...METHODS[0], id: "m9", name: "Azul", kind: "credito" },
            ]),
          );
        if (path === "/api/purchases" && init?.method === "POST") {
          posts.push(JSON.parse(String(init.body)));
          return Promise.resolve(
            jsonResponse(201, { id: "novo", installments_list: [] }),
          );
        }
        return base(path);
      }),
    );
    const onPurchaseChanged = vi.fn();
    render(<CashMonth personId="p1" onPurchaseChanged={onPurchaseChanged} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Adicionar gasto" }),
    );
    expect(await screen.findByLabelText("Meio de pagamento")).toHaveValue("m1");
    expect(screen.queryByRole("option", { name: "Azul" })).toBeNull();
    expect(screen.getByLabelText("Data")).toHaveValue("2026-11-15");
    fireEvent.change(screen.getByLabelText("Valor (R$)"), {
      target: { value: "7,50" },
    });
    fireEvent.change(screen.getByLabelText("Descrição"), {
      target: { value: "café" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Salvar como pendente" }),
    );
    await waitFor(() => expect(onPurchaseChanged).toHaveBeenCalledOnce());
    expect(posts[0]).toMatchObject({
      payment_method_id: "m1",
      total_cents: 750,
      status: "pendente",
    });
    await waitFor(() =>
      expect(
        base.mock.calls.filter(([p]) => p === "/api/months/2026/11/cash"),
      ).toHaveLength(2),
    );
  });
});
