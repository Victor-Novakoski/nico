import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

const GROUPS = [
  { id: "g1", name: "Casa", role: "dono" },
  { id: "g2", name: "Viagem", role: "membro" },
];

function groupDetail(id: string, name: string) {
  return {
    id,
    name,
    role: "dono",
    members: [
      { id: "p1", name: "Ana", role: "dono" },
      { id: "p2", name: "Bia", role: "membro" },
    ],
    my_privacy: { show_expenses: "grupo", show_income: false },
  };
}

const CASA = groupDetail("g1", "Casa");
const VIAGEM = groupDetail("g2", "Viagem");

const EQUAL = [
  { person_id: "p1", weight: 1 },
  { person_id: "p2", weight: 1 },
];

function patchBody(fn: ReturnType<typeof vi.fn>) {
  const call = fn.mock.calls.find(([, init]) => init?.method === "PATCH");
  return JSON.parse(call![1]!.body as string);
}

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
    if (key === "GET /api/groups")
      return Promise.resolve(jsonResponse(200, GROUPS));
    if (key === "GET /api/groups/g1")
      return Promise.resolve(jsonResponse(200, CASA));
    if (key === "GET /api/groups/g2")
      return Promise.resolve(jsonResponse(200, VIAGEM));
    if (key === "GET /api/payment-methods")
      return Promise.resolve(jsonResponse(200, METHODS));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

// O Checkbox do Radix, dentro de um formulário, usa ResizeObserver.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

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

  it.each([
    ["12,50", 1250],
    ["12.50", 1250],
    ["1.234", 123400],
    ["1.234,56", 123456],
  ])("lê o valor %s como %i centavos", async (text, cents) => {
    const fn = mockApi([purchase("a")], {
      "PATCH /api/purchases/a": () => jsonResponse(200, purchase("a")),
    });
    render(<Pending />);
    fireEvent.click(await screen.findByRole("button", { name: /Mercado/ }));
    fireEvent.change(screen.getByLabelText("Valor (R$)"), {
      target: { value: text },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(patchBody(fn)).toEqual({ total_cents: cents }));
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

  it("mais de 48 parcelas mostra o aviso sem chamar a API", async () => {
    const fn = mockApi();
    render(<Pending />);
    fireEvent.click(await screen.findByRole("button", { name: /Pão/ }));
    fireEvent.change(screen.getByLabelText("Parcelas"), {
      target: { value: "60" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Parcelas vão de 1 a 48.",
    );
    expect(fn.mock.calls.some(([, i]) => i?.method === "PATCH")).toBe(false);
  });

  it("mostra o nome do grupo na linha de detalhes", async () => {
    mockApi([purchase("a", { group_id: "g1", shares: EQUAL })]);
    render(<Pending personId="p1" />);
    expect(
      await screen.findByText(/20\/11\/2026 · Roxinho · 3x · Casa/),
    ).toBeInTheDocument();
  });

  it("muda para outro grupo e manda grupo e divisão", async () => {
    const fn = mockApi([purchase("a")], {
      "PATCH /api/purchases/a": () => jsonResponse(200, purchase("a")),
    });
    render(<Pending personId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: /Mercado/ }));
    fireEvent.change(await screen.findByLabelText("De quem é"), {
      target: { value: "g2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(patchBody(fn)).toEqual({ group_id: "g2", shares: EQUAL }),
    );
  });

  it("muda só a divisão e manda só shares", async () => {
    const fn = mockApi([purchase("a", { group_id: "g1", shares: EQUAL })], {
      "PATCH /api/purchases/a": () => jsonResponse(200, purchase("a")),
    });
    render(<Pending personId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: /Mercado/ }));
    fireEvent.click(await screen.findByLabelText("Mais partes para Ana"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(patchBody(fn)).toEqual({
        shares: [
          { person_id: "p1", weight: 2 },
          { person_id: "p2", weight: 1 },
        ],
      }),
    );
  });

  it("voltar para Só meu manda só group_id nulo", async () => {
    const fn = mockApi([purchase("a", { group_id: "g1", shares: EQUAL })], {
      "PATCH /api/purchases/a": () => jsonResponse(200, purchase("a")),
    });
    render(<Pending personId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: /Mercado/ }));
    fireEvent.change(await screen.findByLabelText("De quem é"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(patchBody(fn)).toEqual({ group_id: null }));
  });

  it("começa no grupo do gasto e não manda escopo se nada mudou", async () => {
    const fn = mockApi(
      [purchase("a", { group_id: "g1", shares: [...EQUAL].reverse() })],
      { "PATCH /api/purchases/a": () => jsonResponse(200, purchase("a")) },
    );
    render(<Pending personId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: /Mercado/ }));
    expect(await screen.findByLabelText("De quem é")).toHaveValue("g1");
    fireEvent.change(screen.getByLabelText("Descrição"), {
      target: { value: "Feira" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(patchBody(fn)).toEqual({ description: "Feira" }),
    );
  });

  it("gasto de outra pessoa abre só para leitura e manda só o status", async () => {
    const fn = mockApi(
      [
        purchase("a", {
          group_id: "g1",
          payment_method_id: "m9",
          created_by_person_id: "p2",
          shares: [
            { person_id: "p1", weight: 1 },
            { person_id: "p9", weight: 2 },
          ],
        }),
      ],
      {
        "PATCH /api/purchases/a": () =>
          jsonResponse(200, purchase("a", { status: "conferido" })),
      },
    );
    render(<Pending personId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: /Mercado/ }));
    expect(screen.queryByText(/—/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Descrição")).not.toBeInTheDocument();
    expect(screen.getByText("Bia")).toBeInTheDocument();
    expect(screen.getByText(/alguém que saiu do grupo/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    await waitFor(() => expect(patchBody(fn)).toEqual({ status: "conferido" }));
  });

  it("dono do meio edita o gasto do grupo, mas não muda de quem é", async () => {
    mockApi([purchase("a", { group_id: "g1", created_by_person_id: "p2" })]);
    render(<Pending personId="p1" />);
    expect(await screen.findByText(/· Casa/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Mercado/ }));
    expect(screen.getByLabelText("Descrição")).toBeInTheDocument();
    expect(screen.queryByLabelText("De quem é")).not.toBeInTheDocument();
  });

  it("falha ao carregar grupos não derruba a lista", async () => {
    mockApi([purchase("a")], {
      "GET /api/groups": () => jsonResponse(500, { detail: "Erro" }),
    });
    render(<Pending personId="p1" />);
    expect(await screen.findByText("Mercado")).toBeInTheDocument();
    expect(
      await screen.findByText(/Não deu para carregar/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Tentar de novo" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Mercado/ }));
    expect(screen.queryByLabelText("De quem é")).not.toBeInTheDocument();
  });
});
