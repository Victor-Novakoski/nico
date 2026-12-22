import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Entry } from "./Entry";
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
    await screen.findAllByLabelText("Descrição");
    const valores = [
      ...document.querySelectorAll('[data-field="amount_cents"]'),
    ].map((el) => el.textContent);
    expect(valores).toEqual(["120", "15"]);
  });

  it("sem frase entendida (formulário manual) não mostra a frase colorida", async () => {
    mockApi({ understood: false, drafts: [] });
    await typeAndParse("comprei uma coisa ontem");
    await screen.findAllByLabelText("Descrição");
    expect(document.querySelector("[data-field]")).toBeNull();
  });

  it("frase entendida vira um cartão editável", async () => {
    mockApi({ understood: true, drafts: [DRAFT] });
    await typeAndParse("120 mercado nubank 3x");
    expect(await screen.findByLabelText("Descrição")).toHaveValue("mercado");
    expect(screen.getByLabelText("Valor (R$)")).toHaveValue("120,00");
    expect(screen.getByLabelText("Parcelas")).toHaveValue(3);
    await screen.findByLabelText("De quem é");
    expect(screen.getByLabelText("De quem é")).toHaveValue("");
    expect(screen.getByText("Assumido pelo app, confira.")).toBeInTheDocument();
  });

  it("sem rascunhos abre o formulário com o texto na descrição", async () => {
    mockApi({ understood: false, drafts: [] });
    await typeAndParse("comprei uma coisa ontem");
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
    fireEvent.click(await screen.findByRole("button", { name: "Conferido" }));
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

describe("Entry: pessoal ou grupo", () => {
  async function openCard(groups: "ok" | "none" | "fail" = "ok") {
    const fn = mockApi({ understood: true, drafts: [DRAFT] }, groups);
    await typeAndParse("120 mercado nubank 3x");
    await screen.findByLabelText("Descrição");
    return fn;
  }

  it("sem grupos o seletor não aparece e salva só meu", async () => {
    const fn = await openCard("none");
    expect(screen.queryByLabelText("De quem é")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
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

  it("o botão Lançar na mão abre e fecha o formulário rápido", async () => {
    mockApi({ drafts: [] });
    render(<Entry personId="p1" />);
    const btn = await screen.findByRole("button", { name: "Lançar na mão" });
    expect(btn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Valor (R$)")).toBeNull();
    fireEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Valor (R$)")).toBeInTheDocument();
    fireEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Valor (R$)")).toBeNull();
  });

  it("categoria e subcategoria escolhidas vão no corpo do POST", async () => {
    const fn = mockApi({ understood: true, drafts: [DRAFT] });
    await typeAndParse("120 mercado nubank 3x");
    await screen.findByRole("option", { name: "Mercado" });
    fireEvent.change(screen.getByLabelText("Categoria"), {
      target: { value: "c1" },
    });
    fireEvent.change(screen.getByLabelText("Subcategoria"), {
      target: { value: "c1a" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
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
