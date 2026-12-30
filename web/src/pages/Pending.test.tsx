import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
    if (key === "GET /api/incomes?status=pendente")
      return Promise.resolve(jsonResponse(200, []));
    if (key === "GET /api/groups")
      return Promise.resolve(jsonResponse(200, GROUPS));
    if (key === "GET /api/groups/g1")
      return Promise.resolve(jsonResponse(200, CASA));
    if (key === "GET /api/groups/g2")
      return Promise.resolve(jsonResponse(200, VIAGEM));
    if (key === "GET /api/payment-methods?include_archived=true")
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
    expect(screen.getAllByText(/Roxinho · 20\/11\/2026 · 3x/)).toHaveLength(2);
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

  it("gasto em meio arquivado mostra o nome e pode ser editado", async () => {
    const old = { ...METHODS[0], id: "m9", name: "Velhinho", archived: true };
    const gone = { ...old, id: "m8", name: "Antigo" };
    const item = purchase("b", {
      description: "Pão",
      payment_method_id: "m9",
      // De outra pessoa: só o dono do meio poderia editar.
      created_by_person_id: "p2",
    });
    const fn = mockApi([item], {
      "GET /api/payment-methods?include_archived=true": () =>
        jsonResponse(200, [...METHODS, old, gone]),
      "PATCH /api/purchases/b": () => jsonResponse(200, item),
    });
    render(<Pending personId="p1" />);
    expect(await screen.findByText(/Velhinho ·/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ajustar Pão" }));
    const select = screen.getByLabelText("Meio de pagamento");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Roxinho", "Débito", "Velhinho (arquivado)"]);
    fireEvent.change(screen.getByLabelText("Valor (R$)"), {
      target: { value: "15,50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    await waitFor(() =>
      expect(screen.queryByText("Pão")).not.toBeInTheDocument(),
    );
    expect(patchBody(fn)).toEqual({ total_cents: 1550, status: "conferido" });
  });

  it("Apagar gasto confirma, apaga e atualiza a contagem", async () => {
    const fn = mockApi(undefined, {
      "DELETE /api/purchases/b": () => new Response(null, { status: 204 }),
    });
    const onCountChange = vi.fn();
    render(<Pending onCountChange={onCountChange} />);
    fireEvent.click(await screen.findByRole("button", { name: /Pão/ }));
    fireEvent.click(screen.getByRole("button", { name: "Apagar gasto" }));
    const deletes = () =>
      fn.mock.calls.filter(([, init]) => init?.method === "DELETE");
    expect(deletes()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Sim, apagar" }));
    await waitFor(() =>
      expect(screen.queryByText("Pão")).not.toBeInTheDocument(),
    );
    expect(deletes()).toHaveLength(1);
    expect(screen.getByText("Mercado")).toBeInTheDocument();
    await waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith(1));
  });

  it("Está certo confere direto da lista, mandando só o status", async () => {
    const fn = mockApi(undefined, {
      "PATCH /api/purchases/b": () =>
        jsonResponse(200, purchase("b", { status: "conferido" })),
    });
    render(<Pending />);
    await screen.findByText("Pão");
    fireEvent.click(
      screen.getByRole("button", { name: "Está certo", description: "Pão" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Pão")).not.toBeInTheDocument(),
    );
    expect(patchBody(fn)).toEqual({ status: "conferido" });
    expect(screen.getByText("Mercado")).toBeInTheDocument();
  });

  it("erro no Está certo aparece no cartão e o gasto continua na lista", async () => {
    mockApi(undefined, {
      "PATCH /api/purchases/b": () => jsonResponse(500, { detail: "Deu ruim" }),
    });
    render(<Pending />);
    await screen.findByText("Pão");
    fireEvent.click(
      screen.getByRole("button", { name: "Está certo", description: "Pão" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Deu ruim");
    expect(alert.closest("li")).toHaveTextContent("Pão");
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
      await screen.findByText(/Roxinho · 20\/11\/2026 · 3x · Casa/),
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

describe("Pending: categoria", () => {
  const category = (id: string, name: string, group_id: string | null) => ({
    id,
    name,
    parent_id: null,
    group_id,
    children: [],
  });
  const CATEGORIES = [
    category("k1", "Estudo", null),
    category("k2", "Feira", "g1"),
    category("k3", "Limpeza", "g1"),
    category("k4", "Passeio", "g2"),
  ];
  const item = purchase("a", {
    group_id: "g1",
    shares: EQUAL,
    category_id: "k2",
  });

  async function openItem(
    categories: () => Response = () => jsonResponse(200, CATEGORIES),
  ) {
    const fn = mockApi([item], {
      "GET /api/categories": categories,
      "PATCH /api/purchases/a": () => jsonResponse(200, item),
    });
    render(<Pending personId="p1" />);
    fireEvent.click(await screen.findByRole("button", { name: /Mercado/ }));
    await screen.findByLabelText("De quem é");
    return fn;
  }

  const select = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
  const options = () =>
    [...(screen.getByLabelText("Categoria") as HTMLSelectElement).options].map(
      (o) => o.text,
    );

  it("mostra só as categorias do grupo e troca a escolhida", async () => {
    const fn = await openItem();
    await screen.findByLabelText("Categoria");
    expect(options()).toEqual(["Sem categoria", "Feira", "Limpeza"]);
    select("Categoria", "k3");
    save();
    await waitFor(() => expect(patchBody(fn)).toEqual({ category_id: "k3" }));
  });

  it("mudar o grupo manda category_id nulo", async () => {
    const fn = await openItem();
    await screen.findByLabelText("Categoria");
    select("De quem é", "g2");
    expect(options()).toEqual(["Sem categoria", "Passeio"]);
    expect(screen.getByLabelText("Categoria")).toHaveValue("");
    save();
    await waitFor(() =>
      expect(patchBody(fn)).toEqual({
        group_id: "g2",
        shares: EQUAL,
        category_id: null,
      }),
    );
  });

  it("mudar o grupo e escolher manda a categoria nova", async () => {
    const fn = await openItem();
    await screen.findByLabelText("Categoria");
    select("De quem é", "");
    select("Categoria", "k1");
    save();
    await waitFor(() =>
      expect(patchBody(fn)).toEqual({ group_id: null, category_id: "k1" }),
    );
  });

  it("voltar ao grupo original recupera a categoria salva", async () => {
    const fn = await openItem();
    await screen.findByLabelText("Categoria");
    select("De quem é", "g2");
    select("Categoria", "k4");
    select("De quem é", "g1");
    expect(screen.getByLabelText("Categoria")).toHaveValue("k2");
    select("Descrição", "Sacolão");
    save();
    await waitFor(() =>
      expect(patchBody(fn)).toEqual({ description: "Sacolão" }),
    );
  });

  it("sem carregar as categorias, mudar o grupo ainda tira a antiga", async () => {
    const fn = await openItem(() => jsonResponse(500, { detail: "Erro" }));
    expect(screen.queryByLabelText("Categoria")).toBeNull();
    select("De quem é", "");
    save();
    await waitFor(() =>
      expect(patchBody(fn)).toEqual({ group_id: null, category_id: null }),
    );
  });
});

describe("Pending: compra em andamento", () => {
  const invoice = (year: number, month: number) => ({
    year,
    month,
    closing_date: `${year}-01-05`,
    due_date: `${year}-01-12`,
  });
  const ongoing = (over: Record<string, unknown> = {}) =>
    purchase("a", {
      total_cents: 40000,
      installments: 10,
      first_installment: 3,
      installments_list: [
        { number: 3, amount_cents: 5000, invoice: invoice(2026, 12) },
        { number: 10, amount_cents: 5000, invoice: invoice(2027, 7) },
      ],
      ...over,
    });
  const invoices = /Parcela 3 na fatura de .*2026; parcela 10 na de .*2027\./i;

  async function openOngoing(over: Record<string, unknown> = {}) {
    const fn = mockApi([ongoing(over)], {
      "PATCH /api/purchases/a": () => jsonResponse(200, ongoing(over)),
    });
    render(<Pending personId="p1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: /^(Ajustar|Ver) Mercado$/ }),
    );
    return fn;
  }

  const change = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

  it("a lista mostra as parcelas que faltam no lugar de 10x", async () => {
    mockApi([ongoing()]);
    render(<Pending />);
    expect(await screen.findByText(/· parcelas 3 a 10/)).toBeInTheDocument();
    expect(screen.queryByText(/10x/)).toBeNull();
  });

  it("a edição mostra valor que falta, parcela atual e as faturas", async () => {
    await openOngoing();
    expect(screen.getByLabelText("Valor que falta (R$)")).toHaveValue("400,00");
    expect(screen.getByLabelText("Parcela atual")).toHaveValue(3);
    expect(screen.getByText(invoices)).toBeInTheDocument();
  });

  it("o PATCH leva first_installment quando muda", async () => {
    const fn = await openOngoing();
    change("Parcela atual", "4");
    save();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull(),
    );
    expect(patchBody(fn)).toEqual({ first_installment: 4 });
  });

  it("o PATCH não leva first_installment se não mudou", async () => {
    const fn = await openOngoing();
    change("Descrição", "Geladeira");
    save();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull(),
    );
    expect(patchBody(fn)).toEqual({ description: "Geladeira" });
  });

  it.each(["", "0", "11", "2.5"])("parcela atual %j não passa", async (v) => {
    const fn = await openOngoing();
    change("Parcela atual", v);
    // Conferir não passa pela validação nativa do formulário.
    fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A parcela atual vai de 1 a 10.",
    );
    expect(fn.mock.calls.some(([, i]) => i?.method === "PATCH")).toBe(false);
  });

  it("quem só confere vê o valor que falta e as parcelas", async () => {
    await openOngoing({ created_by_person_id: "p2", payment_method_id: "x" });
    expect(screen.getByText("Valor que falta")).toBeInTheDocument();
    expect(screen.getByText("parcelas 3 a 10")).toBeInTheDocument();
    expect(screen.getByText(invoices)).toBeInTheDocument();
  });

  it.each([undefined, 1])(
    "compra comum (%j) fica como antes",
    async (first) => {
      await openOngoing({ first_installment: first });
      expect(screen.getByLabelText("Valor (R$)")).toBeInTheDocument();
      expect(screen.queryByLabelText("Parcela atual")).toBeNull();
      expect(screen.queryByText(/na fatura de/)).toBeNull();
    },
  );
});

describe("Pending: entradas", () => {
  const SALARY = {
    id: "e1",
    description: "salário",
    amount_cents: 300000,
    received_on: "2026-11-10",
    status: "pendente",
    recurring_income_id: null,
    year: null,
    month: null,
  };

  it("soma as entradas na contagem e some ao confirmar", async () => {
    const fn = mockApi([purchase("a")], {
      "GET /api/incomes?status=pendente": () => jsonResponse(200, [SALARY]),
      "PATCH /api/incomes/e1": () =>
        jsonResponse(200, { ...SALARY, status: "conferido" }),
    });
    const onCountChange = vi.fn();
    render(<Pending onCountChange={onCountChange} />);
    expect(await screen.findByText("salário")).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*3\.000,00/)).toBeInTheDocument();
    expect(onCountChange).toHaveBeenLastCalledWith(2);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Está certo",
        description: "salário",
      }),
    );
    await waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith(1));
    expect(screen.queryByText("salário")).not.toBeInTheDocument();
    expect(patchBody(fn)).toEqual({ status: "conferido" });
  });

  it("Ajustar abre a edição, e conferir por lá tira da lista", async () => {
    let pending = [SALARY];
    mockApi([], {
      "GET /api/incomes?status=pendente": () => jsonResponse(200, pending),
      "PATCH /api/incomes/e1": () => {
        pending = [];
        return jsonResponse(200, { ...SALARY, status: "conferido" });
      },
    });
    render(<Pending />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Ajustar salário" }),
    );
    expect(await screen.findByLabelText("Descrição")).toHaveValue("salário");
    fireEvent.click(screen.getByRole("button", { name: "Conferir" }));
    expect(await screen.findByText("Nada pra conferir.")).toBeInTheDocument();
  });

  it("se não confirmar, a entrada fica e o erro aparece nela", async () => {
    mockApi([], {
      "GET /api/incomes?status=pendente": () => jsonResponse(200, [SALARY]),
      "PATCH /api/incomes/e1": () => jsonResponse(500, { detail: "Deu ruim" }),
    });
    render(<Pending />);
    fireEvent.click(await screen.findByRole("button", { name: "Está certo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Deu ruim");
    expect(screen.getByText("salário")).toBeInTheDocument();
  });
});
