import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Entry } from "./Entry";
import { queueFor } from "../queue";
import { parseAmountCents } from "../components/DraftCard";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const GROUP = {
  id: "g1",
  name: "Casa",
  role: "dono",
  members: [
    { id: "p1", name: "Ana", role: "dono" },
    { id: "p2", name: "Beto", role: "membro" },
  ],
  my_privacy: { show_expenses: "todos", show_income: false },
};

const METHODS = [
  {
    id: "m1",
    name: "Nubank",
    owner_id: "p1",
    kind: "credito",
    closing_day: 5,
    due_day: 12,
    aliases: [],
  },
];

const DRAFT = {
  description: "mercado",
  amount_cents: 12000,
  method_id: "m1",
  method_type: "credito",
  person_id: "p1",
  purchase_date: "2026-11-26",
  installments: 3,
  missing: [],
  sources: { amount_cents: "frase", method_id: "frase", person_id: "padrao" },
};

function mockApi(
  parse: unknown,
  groups: "ok" | "none" | "fail" = "ok",
  aiEnabled = false,
) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (key === "GET /api/payment-methods")
      return Promise.resolve(jsonResponse(200, METHODS));
    if (key === "GET /api/categories")
      return Promise.resolve(
        jsonResponse(200, [
          {
            id: "c1",
            name: "Mercado",
            parent_id: null,
            group_id: null,
            children: [
              {
                id: "c1a",
                name: "Feira",
                parent_id: "c1",
                group_id: null,
                children: [],
              },
            ],
          },
        ]),
      );
    if (key === "GET /api/me/settings")
      return Promise.resolve(
        jsonResponse(200, { default_method_id: null, ai_enabled: aiEnabled }),
      );
    if (key === "GET /api/groups")
      return Promise.resolve(
        groups === "fail"
          ? jsonResponse(500, { detail: "erro" })
          : jsonResponse(
              200,
              groups === "none"
                ? []
                : [{ id: "g1", name: "Casa", role: "dono" }],
            ),
      );
    if (key === "GET /api/groups/g1")
      return Promise.resolve(jsonResponse(200, GROUP));
    if (key === "POST /api/drafts/parse")
      return Promise.resolve(jsonResponse(200, parse));
    if (key === "POST /api/purchases")
      return Promise.resolve(jsonResponse(201, { id: "x" }));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

async function typeAndParse(text: string) {
  render(<Entry personId="p1" />);
  await screen.findByLabelText("Conte o gasto ou a entrada do jeito que vier");
  fireEvent.change(
    screen.getByLabelText("Conte o gasto ou a entrada do jeito que vier"),
    {
      target: { value: text },
    },
  );
  fireEvent.click(screen.getByRole("button", { name: "Montar lançamentos" }));
}

/** Abre o formulário do cartão, quando ele chegou curto. */
async function openForm() {
  await waitFor(() =>
    expect(
      screen.queryAllByRole("button", { name: /^Ajustar / }).length +
        screen.queryAllByLabelText("Descrição").length,
    ).toBeGreaterThan(0),
  );
  for (const b of screen.queryAllByRole("button", { name: /^Ajustar / }))
    fireEvent.click(b);
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

function postBody(fn: ReturnType<typeof mockApi>) {
  const call = fn.mock.calls.find(
    ([p, init]) => p === "/api/purchases" && init?.method === "POST",
  );
  return JSON.parse(call![1]!.body as string);
}

describe("Entry", () => {
  it("mostra a frase colorida com os trechos de cada rascunho", async () => {
    const phrase = "120 mercado nubank 3x e 15 de pão";
    mockApi({
      understood: true,
      drafts: [
        { ...DRAFT, spans: [{ field: "amount_cents", start: 0, end: 3 }] },
        {
          ...DRAFT,
          description: "pão",
          amount_cents: 1500,
          spans: [{ field: "amount_cents", start: 24, end: 26 }],
        },
      ],
    });
    await typeAndParse(phrase);
    await openForm();
    await screen.findAllByLabelText("Descrição");
    const valores = [
      ...document.querySelectorAll('[data-field="amount_cents"]'),
    ].map((el) => el.textContent);
    expect(valores).toEqual(["120", "15"]);
  });

  it("sem frase entendida (formulário manual) não mostra a frase colorida", async () => {
    mockApi({ understood: false, drafts: [] });
    await typeAndParse("comprei uma coisa ontem");
    await openForm();
    await screen.findAllByLabelText("Descrição");
    expect(document.querySelector("[data-field]")).toBeNull();
  });

  it("leva ao cartão o aviso de conta fixa e o pedido de divisão", async () => {
    mockApi({
      understood: true,
      drafts: [{ ...DRAFT, looks_recurring: true, missing: ["shares"] }],
    });
    await typeAndParse("120 mercado por mês, metade com Beto");
    expect(await screen.findByText(/Parece conta fixa/)).toBeInTheDocument();
    expect(
      await screen.findByText("Você falou em dividir: escolha com quem."),
    ).toBeInTheDocument();
  });

  it("estorno não abre o formulário de gasto e mantém a frase", async () => {
    mockApi({
      understood: false,
      drafts: [],
      fallback: "form",
      fallback_reason: "estorno",
    });
    await typeAndParse("estorno de 50 no mercado");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Estorno ainda não dá para lançar pela frase.",
    );
    expect(screen.queryByLabelText("Valor (R$)")).toBeNull();
    expect(screen.queryByRole("button", { name: "Salvar" })).toBeNull();
    expect(
      screen.getByLabelText("Conte o gasto ou a entrada do jeito que vier"),
    ).toHaveValue("estorno de 50 no mercado");
  });

  it("frase entendida vira um cartão editável", async () => {
    mockApi({ understood: true, drafts: [DRAFT] });
    await typeAndParse("120 mercado nubank 3x");
    await openForm();
    expect(await screen.findByLabelText("Descrição")).toHaveValue("mercado");
    expect(screen.getByLabelText("Valor (R$)")).toHaveValue("120,00");
    expect(screen.getByLabelText("Parcelas")).toHaveValue(3);
    await screen.findByLabelText("De quem é");
    expect(screen.getByLabelText("De quem é")).toHaveValue("");
    expect(screen.getByText("Assumido pelo app, confira.")).toBeInTheDocument();
  });

  it("avisa o que ficou de fora e some ao mudar a frase", async () => {
    mockApi({
      understood: true,
      drafts: [DRAFT],
      left_out: ["20 de bala", "5 de chiclete"],
    });
    await typeAndParse("120 no mercado, 20 de bala e 5 de chiclete");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      'Ficou de fora: "20 de bala", "5 de chiclete". Lance à parte ou mude a frase.',
    );
    fireEvent.click(screen.getByRole("button", { name: "Mudar a frase" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sem nada de fora não mostra aviso", async () => {
    mockApi({ understood: true, drafts: [DRAFT], left_out: [] });
    await typeAndParse("120 no mercado");

    await screen.findByRole("button", { name: "Mudar a frase" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("valor que não deu para ler abre o cartão com o campo vazio", async () => {
    mockApi({
      understood: true,
      drafts: [{ ...DRAFT, amount_cents: 0, missing: ["amount_cents"] }],
    });
    await typeAndParse("R$ 204 vezes no mercado");
    expect(await screen.findByLabelText("Valor (R$)")).toHaveProperty(
      "value",
      "",
    );
  });

  it("parcela já iniciada na frase vai no POST como valor da parcela", async () => {
    const fn = mockApi({
      understood: true,
      drafts: [{ ...DRAFT, installments: 10, first_installment: 9 }],
      origin: "rules",
    });
    await typeAndParse("mercado 120, 9 de 10");
    await screen.findByText(/parcela 9 de 10/);
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByText(/por parcela/);
    const post = fn.mock.calls.find(
      ([path, init]) => path === "/api/purchases" && init?.method === "POST",
    );
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({
      total_cents: 12000,
      installments: 10,
      first_installment: 9,
      amount_is: "parcela",
    });
  });

  it("sem rascunhos abre o formulário com o texto na descrição", async () => {
    mockApi({ understood: false, drafts: [] });
    await typeAndParse("comprei uma coisa ontem");
    await openForm();
    expect(await screen.findByLabelText("Descrição")).toHaveValue(
      "comprei uma coisa ontem",
    );
    expect(screen.getByLabelText("Valor (R$)")).toHaveValue("");
    await screen.findByLabelText("De quem é");
  });

  it("salva com id aleatório e o status escolhido", async () => {
    const uuid = "11111111-1111-4111-8111-111111111111";
    vi.spyOn(crypto, "randomUUID").mockReturnValue(uuid);
    const fn = mockApi({ understood: true, drafts: [DRAFT] });
    await typeAndParse("120 mercado nubank 3x");
    await openForm();
    fireEvent.click(await screen.findByRole("button", { name: /^Já conferi/ }));
    await waitFor(() =>
      expect(screen.getByText(/Salvo como conferido/)).toBeInTheDocument(),
    );
    expect(postBody(fn)).toEqual({
      id: uuid,
      payment_method_id: "m1",
      description: "mercado",
      total_cents: 12000,
      purchase_date: "2026-11-26",
      installments: 3,
      status: "conferido",
      shares: [{ person_id: "p1", weight: 1 }],
    });
  });
});

describe("Entry: compra em andamento", () => {
  function fillOngoing() {
    fireEvent.click(screen.getByRole("button", { name: "Lançar na mão" }));
    fireEvent.change(screen.getByLabelText("Valor (R$)"), {
      target: { value: "50" },
    });
    fireEvent.change(screen.getByLabelText("Descrição"), {
      target: { value: "Geladeira" },
    });
    fireEvent.change(screen.getByLabelText("Meio de pagamento"), {
      target: { value: "m1" },
    });
    fireEvent.change(screen.getByLabelText("Parcelas"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByLabelText("Já está em andamento"));
    fireEvent.change(screen.getByLabelText("Parcela atual"), {
      target: { value: "3" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Salvar como pendente" }),
    );
  }

  it("manda a parcela atual e o que é o valor no POST", async () => {
    const fn = mockApi({ drafts: [] });
    render(<Entry personId="p1" />);
    fireEvent.click(screen.getByRole("button", { name: "Lançar na mão" }));
    await screen.findByRole("option", { name: "Nubank" });
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    fillOngoing();
    await screen.findByText(/Salvo como pendente/);
    expect(postBody(fn)).toMatchObject({
      total_cents: 5000,
      installments: 10,
      first_installment: 3,
      amount_is: "parcela",
    });
  });

  it("sem rede, a fila guarda os campos novos", async () => {
    const base = mockApi({ drafts: [] });
    const fn = vi.fn((path: string, init: RequestInit = {}) =>
      path === "/api/purchases" && init.method === "POST"
        ? Promise.reject(new TypeError("Failed to fetch"))
        : base(path, init),
    );
    vi.stubGlobal("fetch", fn);
    render(<Entry personId="andamento" />);
    fireEvent.click(screen.getByRole("button", { name: "Lançar na mão" }));
    await screen.findByRole("option", { name: "Nubank" });
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    fillOngoing();
    await screen.findByText(/Guardado no celular\. Envio/);
    expect(await queueFor("andamento").pendingCount()).toBe(1);
    expect(postBody(fn)).toMatchObject({
      first_installment: 3,
      amount_is: "parcela",
    });
  });
});

describe("Entry: pessoal ou grupo", () => {
  async function openCard(groups: "ok" | "none" | "fail" = "ok") {
    const fn = mockApi({ understood: true, drafts: [DRAFT] }, groups);
    await typeAndParse("120 mercado nubank 3x");
    await openForm();
    await screen.findByLabelText("Descrição");
    return fn;
  }

  it("sem grupos o seletor não aparece e salva só meu", async () => {
    const fn = await openCard("none");
    expect(screen.queryByLabelText("De quem é")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Já conferi/ }));
    await screen.findByText(/Salvo como conferido/);
    const body = postBody(fn);
    expect(body.group_id).toBeUndefined();
    expect(body.shares).toEqual([{ person_id: "p1", weight: 1 }]);
  });

  it("grupo manda group_id e as partes mudadas", async () => {
    const fn = await openCard();
    fireEvent.change(await screen.findByLabelText("De quem é"), {
      target: { value: "g1" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Mais partes para Beto" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Já conferi/ }));
    await screen.findByText(/em Casa/);
    const body = postBody(fn);
    expect(body.group_id).toBe("g1");
    expect(body.shares).toEqual([
      { person_id: "p1", weight: 1 },
      { person_id: "p2", weight: 2 },
    ]);
  });

  it("grupos que falham mostram o aviso e ainda dá para salvar", async () => {
    const fn = await openCard("fail");
    expect(
      await screen.findByText(/Não deu para carregar seus grupos/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Tentar de novo" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("De quem é")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Já conferi/ }));
    await screen.findByText(/Salvo como conferido/);
    expect(postBody(fn).group_id).toBeUndefined();
  });

  it("lembra o último grupo no próximo rascunho", async () => {
    localStorage.setItem("nico:scope:p1", JSON.stringify({ groupId: "g1" }));
    await openCard();
    await waitFor(() =>
      expect(screen.getByLabelText("De quem é")).toHaveValue("g1"),
    );
  });
});

describe("parseAmountCents", () => {
  it("aceita vírgula, ponto decimal e milhar", () => {
    expect(parseAmountCents("12,50")).toBe(1250);
    expect(parseAmountCents("12.50")).toBe(1250);
    expect(parseAmountCents("12.5")).toBe(1250);
    expect(parseAmountCents("1.234,56")).toBe(123456);
    expect(parseAmountCents("1.234")).toBe(123400);
    expect(parseAmountCents("120")).toBe(12000);
    expect(parseAmountCents("abc")).toBeNull();
  });

  it("Lançar na mão abre o formulário e Fechar volta para a frase", async () => {
    mockApi({ drafts: [] });
    render(<Entry personId="p1" />);
    const phrase = "Conte o gasto ou a entrada do jeito que vier";
    fireEvent.change(await screen.findByLabelText(phrase), {
      target: { value: "120 merc" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Lançar na mão" }));
    expect(screen.getByLabelText("Valor (R$)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    expect(screen.queryByLabelText("Valor (R$)")).toBeNull();
    expect(screen.getByLabelText(phrase)).toHaveValue("120 merc");
  });

  it("categoria e subcategoria escolhidas vão no corpo do POST", async () => {
    const fn = mockApi({ understood: true, drafts: [DRAFT] });
    await typeAndParse("120 mercado nubank 3x");
    await openForm();
    await screen.findByRole("option", { name: "Mercado" });
    fireEvent.change(screen.getByLabelText("Categoria"), {
      target: { value: "c1" },
    });
    fireEvent.change(screen.getByLabelText("Subcategoria"), {
      target: { value: "c1a" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Já conferi/ }));
    await screen.findByText(/Salvo como conferido/);
    expect(postBody(fn).category_id).toBe("c1a");
  });

  it("sem IA mostra a dica do ditado e esconde o microfone", async () => {
    mockApi({ understood: true, drafts: [] });
    render(<Entry personId="p1" />);
    await screen.findByText(/ditado do teclado/);
    expect(
      screen.queryByRole("button", { name: "Segure para falar" }),
    ).toBeNull();
  });

  it("com IA mostra o botão de microfone", async () => {
    mockApi({ understood: true, drafts: [] }, "ok", true);
    render(<Entry personId="p1" />);
    await screen.findByRole("button", { name: "Segure para falar" });
    expect(screen.queryByText(/ditado do teclado/)).toBeNull();
  });
});

describe("Entry: sem rede", () => {
  const STORED = "Guardado no celular. Envio quando a rede voltar.";

  // Cada teste usa uma pessoa própria: a fila fica no IndexedDB entre eles.
  function stub(
    post: () => Promise<Response>,
    person: string,
  ): ReturnType<typeof mockApi> {
    const base = mockApi({ understood: true, drafts: [DRAFT] }, "none");
    const fn = vi.fn((path: string, init: RequestInit = {}) => {
      if (path === "/api/me")
        return Promise.resolve(
          jsonResponse(200, { email: "a@example.com", person_id: person }),
        );
      if (path === "/api/purchases" && init.method === "POST") return post();
      return base(path, init);
    });
    vi.stubGlobal("fetch", fn);
    return fn;
  }

  const offline = () => Promise.reject(new TypeError("Failed to fetch"));
  const created = () => Promise.resolve(jsonResponse(201, { id: "x" }));
  const posts = (fn: ReturnType<typeof mockApi>) =>
    fn.mock.calls.filter(
      ([p, init]) => p === "/api/purchases" && init?.method === "POST",
    );

  async function saveDraft(personId: string | null) {
    const view = render(<Entry personId={personId} />);
    fireEvent.change(
      screen.getByLabelText("Conte o gasto ou a entrada do jeito que vier"),
      { target: { value: "120 mercado nubank 3x" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Montar lançamentos" }));
    await screen.findByRole("option", { name: "Nubank · crédito" });
    fireEvent.click(screen.getByRole("button", { name: /^Já conferi/ }));
    return view;
  }

  it("guarda, avisa e envia depois com o mesmo id", async () => {
    let post: () => Promise<Response> = offline;
    const fn = stub(() => post(), "off1");
    await saveDraft("off1");
    expect(await screen.findByText(STORED)).toBeInTheDocument();
    expect(
      await screen.findByText("1 gasto guardado no celular."),
    ).toBeInTheDocument();

    post = created;
    fireEvent.click(screen.getByRole("button", { name: "Enviar agora" }));
    await waitFor(() =>
      expect(screen.queryByText(/guardado no celular\./)).toBeNull(),
    );
    const bodies = posts(fn).map(([, init]) => init!.body);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
  });

  it("outra pessoa no mesmo aparelho não vê nem envia a fila", async () => {
    stub(offline, "off2");
    const first = await saveDraft("off2");
    await screen.findByText("1 gasto guardado no celular.");
    first.unmount();

    const fn = stub(created, "off3");
    render(<Entry personId="off3" />);
    await screen.findByLabelText(
      "Conte o gasto ou a entrada do jeito que vier",
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/guardado no celular/)).toBeNull();
    expect(posts(fn)).toHaveLength(0);
  });

  it("recusa da validação mostra o erro e não guarda", async () => {
    stub(
      () => Promise.resolve(jsonResponse(422, { detail: "Categoria errada" })),
      "off4",
    );
    await saveDraft("off4");
    expect(await screen.findByText("Categoria errada")).toBeInTheDocument();
    expect(screen.queryByText(/guardado no celular/i)).toBeNull();
  });

  it("recusa no reenvio avisa com descrição, valor e motivo", async () => {
    let post: () => Promise<Response> = offline;
    stub(() => post(), "off5");
    await saveDraft("off5");
    await screen.findByText("1 gasto guardado no celular.");
    post = () =>
      Promise.resolve(jsonResponse(422, { detail: "Meio não encontrado" }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar agora" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("mercado");
    expect(alert).toHaveTextContent("120,00");
    expect(alert).toHaveTextContent("Meio não encontrado");
    fireEvent.click(screen.getByRole("button", { name: "Entendi" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("antes de saber quem entrou, pergunta e usa a fila certa", async () => {
    const fn = stub(offline, "off6");
    await saveDraft(null);
    expect(await screen.findByText(STORED)).toBeInTheDocument();
    expect(await queueFor("off6").pendingCount()).toBe(1);
    expect(JSON.parse(posts(fn)[0][1]!.body as string).shares).toEqual([
      { person_id: "off6", weight: 1 },
    ]);
  });

  it("sem IndexedDB ainda salva", async () => {
    vi.stubGlobal("indexedDB", undefined);
    const fn = stub(created, "off7");
    await saveDraft("off7");
    expect(await screen.findByText(/Salvo como conferido/)).toBeInTheDocument();
    expect(posts(fn)).toHaveLength(1);
  });
});

describe("Entry: vários gastos de uma vez", () => {
  const TWO = {
    understood: true,
    drafts: [
      DRAFT,
      { ...DRAFT, description: "pão", amount_cents: 1500, installments: 1 },
    ],
  };
  const posts = (fn: ReturnType<typeof mockApi>) =>
    fn.mock.calls
      .filter(([p, init]) => p === "/api/purchases" && init?.method === "POST")
      .map(([, init]) => JSON.parse(init!.body as string));

  it("um botão salva todos como pendentes e a frase volta vazia", async () => {
    const fn = mockApi(TWO, "none");
    await typeAndParse("120 mercado 3x e 15 de pão");
    fireEvent.click(await screen.findByRole("button", { name: "Salvar os 2" }));
    await waitFor(() =>
      expect(screen.getAllByText(/Salvo como pendente/)).toHaveLength(2),
    );
    expect(posts(fn).map((b) => [b.description, b.status])).toEqual([
      ["mercado", "pendente"],
      ["pão", "pendente"],
    ]);
    expect(
      screen.getByLabelText("Conte o gasto ou a entrada do jeito que vier"),
    ).toHaveValue("");
  });

  it("o que falha fica na tela e tentar de novo não repete o outro", async () => {
    const base = mockApi(TWO, "none");
    let fail = true;
    const fn = vi.fn((path: string, init: RequestInit = {}) => {
      const isBread =
        path === "/api/purchases" && String(init.body).includes("pão");
      return isBread && fail
        ? Promise.resolve(jsonResponse(422, { detail: "Meio não encontrado" }))
        : base(path, init);
    });
    vi.stubGlobal("fetch", fn);
    await typeAndParse("120 mercado 3x e 15 de pão");
    fireEvent.click(await screen.findByRole("button", { name: "Salvar os 2" }));
    expect(await screen.findByText("Meio não encontrado")).toBeInTheDocument();
    fail = false;
    fireEvent.click(await screen.findByRole("button", { name: "Salvar" }));
    await waitFor(() =>
      expect(screen.getAllByText(/Salvo como pendente/)).toHaveLength(2),
    );
    expect(posts(fn).map((b) => b.description)).toEqual([
      "mercado",
      "pão",
      "pão",
    ]);
  });

  it("Tirar remove só aquele gasto", async () => {
    const fn = mockApi(TWO, "none");
    await typeAndParse("120 mercado 3x e 15 de pão");
    fireEvent.click(await screen.findByRole("button", { name: "Tirar pão" }));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await screen.findByText(/Salvo como pendente/);
    expect(posts(fn).map((b) => b.description)).toEqual(["mercado"]);
  });

  it("dá para voltar à frase ou desistir do formulário sem salvar", async () => {
    const phrase = "Conte o gasto ou a entrada do jeito que vier";
    mockApi(TWO, "none");
    await typeAndParse("120 mercado 3x e 15 de pão");
    fireEvent.click(
      await screen.findByRole("button", { name: "Mudar a frase" }),
    );
    expect(screen.getByLabelText(phrase)).toHaveValue(
      "120 mercado 3x e 15 de pão",
    );
    mockApi({ understood: false, drafts: [] }, "none");
    fireEvent.click(screen.getByRole("button", { name: "Montar lançamentos" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Mudar a frase" }),
    );
    expect(screen.queryByLabelText("Valor (R$)")).toBeNull();
    expect(screen.getByLabelText(phrase)).toHaveValue(
      "120 mercado 3x e 15 de pão",
    );
  });

  it("a fala escreve no campo, completa a frase e não monta sozinha", async () => {
    class FakeRecorder {
      static isTypeSupported = () => true;
      state = "inactive";
      mimeType = "audio/webm";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["abc"]) });
        this.onstop?.();
      }
    }
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: () =>
          Promise.resolve({ getTracks: () => [{ stop: () => {} }] }),
      },
      configurable: true,
    });
    const api = mockApi(TWO, "none", true);
    const said = ["120 no mercado", "e 15 de pão"];
    const fn = vi.fn((path: string, init?: RequestInit) =>
      path === "/api/drafts/audio"
        ? Promise.resolve(jsonResponse(200, { transcript: said.shift() }))
        : api(path, init),
    );
    vi.stubGlobal("fetch", fn);
    render(<Entry personId="p1" />);
    const field = await screen.findByLabelText(
      "Conte o gasto ou a entrada do jeito que vier",
    );
    for (const value of ["120 no mercado", "120 no mercado e 15 de pão"]) {
      const mic = await screen.findByRole("button", {
        name: "Segure para falar",
      });
      await act(async () => {
        fireEvent.pointerDown(mic);
      });
      await act(async () => {
        fireEvent.pointerUp(mic);
      });
      await waitFor(() => expect(field).toHaveValue(value));
    }
    expect(fn.mock.calls.some(([p]) => p === "/api/drafts/parse")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Montar lançamentos" }));
    expect(await screen.findByText(/2 lançamentos/)).toBeInTheDocument();
  });
});

describe("Entry entrada que repete", () => {
  const SALARY = {
    ...DRAFT,
    kind: "entrada",
    description: "salário",
    amount_cents: 300000,
    method_id: null,
    method_type: null,
    purchase_date: "2026-11-10",
    installments: 1,
    recurring_day: 10,
  };

  it("a frase com salário fixo já vem ligada, com o dia", async () => {
    mockApi({ understood: true, drafts: [SALARY], origin: "rules" });
    await typeAndParse("meu salário é 3000 todo dia 10");
    expect(
      await screen.findByRole("switch", { name: /Repete todo mês/ }),
    ).toBeChecked();
    expect(screen.getByLabelText("Dia em que cai todo mês")).toHaveValue("10");
  });

  it("salário que não deu para ler abre o formulário de entrada", async () => {
    mockApi({
      understood: false,
      drafts: [],
      fallback: "form",
      fallback_kind: "entrada",
    });
    await typeAndParse("salário da Fulana 900");
    expect(await screen.findByText("Entrada")).toBeInTheDocument();
    expect(screen.queryByLabelText("Meio de pagamento")).toBeNull();
  });

  it("o cartão salvo no crédito diz em qual fatura entrou", async () => {
    const base = mockApi({ understood: true, drafts: [DRAFT] });
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string, init?: RequestInit) =>
        path === "/api/purchases" && init?.method === "POST"
          ? Promise.resolve(
              jsonResponse(201, {
                id: "x",
                payment_method_id: "m1",
                installments: 3,
                installments_list: [
                  {
                    number: 1,
                    amount_cents: 4000,
                    invoice: {
                      year: 2027,
                      month: 1,
                      closing_date: "2027-01-05",
                      due_date: "2027-01-12",
                    },
                  },
                ],
              }),
            )
          : base(path, init),
      ),
    );
    await typeAndParse("120 no mercado");
    fireEvent.click(await screen.findByRole("button", { name: /^Salvar/ }));
    expect(
      (
        await screen.findAllByText(
          "A parcela 1 entrou na fatura que vence em 12/01",
        )
      ).length,
    ).toBeGreaterThan(0);
  });
});

describe("Entry: entrada e gasto na mesma frase", () => {
  it("mostra um cartão de cada tipo", async () => {
    const income = {
      ...DRAFT,
      kind: "entrada",
      description: "salário",
      amount_cents: 300000,
      method_id: null,
      method_type: null,
      installments: 1,
      recurring_day: null,
    };
    const expense = { ...DRAFT, kind: "gasto", installments: 1 };
    mockApi({ understood: true, drafts: [income, expense], origin: "rules" });
    await typeAndParse("recebi 3000 de salário e gastei 120 no mercado");
    await openForm();
    const descriptions = await screen.findAllByLabelText("Descrição");
    expect(descriptions.map((el) => (el as HTMLInputElement).value)).toEqual([
      "salário",
      "mercado",
    ]);
    expect(screen.getAllByLabelText("Meio de pagamento")).toHaveLength(1);
  });
});
