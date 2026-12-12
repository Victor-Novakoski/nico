import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Bills } from "./Bills";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const METHODS = [
  {
    id: "m-card",
    name: "Cartão Roxo",
    owner_id: "p1",
    kind: "credito",
    closing_day: 5,
    due_day: 12,
    aliases: [],
  },
  {
    id: "m-deb",
    name: "Débito da casa",
    owner_id: "p1",
    kind: "debito",
    closing_day: null,
    due_day: null,
    aliases: [],
  },
];

function bill(over: Record<string, unknown>) {
  return {
    bill_id: "b1",
    name: "Internet",
    due_date: "2026-11-20",
    status: "a_pagar",
    amount_cents: 10000,
    estimated: false,
    installment_number: null,
    installment_total: null,
    payment_method_id: "m-deb",
    group_id: null,
    purchase_id: null,
    can_edit: true,
    ...over,
  };
}

type Call = { path: string; method: string; body: string | null };

function mockApi(
  responses: Record<string, unknown[] | ((n: number) => Response)>,
  mutate?: (call: Call) => Response,
) {
  const calls: Call[] = [];
  const counters: Record<string, number> = {};
  const fn = vi.fn((path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const call = {
      path,
      method,
      body: (init?.body as string | undefined) ?? null,
    };
    calls.push(call);
    if (path === "/api/payment-methods")
      return Promise.resolve(jsonResponse(200, METHODS));
    if (method !== "GET" && mutate) return Promise.resolve(mutate(call));
    if (method !== "GET") return Promise.resolve(jsonResponse(200, {}));
    const list = responses[path];
    if (list === undefined)
      return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
    const n = (counters[path] = (counters[path] ?? 0) + 1);
    if (typeof list === "function") return Promise.resolve(list(n));
    return Promise.resolve(
      jsonResponse(200, list[Math.min(n, list.length) - 1]),
    );
  });
  vi.stubGlobal("fetch", fn);
  return calls;
}

function setToday(date: Date) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(date);
}

const PERIOD = { year: 2026, month: 11 };
const PATH = "/api/bills/month/2026/11";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Bills", () => {
  it("marca conta de valor fixo direto, com PUT e amount_cents", async () => {
    setToday(new Date(2026, 10, 15));
    const calls = mockApi({
      [PATH]: [[bill({})], [bill({ status: "paga" })]],
    });
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Marcar Internet como paga",
      }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PUT")).toBe(true),
    );
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.path).toBe("/api/bills/b1/payments/2026/11");
    expect(JSON.parse(put.body!)).toEqual({ amount_cents: 10000 });
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Marcar Internet como paga" }),
      ).toBeChecked(),
    );
  });

  it("conta que varia pede o valor antes de enviar", async () => {
    setToday(new Date(2026, 10, 15));
    const calls = mockApi({
      [PATH]: [[bill({ name: "Luz", estimated: true, amount_cents: 15050 })]],
    });
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    expect(await screen.findAllByText(/~\s*R\$\s150,50/)).not.toHaveLength(0);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Marcar Luz como paga" }),
    );
    const input = await screen.findByLabelText("Valor pago");
    expect(input).toHaveValue("150,50");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);

    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "Marcar como paga" }));
    expect(await screen.findByText(/valor válido/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === "PUT")).toBe(false);

    fireEvent.change(input, { target: { value: "162,30" } });
    fireEvent.click(screen.getByRole("button", { name: "Marcar como paga" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PUT")).toBe(true),
    );
    const put = calls.find((c) => c.method === "PUT")!;
    expect(JSON.parse(put.body!)).toEqual({ amount_cents: 16230 });
  });

  it("valor a definir abre o painel vazio", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({
      [PATH]: [[bill({ name: "Água", estimated: true, amount_cents: null })]],
    });
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    expect(await screen.findByText("a definir")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Marcar Água como paga" }),
    );
    expect(await screen.findByLabelText("Valor pago")).toHaveValue("");
  });

  it("desmarcar chama DELETE", async () => {
    setToday(new Date(2026, 10, 15));
    const calls = mockApi({
      [PATH]: [[bill({ status: "paga" })], [bill({})]],
    });
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Marcar Internet como paga",
      }),
    );
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE")).toBe(true),
    );
    expect(calls.find((c) => c.method === "DELETE")!.path).toBe(
      "/api/bills/b1/payments/2026/11",
    );
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Marcar Internet como paga" }),
      ).not.toBeChecked(),
    );
  });

  it("pagas ficam em cima, ordenadas por vencimento, e vencidas ganham aviso", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({
      [PATH]: [
        [
          bill({ bill_id: "a", name: "Aluguel", due_date: "2026-11-25" }),
          bill({ bill_id: "b", name: "Gás", due_date: "2026-11-10" }),
          bill({
            bill_id: "c",
            name: "Escola",
            due_date: "2026-11-28",
            status: "paga",
          }),
          bill({
            bill_id: "d",
            name: "Curso",
            due_date: "2026-11-03",
            status: "paga",
          }),
        ],
      ],
    });
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    const list = await screen.findByRole("list", { name: "Contas do mês" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining("Curso"),
      expect.stringContaining("Escola"),
      expect.stringContaining("Gás"),
      expect.stringContaining("Aluguel"),
    ]);
    expect(items[2]).toHaveTextContent("venceu");
    expect(items[3]).not.toHaveTextContent("venceu");
    expect(items[0]).not.toHaveTextContent("venceu");
    expect(screen.getByTestId("timeline-today")).toBeInTheDocument();
    expect(screen.getAllByTestId("timeline-dot")).toHaveLength(4);
  });

  it("can_edit false desabilita a bolinha e explica", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({ [PATH]: [[bill({ can_edit: false })]] });
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    expect(
      await screen.findByRole("checkbox", {
        name: "Marcar Internet como paga",
      }),
    ).toBeDisabled();
    expect(
      screen.getByText("Só quem cadastrou ou o dono do meio marca."),
    ).toBeInTheDocument();
  });

  it("mostra texto de fatura para crédito e nada para meio desconhecido", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({
      [PATH]: [
        [
          bill({
            bill_id: "a",
            name: "Streaming",
            payment_method_id: "m-card",
            due_date: "2026-11-20",
          }),
          bill({
            bill_id: "b",
            name: "Seguro",
            payment_method_id: "m-card",
            status: "paga",
            due_date: "2026-11-02",
          }),
          bill({
            bill_id: "c",
            name: "Clube",
            payment_method_id: "m-outra-pessoa",
          }),
        ],
      ],
    });
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    expect(
      await screen.findByText("vai para a fatura do Cartão Roxo"),
    ).toBeInTheDocument();
    expect(screen.getByText("na fatura do Cartão Roxo")).toBeInTheDocument();
    expect(screen.getAllByText(/fatura do/)).toHaveLength(2);
  });

  it("mostra parcelas e o rodapé com o que falta pagar", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({
      [PATH]: [
        [
          bill({
            bill_id: "a",
            name: "Carro",
            amount_cents: 80000,
            installment_number: 18,
            installment_total: 48,
          }),
          bill({
            bill_id: "b",
            name: "Luz",
            amount_cents: 20000,
            estimated: true,
          }),
          bill({
            bill_id: "c",
            name: "Paga",
            amount_cents: 99900,
            status: "paga",
          }),
        ],
      ],
    });
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    expect(await screen.findByText("18 de 48")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "18",
    );
    expect(screen.getByText("Falta pagar")).toBeInTheDocument();
    expect(screen.getByText(/^~R\$\s1\.000,00$/)).toBeInTheDocument();
  });

  it("mostra mensagem de mês vazio", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({ [PATH]: [[]] });
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    expect(
      await screen.findByText(
        "Nenhuma conta neste mês. Cadastre em Mais › Contas fixas.",
      ),
    ).toBeInTheDocument();
  });

  it("troca de mês chama onPeriodChange e não mostra dados do mês anterior", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({ [PATH]: [[bill({})]], "/api/bills/month/2026/12": [[]] });
    const onChange = vi.fn();
    const { rerender } = render(
      <Bills period={PERIOD} onPeriodChange={onChange} />,
    );
    await screen.findByText("Internet");
    fireEvent.click(screen.getByRole("button", { name: "Próximo mês" }));
    expect(onChange).toHaveBeenCalledWith({ year: 2026, month: 12 });
    rerender(
      <Bills period={{ year: 2026, month: 12 }} onPeriodChange={onChange} />,
    );
    expect(screen.queryByText("Internet")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { name: "dezembro de 2026" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/Nenhuma conta neste mês/),
    ).toBeInTheDocument();
  });

  it("mostra o erro da API ao marcar e volta ao estado real", async () => {
    setToday(new Date(2026, 10, 15));
    mockApi({ [PATH]: [[bill({})]] }, () =>
      jsonResponse(403, { detail: "Sem permissão para marcar." }),
    );
    render(<Bills period={PERIOD} onPeriodChange={() => {}} />);
    const box = await screen.findByRole("checkbox", {
      name: "Marcar Internet como paga",
    });
    fireEvent.click(box);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Sem permissão para marcar.",
    );
    await waitFor(() =>
      expect(
        screen.getByRole("checkbox", { name: "Marcar Internet como paga" }),
      ).not.toBeChecked(),
    );
  });
});
