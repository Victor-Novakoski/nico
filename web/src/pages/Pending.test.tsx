import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Pending } from "./Pending";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const METHODS = [
  {
    id: "m1",
    name: "Roxinho",
    owner_id: "p1",
    kind: "credito",
    closing_day: 5,
    due_day: 12,
    aliases: [],
  },
  {
    id: "m2",
    name: "Débito",
    owner_id: "p1",
    kind: "debito",
    closing_day: null,
    due_day: null,
    aliases: [],
  },
];

function purchase(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    payment_method_id: "m1",
    group_id: null,
    description: "Mercado",
    total_cents: 12000,
    purchase_date: "2026-11-20",
    installments: 3,
    status: "pendente",
    created_by_person_id: "p1",
    shares: [],
    installments_list: [],
    ...over,
  };
}

type Handler = (init: RequestInit) => Response;

function mockApi(
  items: unknown[] = [purchase("a"), purchase("b", { description: "Pão" })],
  extra: Record<string, Handler> = {},
) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (extra[key]) return Promise.resolve(extra[key](init));
    if (key === "GET /api/purchases?status=pendente")
      return Promise.resolve(jsonResponse(200, items));
    if (key === "GET /api/payment-methods")
      return Promise.resolve(jsonResponse(200, METHODS));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("Pending", () => {
  it("lista os pendentes com valor, data, meio e parcelas", async () => {
    mockApi();
    render(<Pending />);
    expect(await screen.findByText("Pão")).toBeInTheDocument();
    expect(screen.getAllByText(/R\$\s*120,00/)).toHaveLength(2);
    expect(screen.getAllByText(/20\/11\/2026 · Roxinho · 3x/)).toHaveLength(2);
  });

  it("mostra o estado vazio", async () => {
    mockApi([]);
    render(<Pending />);
    expect(await screen.findByText("Nada pra conferir.")).toBeInTheDocument();
  });

  it("mostra o erro da API", async () => {
    mockApi([], {
      "GET /api/purchases?status=pendente": () =>
        jsonResponse(500, { detail: "Deu ruim" }),
    });
    render(<Pending />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Deu ruim");
  });

  it("toque abre a edição com os campos preenchidos", async () => {
    mockApi();
    render(<Pending />);
    fireEvent.click(await screen.findByRole("button", { name: /Pão/ }));
    expect(screen.getByLabelText("Descrição")).toHaveValue("Pão");
    expect(screen.getByLabelText("Valor (R$)")).toHaveValue("120,00");
    expect(screen.getByLabelText("Parcelas")).toHaveValue(3);
  });

  it("Conferir envia PATCH com status e tira o item da lista", async () => {
    const fn = mockApi(undefined, {
      "PATCH /api/purchases/b": () =>
        jsonResponse(200, purchase("b", { status: "conferido" })),
    });
    const onCountChange = vi.fn();
    render(<Pending onCountChange={onCountChange} />);
    fireEvent.click(await screen.findByRole("button", { name: /Pão/ }));
    fireEvent.change(screen.getByLabelText("Valor (R$)"), {
      target: { value: "15,50" },
    });
    fireEvent.change(screen.getByLabelText("Meio de pagamento"), {
      target: { value: "m2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    await waitFor(() =>
      expect(screen.queryByText("Pão")).not.toBeInTheDocument(),
    );
    const call = fn.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(call![1]!.body as string)).toEqual({
      total_cents: 1550,
      payment_method_id: "m2",
      status: "conferido",
    });
    expect(screen.getByText("Mercado")).toBeInTheDocument();
    await waitFor(() =>
      expect(onCountChange.mock.calls.map(([n]) => n)).toEqual([2, 1]),
    );
  });

  it("Salvar edita sem conferir", async () => {
    const fn = mockApi(undefined, {
      "PATCH /api/purchases/a": () =>
        jsonResponse(200, purchase("a", { description: "Feira" })),
    });
    render(<Pending />);
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /Mercado/ }))[0],
    );
    fireEvent.change(screen.getByLabelText("Descrição"), {
      target: { value: "Feira" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Feira")).toBeInTheDocument();
    const call = fn.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(call![1]!.body as string)).toEqual({
      description: "Feira",
    });
  });

  it("recusa valor inválido sem chamar a API", async () => {
    const fn = mockApi();
    render(<Pending />);
    fireEvent.click(await screen.findByRole("button", { name: /Pão/ }));
    fireEvent.change(screen.getByLabelText("Valor (R$)"), {
      target: { value: "abc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Informe um valor válido.",
    );
    expect(fn.mock.calls.some(([, i]) => i?.method === "PATCH")).toBe(false);
  });
});
