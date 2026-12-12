import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Invoice } from "./Invoice";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const PEOPLE = [
  { id: "p1", name: "Ana" },
  { id: "p2", name: "Beto" },
];

const CARD = {
  id: "m1",
  name: "Roxinho",
  owner_id: "p2",
  kind: "credito",
  closing_day: 5,
  due_day: 12,
  aliases: [],
};
const DEBIT = { ...CARD, id: "m2", name: "Conta", kind: "debito" };

const INVOICE = {
  payment_method_id: "m1",
  year: 2026,
  month: 12,
  closing_date: "2026-12-05",
  due_date: "2026-12-12",
  exists: true,
  total_cents: 30000,
  per_person: { p1: 10000, p2: 20000 },
  pending_count: 2,
  items: [
    {
      purchase_id: "a",
      description: "Mercado",
      purchase_date: "2026-11-20",
      installment_number: 2,
      installments: 3,
      amount_cents: 20000,
      status: "conferido",
      shares: { p2: 20000 },
    },
    {
      purchase_id: "b",
      description: "Pão",
      purchase_date: "2026-11-21",
      installment_number: 1,
      installments: 1,
      amount_cents: 10000,
      status: "pendente",
      shares: { p1: 10000 },
    },
  ],
};

function mockApi(
  methods: unknown[] = [CARD, DEBIT],
  invoice: unknown = INVOICE,
) {
  const fn = vi.fn((path: string) => {
    if (path === "/api/payment-methods")
      return Promise.resolve(jsonResponse(200, methods));
    if (path === "/api/people")
      return Promise.resolve(jsonResponse(200, PEOPLE));
    const dated = path.match(/\/invoices\/(\d+)\/(\d+)$/);
    if (dated)
      return Promise.resolve(
        jsonResponse(200, {
          ...(invoice as object),
          year: Number(dated[1]),
          month: Number(dated[2]),
        }),
      );
    if (path.endsWith("/invoices/current"))
      return Promise.resolve(jsonResponse(200, invoice));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function paths(fn: ReturnType<typeof mockApi>) {
  return fn.mock.calls.map(([p]) => p);
}

afterEach(() => vi.unstubAllGlobals());

describe("Invoice", () => {
  it("mostra total e totais por pessoa que batem", async () => {
    mockApi();
    render(<Invoice />);
    expect(await screen.findByTestId("invoice-total")).toHaveTextContent(
      /R\$\s*300,00/,
    );
    expect(screen.getByText("Fatura de dezembro de 2026")).toBeInTheDocument();
    expect(screen.getByText(/Fecha em 05\/12 · vence em 12\/12/)).toBeVisible();
    expect(screen.getByTestId("person-total-p1")).toHaveTextContent(
      /R\$\s*100,00/,
    );
    expect(screen.getByTestId("person-total-p2")).toHaveTextContent(
      /R\$\s*200,00/,
    );
    expect(screen.getByText("Ana")).toBeInTheDocument();
    expect(screen.getByText("Beto")).toBeInTheDocument();
  });

  it("mostra parcela n/N e o aviso de pendentes", async () => {
    mockApi();
    render(<Invoice />);
    expect(await screen.findByText(/parcela 2\/3/)).toBeInTheDocument();
    expect(screen.queryByText(/parcela 1\/1/)).toBeNull();
    expect(
      screen.getByText("2 lançamentos ainda pra conferir"),
    ).toBeInTheDocument();
  });

  it("lista só cartões de crédito no seletor", async () => {
    mockApi();
    render(<Invoice />);
    const select = await screen.findByLabelText("Cartão");
    const options = within(select).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Roxinho"]);
  });

  it("avisa quando não há cartão de crédito", async () => {
    mockApi([DEBIT]);
    render(<Invoice />);
    expect(
      await screen.findByText(
        "Cadastre um cartão de crédito em Mais › Meios de pagamento.",
      ),
    ).toBeInTheDocument();
  });

  it("troca de mês chamando getInvoice, de dezembro para janeiro", async () => {
    const fn = mockApi();
    render(<Invoice />);
    await screen.findByTestId("invoice-total");
    expect(paths(fn)).toContain("/api/payment-methods/m1/invoices/current");

    fireEvent.click(screen.getByRole("button", { name: "Próximo mês" }));
    await vi.waitFor(() =>
      expect(paths(fn)).toContain("/api/payment-methods/m1/invoices/2027/1"),
    );

    expect(await screen.findByText("Fatura de janeiro de 2027")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
    await vi.waitFor(() =>
      expect(paths(fn)).toContain("/api/payment-methods/m1/invoices/2026/12"),
    );
    expect(await screen.findByText("Fatura de dezembro de 2026")).toBeVisible();
  });

  it("mostra aviso quando a fatura não existe e não tem itens", async () => {
    mockApi([CARD], {
      ...INVOICE,
      exists: false,
      total_cents: 0,
      per_person: {},
      pending_count: 0,
      items: [],
    });
    render(<Invoice />);
    expect(
      await screen.findByText("Nada nesta fatura ainda."),
    ).toBeInTheDocument();
  });

  it("abre no cartão e no mês pedidos", async () => {
    const fetchMock = mockApi([CARD, { ...CARD, id: "m3", name: "Verdinho" }]);
    render(
      <Invoice target={{ cardId: "m3", period: { year: 2026, month: 10 } }} />,
    );
    expect(
      await screen.findByRole("heading", { name: "Fatura de outubro de 2026" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Cartão")).toHaveValue("m3");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/payment-methods/m3/invoices/2026/10",
      expect.anything(),
    );
  });
});
