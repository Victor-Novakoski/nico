import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { InvoiceCheck } from "./InvoiceCheck";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const SINGLE = {
  date: "2026-11-20",
  description: "Padaria",
  amount_cents: 1500,
  installment_number: 1,
  installments: 1,
  purchase_date: "2026-11-20",
};
const PARCEL = {
  date: "2026-09-10",
  description: "Loja",
  amount_cents: 4000,
  installment_number: 3,
  installments: 10,
  purchase_date: "2026-12-04",
};

const EMPTY = {
  statement_total_cents: 5000,
  invoice_total_cents: 5000,
  matched: [],
  missing: [],
  extra: [],
  credits: [],
};

const FULL = {
  statement_total_cents: 12345,
  invoice_total_cents: 12000,
  matched: [
    {
      line: { ...SINGLE, description: "MERCADO" },
      purchase_id: "a",
      description: "Mercado",
      amount_cents: 1500,
      exact: true,
    },
    {
      line: { ...PARCEL, description: "CURSO", amount_cents: 3334 },
      purchase_id: "b",
      description: "Curso",
      amount_cents: 3333,
      exact: false,
    },
  ],
  missing: [SINGLE, PARCEL],
  extra: [
    {
      purchase_id: "c",
      description: "Feira",
      purchase_date: "2026-12-01",
      amount_cents: 700,
      installment_number: 1,
      installments: 1,
    },
  ],
  credits: [{ ...SINGLE, description: "Pagamento", amount_cents: 9000 }],
};

// Cada conferência consome um resultado; o último se repete.
function mockApi(checks: Response[], purchases: Response[] = []) {
  let c = 0;
  let p = 0;
  const fn = vi.fn((path: string, init?: RequestInit) => {
    if (path.endsWith("/check"))
      return Promise.resolve(checks[Math.min(c++, checks.length - 1)].clone());
    if (path === "/api/purchases" && init?.method === "POST")
      return Promise.resolve(
        purchases[p++] ?? jsonResponse(201, { id: "novo" }),
      );
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function bodies(fn: ReturnType<typeof mockApi>) {
  return fn.mock.calls
    .filter(([path]) => path === "/api/purchases")
    .map(([, init]) => JSON.parse(init?.body as string));
}

function checks(fn: ReturnType<typeof mockApi>) {
  return fn.mock.calls.filter(([path]) => path.endsWith("/check"));
}

const FILE = new File(["data;descricao;valor"], "fatura.csv");

function setup(onLaunched = vi.fn()) {
  render(
    <InvoiceCheck cardId="m1" year={2026} month={12} onLaunched={onLaunched} />,
  );
  return onLaunched;
}

function pick() {
  fireEvent.change(screen.getByLabelText("Arquivo da fatura (CSV ou OFX)"), {
    target: { files: [FILE] },
  });
}

const launchButton = (name: string) =>
  screen.findByRole("button", { name: `Lançar ${name}` });

afterEach(() => vi.unstubAllGlobals());

describe("InvoiceCheck", () => {
  it("sem arquivo, mostra só o campo e não chama a API", () => {
    const fn = mockApi([jsonResponse(200, EMPTY)]);
    setup();
    expect(
      screen.getByText("O arquivo é lido e descartado; nada fica guardado."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Arquivo do banco")).toBeNull();
    expect(fn).not.toHaveBeenCalled();
  });

  it("mostra o resultado completo", async () => {
    const fn = mockApi([jsonResponse(200, FULL)]);
    setup();
    pick();

    const missing = await screen.findByRole("region", {
      name: "Faltam no Nico",
    });
    expect(missing).toHaveTextContent("Padaria");
    expect(missing).toHaveTextContent("10/09 · parcela 3/10");
    expect(within(missing).getAllByRole("button")).toHaveLength(2);

    expect(screen.getByText(/R\$\s*123,45/)).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*120,00/)).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*3,45/)).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Só no Nico" }),
    ).toHaveTextContent("Feira");
    const matched = screen.getByRole("region", { name: "Batem" });
    expect(matched).toHaveTextContent("Batem: 2");
    expect(matched).toHaveTextContent(/Curso.*no Nico está R\$\s*33,33/);
    expect(matched).not.toHaveTextContent("Mercado");
    expect(
      screen.getByRole("region", { name: "Pagamentos e estornos" }),
    ).toHaveTextContent("Pagamento");
    expect(screen.queryByText(/Todas as compras/)).toBeNull();

    const [path, init] = fn.mock.calls[0];
    expect(path).toBe("/api/payment-methods/m1/invoices/2026/12/check");
    expect((init?.body as FormData).get("file")).toBeInstanceOf(File);
  });

  it("diz quando tudo bate", async () => {
    mockApi([jsonResponse(200, EMPTY)]);
    setup();
    pick();
    expect(
      await screen.findByText(
        "Todas as compras do arquivo batem com a fatura do Nico.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Faltam no Nico" })).toBeNull();
  });

  it("lança uma compra simples como pendente e confere de novo", async () => {
    const fn = mockApi([
      jsonResponse(200, { ...EMPTY, missing: [SINGLE] }),
      jsonResponse(200, EMPTY),
    ]);
    const onLaunched = setup();
    pick();
    fireEvent.click(await launchButton("Padaria"));

    expect(await screen.findByText(/Todas as compras/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("aba Conferir");
    expect(onLaunched).toHaveBeenCalledOnce();
    expect(checks(fn)).toHaveLength(2);
    expect(bodies(fn)).toEqual([
      {
        id: expect.any(String),
        payment_method_id: "m1",
        description: "Padaria",
        total_cents: 1500,
        purchase_date: "2026-11-20",
        installments: 1,
        status: "pendente",
      },
    ]);
  });

  it.each([3, 1])("lança a parcelada a partir da parcela %i", async (n) => {
    const line = { ...PARCEL, installment_number: n };
    const fn = mockApi([jsonResponse(200, { ...EMPTY, missing: [line] })]);
    setup();
    pick();
    fireEvent.click(await launchButton("Loja"));

    await vi.waitFor(() => expect(checks(fn)).toHaveLength(2));
    expect(bodies(fn)[0]).toMatchObject({
      total_cents: 4000,
      purchase_date: "2026-12-04",
      installments: 10,
      first_installment: n,
      amount_is: "parcela",
    });
  });

  it("não duplica com dois toques", async () => {
    const fn = mockApi([jsonResponse(200, { ...EMPTY, missing: [SINGLE] })]);
    setup();
    pick();
    const button = await launchButton("Padaria");
    fireEvent.click(button);
    fireEvent.click(button);

    await vi.waitFor(() => expect(checks(fn)).toHaveLength(2));
    expect(bodies(fn)).toHaveLength(1);
  });

  it("repete o mesmo id depois de uma falha ao lançar", async () => {
    const fn = mockApi(
      [jsonResponse(200, { ...EMPTY, missing: [SINGLE] })],
      [jsonResponse(500, {})],
    );
    const onLaunched = setup();
    pick();
    fireEvent.click(await launchButton("Padaria"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(onLaunched).not.toHaveBeenCalled();

    fireEvent.click(await launchButton("Padaria"));
    await vi.waitFor(() => expect(onLaunched).toHaveBeenCalled());
    const [first, second] = bodies(fn);
    expect(second.id).toBe(first.id);
  });

  it("dá ids diferentes a duas compras iguais", async () => {
    const fn = mockApi([
      jsonResponse(200, { ...EMPTY, missing: [SINGLE, SINGLE] }),
      jsonResponse(200, { ...EMPTY, missing: [SINGLE] }),
      jsonResponse(200, EMPTY),
    ]);
    setup();
    pick();
    await screen.findByRole("region", { name: "Faltam no Nico" });
    fireEvent.click(
      screen.getAllByRole("button", { name: "Lançar Padaria" })[0],
    );
    await vi.waitFor(() => {
      const buttons = screen.getAllByRole("button");
      expect(buttons).toHaveLength(1);
      expect(buttons[0]).toBeEnabled();
    });
    fireEvent.click(await launchButton("Padaria"));

    expect(await screen.findByText(/Todas as compras/)).toBeInTheDocument();
    const [first, second] = bodies(fn);
    expect(second.id).not.toBe(first.id);
  });

  it("mostra o erro 422 da API", async () => {
    mockApi([jsonResponse(422, { detail: "Formato não reconhecido." })]);
    setup();
    pick();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Formato não reconhecido.",
    );
    expect(screen.queryByText("Arquivo do banco")).toBeNull();
    expect(screen.queryByText("Conferindo…")).toBeNull();
  });
});
