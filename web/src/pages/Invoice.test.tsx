import "fake-indexeddb/auto";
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
  opening_date: "2026-11-05",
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
    if (path === "/api/payment-methods?include_archived=true")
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
    expect(screen.getByText("abriu").parentElement).toHaveTextContent("05/11");
    expect(screen.getByText("fecha").parentElement).toHaveTextContent("05/12");
    expect(screen.getByText("vence").parentElement).toHaveTextContent("12/12");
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
    expect(await screen.findByLabelText("Cartão")).toHaveValue("m3");
    await screen.findByTestId("invoice-total");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/payment-methods/m3/invoices/2026/10",
      expect.anything(),
    );
  });

  it("descarta a conferência que chega depois de trocar de mês", async () => {
    const fn = mockApi();
    const base = fn.getMockImplementation()!;
    let answer: (res: Response) => void = () => {};
    fn.mockImplementation((path: string) =>
      path.endsWith("/check")
        ? new Promise<Response>((resolve) => (answer = resolve))
        : base(path),
    );
    render(<Invoice />);
    fireEvent.change(
      await screen.findByLabelText("Arquivo da fatura (CSV ou OFX)"),
      { target: { files: [new File(["x"], "fatura.ofx")] } },
    );
    expect(screen.getByText("Conferindo…")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Próximo mês" }));
    await screen.findByText("Fatura de janeiro de 2027");
    answer(
      jsonResponse(200, {
        statement_total_cents: 0,
        invoice_total_cents: 0,
        matched: [],
        missing: [],
        extra: [],
        credits: [],
      }),
    );
    await new Promise((resolve) => setTimeout(resolve));

    expect(screen.queryByText("Arquivo do banco")).toBeNull();
    expect(screen.queryByText("Conferindo…")).toBeNull();
  });

  it("busca a fatura de novo depois de lançar uma linha", async () => {
    const fn = mockApi();
    const base = fn.getMockImplementation()!;
    fn.mockImplementation((path: string) => {
      if (path === "/api/purchases")
        return Promise.resolve(jsonResponse(201, { id: "c" }));
      if (path.endsWith("/check"))
        return Promise.resolve(
          jsonResponse(200, {
            statement_total_cents: 500,
            invoice_total_cents: 0,
            matched: [],
            missing: [
              {
                date: "2026-11-22",
                description: "Padaria",
                amount_cents: 500,
                installment_number: 1,
                installments: 1,
                purchase_date: "2026-11-22",
              },
            ],
            extra: [],
            credits: [],
          }),
        );
      return base(path);
    });
    const onPendingSaved = vi.fn();
    render(<Invoice onPendingSaved={onPendingSaved} />);
    fireEvent.change(
      await screen.findByLabelText("Arquivo da fatura (CSV ou OFX)"),
      { target: { files: [new File(["x"], "fatura.csv")] } },
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Lançar Padaria" }),
    );

    await vi.waitFor(() =>
      expect(
        paths(fn).filter((p) => p.endsWith("/invoices/current")),
      ).toHaveLength(2),
    );
    expect(
      screen.getByText("Lançado como pendente. Está na aba Conferir."),
    ).toBeInTheDocument();
    expect(onPendingSaved).toHaveBeenCalledTimes(1);
  });

  it("adiciona um gasto já com o cartão da tela, atualiza e abre a fatura em que entrou", async () => {
    const base = mockApi([CARD, { ...CARD, id: "m3", name: "Verdinho" }]);
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string, init?: RequestInit) => {
        if (path === "/api/purchases" && init?.method === "POST") {
          posts.push(JSON.parse(String(init.body)));
          return Promise.resolve(
            jsonResponse(201, {
              id: "novo",
              payment_method_id: "m3",
              installments: 1,
              installments_list: [
                {
                  number: 1,
                  amount_cents: 1800,
                  invoice: {
                    year: 2027,
                    month: 1,
                    closing_date: "2027-01-05",
                    due_date: "2027-01-12",
                  },
                },
              ],
            }),
          );
        }
        return base(path);
      }),
    );
    const onPurchaseChanged = vi.fn();
    render(<Invoice personId="p1" onPurchaseChanged={onPurchaseChanged} />);
    fireEvent.change(await screen.findByLabelText("Cartão"), {
      target: { value: "m3" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Adicionar gasto" }),
    );
    expect(await screen.findByLabelText("Meio de pagamento")).toHaveValue("m3");
    expect(screen.queryByRole("group", { name: "Tipo" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Valor (R$)"), {
      target: { value: "18" },
    });
    fireEvent.change(screen.getByLabelText("Descrição"), {
      target: { value: "padaria" },
    });
    const loads = () =>
      paths(base).filter(
        (p) => p === "/api/payment-methods/m3/invoices/current",
      ).length;
    const before = loads();
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    const link = await screen.findByRole("button", {
      name: "Entrou na fatura que vence em 12/01",
    });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      payment_method_id: "m3",
      total_cents: 1800,
      status: "conferido",
    });
    expect(onPurchaseChanged).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(loads()).toBe(before + 1));

    fireEvent.click(link);
    expect(
      await screen.findByText("Fatura de janeiro de 2027"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Valor (R$)")).toBeNull();
  });

  it("fatura de cartão arquivado abre, mas ele não recebe gasto", async () => {
    const old = { ...CARD, id: "m3", name: "Velhinho", archived: true };
    mockApi([CARD, old]);
    render(
      <Invoice target={{ cardId: "m3", period: { year: 2026, month: 12 } }} />,
    );
    expect(await screen.findByTestId("invoice-total")).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Velhinho (arquivado)" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Adicionar gasto" }));
    const select = await screen.findByLabelText("Meio de pagamento");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Escolha…", "Roxinho"]);
  });

  it("sem cartão pedido, abre o primeiro ativo", async () => {
    const old = { ...CARD, id: "m3", name: "Antigo", archived: true };
    mockApi([old, CARD]);
    render(<Invoice />);
    expect(await screen.findByLabelText("Cartão")).toHaveValue("m1");
  });
});
