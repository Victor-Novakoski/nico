import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GroupBalance } from "./GroupBalance";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const MEMBERS = [
  { id: "p1", name: "Ana", role: "dono" as const, has_login: true },
  { id: "p2", name: "Beto", role: "membro" as const, has_login: false },
  { id: "p3", name: "Caio", role: "membro" as const, has_login: true },
];

function transfer(from: string, to: string, cents: number) {
  const name = (id: string) => MEMBERS.find((m) => m.id === id)!.name;
  return {
    from_person_id: from,
    from_name: name(from),
    to_person_id: to,
    to_name: name(to),
    amount_cents: cents,
  };
}

function balanceOf(
  transfers: ReturnType<typeof transfer>[],
  settlements: unknown[] = [],
) {
  return { members: [], transfers, settlements };
}

const NOW = new Date();
const PURCHASES_PATH = (y: number, m: number) =>
  `/api/groups/g1/purchases/${y}/${m}`;

type Handler = (init: RequestInit) => Response | Promise<Response>;

function mockApi(routes: Record<string, Handler>) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (routes[key]) return Promise.resolve(routes[key](init));
    if (key.startsWith("GET /api/groups/g1/purchases/"))
      return Promise.resolve(jsonResponse(200, []));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function renderBalance(personId: string | null = "p1", onBack = () => {}) {
  render(
    <GroupBalance
      groupId="g1"
      groupName="Casa"
      members={MEMBERS}
      personId={personId}
      onBack={onBack}
    />,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GroupBalance", () => {
  it("mostra quem me deve, quem eu devo e os dos outros", async () => {
    mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(
          200,
          balanceOf([
            transfer("p3", "p1", 6000),
            transfer("p1", "p2", 3000),
            transfer("p2", "p3", 1000),
          ]),
        ),
    });
    renderBalance();
    expect(await screen.findByText(/Caio te deve/)).toHaveTextContent(
      /Caio te deve R\$\s60,00/,
    );
    expect(screen.getByText(/Você deve/)).toHaveTextContent(
      /Você deve R\$\s30,00 a Beto/,
    );
    expect(screen.getByText(/Beto deve/)).toHaveTextContent(
      /Beto deve R\$\s10,00 a Caio/,
    );
    expect(screen.getByRole("heading", { name: /Saldo/ })).toHaveTextContent(
      "Casa",
    );
  });

  it("sem transferências diz que está tudo acertado", async () => {
    mockApi({
      "GET /api/groups/g1/balance": () => jsonResponse(200, balanceOf([])),
    });
    renderBalance();
    expect(
      await screen.findByText("Tudo acertado no grupo."),
    ).toBeInTheDocument();
  });

  it("só oferece acertar onde eu devo ou onde me deve alguém sem login", async () => {
    mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(
          200,
          balanceOf([
            transfer("p3", "p1", 6000), // Caio tem login: sem botão
            transfer("p2", "p1", 2000), // Beto sem login: registrar pagamento
            transfer("p1", "p3", 3000), // eu devo: acertar
            transfer("p2", "p3", 1000), // terceiros: sem botão
          ]),
        ),
    });
    renderBalance();
    await screen.findByText(/Caio te deve/);
    expect(screen.getAllByRole("button", { name: "Acertar" })).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Registrar pagamento" }),
    ).toHaveLength(1);
  });

  it("com personId nulo trata tudo como dos outros, sem botões", async () => {
    mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(200, balanceOf([transfer("p1", "p3", 3000)])),
    });
    renderBalance(null);
    expect(await screen.findByText(/Ana deve/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Acertar" })).toBeNull();
  });

  it("acertar envia centavos certos e recarrega o saldo", async () => {
    let settled = false;
    const fn = mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(
          200,
          balanceOf(settled ? [] : [transfer("p1", "p3", 3050)]),
        ),
      "POST /api/groups/g1/settlements": () => {
        settled = true;
        return jsonResponse(201, { id: "s1" });
      },
    });
    renderBalance();
    fireEvent.click(await screen.findByRole("button", { name: "Acertar" }));
    const input = screen.getByLabelText("Valor");
    expect(input).toHaveValue("30,50");
    expect(
      screen.getByText(
        "Só registra que o pagamento foi feito. O app não move dinheiro.",
      ),
    ).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "20,00" } });
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    expect(
      await screen.findByText("Tudo acertado no grupo."),
    ).toBeInTheDocument();
    const post = fn.mock.calls.find(([, i]) => i?.method === "POST");
    expect(JSON.parse(post![1]!.body as string)).toEqual({
      to_person_id: "p3",
      amount_cents: 2000,
    });
  });

  it("registra pagamento de membro sem login com from_person_id", async () => {
    const fn = mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(200, balanceOf([transfer("p2", "p1", 2000)])),
      "POST /api/groups/g1/settlements": () => jsonResponse(201, { id: "s1" }),
    });
    renderBalance();
    fireEvent.click(
      await screen.findByRole("button", { name: "Registrar pagamento" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    await waitFor(() =>
      expect(fn.mock.calls.some(([, i]) => i?.method === "POST")).toBe(true),
    );
    const post = fn.mock.calls.find(([, i]) => i?.method === "POST");
    expect(JSON.parse(post![1]!.body as string)).toEqual({
      to_person_id: "p1",
      from_person_id: "p2",
      amount_cents: 2000,
    });
  });

  it("mostra a mensagem do 422 na linha e mantém o valor", async () => {
    mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(200, balanceOf([transfer("p1", "p3", 3000)])),
      "POST /api/groups/g1/settlements": () =>
        jsonResponse(422, { detail: "O valor passa do que você deve." }),
    });
    renderBalance();
    fireEvent.click(await screen.findByRole("button", { name: "Acertar" }));
    fireEvent.change(screen.getByLabelText("Valor"), {
      target: { value: "99,00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "O valor passa do que você deve.",
    );
    expect(screen.getByLabelText("Valor")).toHaveValue("99,00");
  });

  it("valor inválido ou zero não chama a API", async () => {
    const fn = mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(200, balanceOf([transfer("p1", "p3", 3000)])),
    });
    renderBalance();
    fireEvent.click(await screen.findByRole("button", { name: "Acertar" }));
    for (const bad of ["abc", "0,00"]) {
      fireEvent.change(screen.getByLabelText("Valor"), {
        target: { value: bad },
      });
      fireEvent.click(screen.getByRole("button", { name: "Registrar" }));
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Informe um valor maior que zero.",
      );
    }
    expect(fn.mock.calls.some(([, i]) => i?.method === "POST")).toBe(false);
  });

  it("lista acertos e desfaz com confirmação, recarregando o saldo", async () => {
    let undone = false;
    const settlements = [
      {
        ...transfer("p3", "p1", 6000),
        id: "s1",
        paid_on: "2026-03-05",
        can_delete: true,
      },
      {
        ...transfer("p3", "p2", 500),
        id: "s2",
        paid_on: "2026-03-06",
        can_delete: false,
      },
    ];
    const fn = mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(
          200,
          balanceOf([], undone ? [settlements[1]] : settlements),
        ),
      "DELETE /api/groups/g1/settlements/s1": () => {
        undone = true;
        return new Response(null, { status: 204 });
      },
    });
    renderBalance();
    expect(
      await screen.findByText(/Caio pagou R\$\s60,00 a você · 05\/03/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Caio pagou R\$\s5,00 a Beto · 06\/03/),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Desfazer" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    expect(fn.mock.calls.some(([, i]) => i?.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Sim, desfazer" }));
    await waitFor(() =>
      expect(screen.queryByText(/a você · 05\/03/)).toBeNull(),
    );
    expect(screen.getByText(/Caio pagou R\$\s5,00/)).toBeInTheDocument();
  });

  it("sem acertos não mostra a seção", async () => {
    mockApi({
      "GET /api/groups/g1/balance": () => jsonResponse(200, balanceOf([])),
    });
    renderBalance();
    await screen.findByText("Tudo acertado no grupo.");
    expect(screen.queryByRole("heading", { name: "Acertos" })).toBeNull();
  });

  it("mostra os gastos do mês com quem pagou e troca de mês", async () => {
    const prev = new Date(NOW.getFullYear(), NOW.getMonth() - 1, 1);
    mockApi({
      "GET /api/groups/g1/balance": () => jsonResponse(200, balanceOf([])),
      [`GET ${PURCHASES_PATH(NOW.getFullYear(), NOW.getMonth() + 1)}`]: () =>
        jsonResponse(200, [
          {
            id: "a",
            description: "Mercado",
            purchase_date: "2026-03-05",
            total_cents: 12000,
            installments: 3,
            status: "pendente",
            paid_by: { person_id: "p1", name: "Ana" },
            shares: [],
          },
          {
            id: "b",
            description: "Pão",
            purchase_date: "2026-03-07",
            total_cents: 1500,
            installments: 1,
            status: "conferido",
            paid_by: { person_id: "p2", name: "Beto" },
            shares: [],
          },
        ]),
      [`GET ${PURCHASES_PATH(prev.getFullYear(), prev.getMonth() + 1)}`]: () =>
        jsonResponse(200, []),
    });
    renderBalance();
    const mercado = (await screen.findByText("Mercado")).closest("li")!;
    expect(mercado).toHaveTextContent("05/03");
    expect(mercado).toHaveTextContent("pago por você");
    expect(mercado).toHaveTextContent("3x");
    expect(mercado).toHaveTextContent("pendente");
    expect(mercado).toHaveTextContent(/R\$\s120,00/);
    const pao = screen.getByText("Pão").closest("li")!;
    expect(pao).toHaveTextContent("pago por Beto");
    expect(pao).not.toHaveTextContent("pendente");
    expect(pao).not.toHaveTextContent("1x");
    fireEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
    expect(
      await screen.findByText("Nenhum gasto do grupo neste mês."),
    ).toBeInTheDocument();
  });

  it("resposta atrasada de um mês não sobrescreve o mês atual", async () => {
    const cur = [NOW.getFullYear(), NOW.getMonth() + 1] as const;
    const prev = new Date(NOW.getFullYear(), NOW.getMonth() - 1, 1);
    let release!: (r: Response) => void;
    const slow = new Promise<Response>((res) => (release = res));
    const fn = vi.fn((path: string) => {
      if (path === "/api/groups/g1/balance")
        return Promise.resolve(jsonResponse(200, balanceOf([])));
      if (path === PURCHASES_PATH(...cur)) return slow;
      return Promise.resolve(jsonResponse(200, []));
    });
    vi.stubGlobal("fetch", fn);
    renderBalance();
    fireEvent.click(
      await screen.findByRole("button", { name: "Mês anterior" }),
    );
    expect(
      await screen.findByText("Nenhum gasto do grupo neste mês."),
    ).toBeInTheDocument();
    release(
      jsonResponse(200, [
        {
          id: "x",
          description: "Antigo",
          purchase_date: "2026-01-01",
          total_cents: 100,
          installments: 1,
          status: "conferido",
          paid_by: { person_id: "p1", name: "Ana" },
          shares: [],
        },
      ]),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Antigo")).toBeNull();
    expect(prev).toBeTruthy();
  });

  it("falha dos gastos não esconde o saldo, e tenta de novo", async () => {
    let fail = true;
    mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(200, balanceOf([transfer("p3", "p1", 6000)])),
      [`GET ${PURCHASES_PATH(NOW.getFullYear(), NOW.getMonth() + 1)}`]: () =>
        fail
          ? jsonResponse(500, { detail: "Falha nos gastos." })
          : jsonResponse(200, []),
    });
    renderBalance();
    expect(await screen.findByText(/Caio te deve/)).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Falha nos gastos.",
    );
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(
      await screen.findByText("Nenhum gasto do grupo neste mês."),
    ).toBeInTheDocument();
  });

  it("falha do saldo não esconde os gastos", async () => {
    mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(500, { detail: "Falha no saldo." }),
    });
    renderBalance();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Falha no saldo.",
    );
    expect(
      await screen.findByText("Nenhum gasto do grupo neste mês."),
    ).toBeInTheDocument();
  });

  it("Voltar chama onBack", async () => {
    const onBack = vi.fn();
    mockApi({
      "GET /api/groups/g1/balance": () => jsonResponse(200, balanceOf([])),
    });
    renderBalance("p1", onBack);
    fireEvent.click(screen.getByRole("button", { name: "← Voltar" }));
    expect(onBack).toHaveBeenCalled();
  });
});

describe("GroupBalance: compra em andamento", () => {
  const bought = (id: string, description: string, first?: number) => ({
    id,
    description,
    purchase_date: "2026-03-05",
    total_cents: 40000,
    installments: 10,
    first_installment: first,
    status: "conferido",
    paid_by: { person_id: "p1", name: "Ana" },
    shares: [],
  });

  it("mostra as parcelas que faltam no lugar de 10x", async () => {
    mockApi({
      "GET /api/groups/g1/balance": () => jsonResponse(200, balanceOf([])),
      [`GET ${PURCHASES_PATH(NOW.getFullYear(), NOW.getMonth() + 1)}`]: () =>
        jsonResponse(200, [
          bought("a", "Geladeira", 3),
          bought("b", "Sofá", 10),
          bought("c", "Fogão", 1),
          bought("d", "Mesa"),
        ]),
    });
    renderBalance();
    const item = async (text: string) =>
      (await screen.findByText(text)).closest("li")!;
    expect(await item("Geladeira")).toHaveTextContent("parcelas 3 a 10");
    expect(await item("Geladeira")).not.toHaveTextContent("10x");
    expect(await item("Sofá")).toHaveTextContent("parcela 10 de 10");
    expect(await item("Fogão")).toHaveTextContent("10x");
    expect(await item("Mesa")).toHaveTextContent("10x");
  });
});
