import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { BillsSettings } from "./BillsSettings";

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
  {
    id: "m2",
    name: "Itaú",
    owner_id: "p2",
    kind: "debito",
    closing_day: null,
    due_day: null,
    aliases: [],
  },
];

const ALUGUEL = {
  id: "b1",
  name: "Aluguel",
  due_day: 10,
  amount_cents: 150000,
  payment_method_id: "m1",
  group_id: null,
  created_by_person_id: "p1",
  installments_total: null,
  start_year: null,
  start_month: null,
  active: true,
  shares: [],
  deletable: true,
};

const INTERNET = {
  id: "b2",
  name: "Internet",
  due_day: 5,
  amount_cents: null,
  payment_method_id: "m2",
  group_id: "g1",
  created_by_person_id: "p1",
  installments_total: null,
  start_year: null,
  start_month: null,
  active: true,
  shares: [
    { person_id: "p1", weight: 1 },
    { person_id: "p2", weight: 1 },
  ],
  deletable: false,
};

type Handler = (init: RequestInit) => Response;

function mockApi(
  extra: Record<string, Handler> = {},
  bills: unknown[] = [ALUGUEL],
) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (extra[key]) return Promise.resolve(extra[key](init));
    if (key === "GET /api/me")
      return Promise.resolve(
        jsonResponse(200, { email: "ana@example.com", person_id: "p1" }),
      );
    if (key === "GET /api/bills")
      return Promise.resolve(jsonResponse(200, bills));
    if (key === "GET /api/payment-methods")
      return Promise.resolve(jsonResponse(200, METHODS));
    if (key === "GET /api/groups")
      return Promise.resolve(
        jsonResponse(200, [{ id: "g1", name: "Casa", role: "dono" }]),
      );
    if (key === "GET /api/groups/g1")
      return Promise.resolve(jsonResponse(200, GROUP));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function bodyOf(fn: ReturnType<typeof mockApi>, method: string, path: string) {
  const call = fn.mock.calls.find(
    ([p, init]) => p === path && init?.method === method,
  );
  return JSON.parse(call![1]!.body as string);
}

function hasCall(fn: ReturnType<typeof mockApi>, method: string) {
  return fn.mock.calls.some(([, init]) => init?.method === method);
}

function itemOf(name: string) {
  return screen.getByText(name).closest("li") as HTMLElement;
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

describe("BillsSettings", () => {
  it("mostra as contas ativas com dia, valor, meio e grupo", async () => {
    mockApi({}, [ALUGUEL, INTERNET]);
    render(<BillsSettings />);
    expect(await screen.findByText("Aluguel")).toBeInTheDocument();
    expect(
      screen.getByText(/todo dia 10 · R\$\s?1\.500,00/),
    ).toBeInTheDocument();
    expect(screen.getByText("Meio: Nubank")).toBeInTheDocument();
    expect(screen.getByText(/todo dia 5 · varia/)).toBeInTheDocument();
    expect(screen.getByText(/Grupo: Casa/)).toBeInTheDocument();
  });

  it("cria uma conta fixa pessoal com o corpo exato", async () => {
    const created = {
      ...ALUGUEL,
      id: "b3",
      name: "Academia",
      amount_cents: 9990,
      due_day: 15,
    };
    const fn = mockApi({
      "POST /api/bills": () => jsonResponse(201, created),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Academia" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "15" },
    });
    fireEvent.change(screen.getByLabelText(/Valor em reais/), {
      target: { value: "99,90" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar conta" }));
    expect(await screen.findByText("Academia")).toBeInTheDocument();
    expect(bodyOf(fn, "POST", "/api/bills")).toEqual({
      name: "Academia",
      due_day: 15,
      amount_cents: 9990,
      payment_method_id: "m1",
      group_id: null,
      installments_total: null,
      start_year: null,
      start_month: null,
    });
  });

  it("cria uma conta com valor que varia (amount_cents null)", async () => {
    const fn = mockApi({
      "POST /api/bills": () =>
        jsonResponse(201, {
          ...ALUGUEL,
          id: "b4",
          name: "Luz",
          amount_cents: null,
          due_day: 20,
        }),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Luz" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "20" },
    });
    fireEvent.change(screen.getByLabelText("Tipo de valor"), {
      target: { value: "varia" },
    });
    expect(screen.queryByLabelText(/Valor em reais/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar conta" }));
    expect(await screen.findByText("Luz")).toBeInTheDocument();
    expect(bodyOf(fn, "POST", "/api/bills")).toMatchObject({
      name: "Luz",
      due_day: 20,
      amount_cents: null,
      group_id: null,
    });
  });

  it("cria conta de grupo com a divisão marcada", async () => {
    const fn = mockApi({
      "POST /api/bills": () =>
        jsonResponse(201, { ...INTERNET, id: "b5", name: "Gás" }),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Gás" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "8" },
    });
    fireEvent.change(screen.getByLabelText(/Valor em reais/), {
      target: { value: "120" },
    });
    const scope = await screen.findByRole("option", { name: "Casa" });
    fireEvent.change(scope.closest("select")!, { target: { value: "g1" } });
    expect(screen.getByRole("checkbox", { name: "Ana" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Beto" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar conta" }));
    expect(await screen.findByText("Gás")).toBeInTheDocument();
    expect(bodyOf(fn, "POST", "/api/bills")).toEqual({
      name: "Gás",
      due_day: 8,
      amount_cents: 12000,
      payment_method_id: "m1",
      group_id: "g1",
      installments_total: null,
      start_year: null,
      start_month: null,
      shares: [
        { person_id: "p1", weight: 1 },
        { person_id: "p2", weight: 1 },
      ],
    });
  });

  it("conta de grupo sem ninguém marcado não envia e avisa", async () => {
    const fn = mockApi();
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Gás" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "8" },
    });
    fireEvent.change(screen.getByLabelText(/Valor em reais/), {
      target: { value: "120" },
    });
    const scope = await screen.findByRole("option", { name: "Casa" });
    fireEvent.change(scope.closest("select")!, { target: { value: "g1" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Ana" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Beto" }));
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar conta" }));
    expect(
      await screen.findByText("Marque quem divide a conta."),
    ).toBeInTheDocument();
    expect(hasCall(fn, "POST")).toBe(false);
  });

  it("conta parcelada envia os três campos juntos", async () => {
    const fn = mockApi({
      "POST /api/bills": () =>
        jsonResponse(201, {
          ...ALUGUEL,
          id: "b6",
          name: "Celular",
          installments_total: 420,
          start_year: 2027,
          start_month: 5,
        }),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Celular" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "12" },
    });
    fireEvent.change(screen.getByLabelText(/Valor em reais/), {
      target: { value: "300" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "É parcelada" }));
    fireEvent.change(screen.getByLabelText(/Total de parcelas/), {
      target: { value: "420" },
    });
    fireEvent.change(screen.getByLabelText("Mês de início"), {
      target: { value: "5" },
    });
    fireEvent.change(screen.getByLabelText("Ano de início"), {
      target: { value: "2027" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar conta" }));
    expect(await screen.findByText("Celular")).toBeInTheDocument();
    expect(bodyOf(fn, "POST", "/api/bills")).toMatchObject({
      installments_total: 420,
      start_year: 2027,
      start_month: 5,
      group_id: null,
    });
  });

  it("dia de vencimento inválido não envia", async () => {
    const fn = mockApi();
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Luz" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "32" },
    });
    fireEvent.change(screen.getByLabelText(/Valor em reais/), {
      target: { value: "50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar conta" }));
    expect(
      await screen.findByText("O dia de vencimento vai de 1 a 31."),
    ).toBeInTheDocument();
    expect(hasCall(fn, "POST")).toBe(false);
  });

  it("mostra o erro da API e mantém o que foi digitado", async () => {
    mockApi({
      "POST /api/bills": () =>
        jsonResponse(422, { detail: "Meio de pagamento inválido" }),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Luz" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "20" },
    });
    fireEvent.change(screen.getByLabelText(/Valor em reais/), {
      target: { value: "50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar conta" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Meio de pagamento inválido",
    );
    expect(screen.getByLabelText("Nome")).toHaveValue("Luz");
    expect(screen.getByLabelText(/Dia de vencimento/)).toHaveValue(20);
  });

  it("sem meio de pagamento cadastrado, avisa onde cadastrar", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string) => {
        if (path === "/api/me")
          return Promise.resolve(
            jsonResponse(200, { email: "ana@example.com", person_id: "p1" }),
          );
        if (path === "/api/payment-methods")
          return Promise.resolve(jsonResponse(200, []));
        return Promise.resolve(jsonResponse(200, []));
      }),
    );
    render(<BillsSettings />);
    expect(
      await screen.findByText(/Cadastre em Mais › Meios de pagamento/),
    ).toBeInTheDocument();
  });

  it("edita sem mandar group_id e sem meio que não mudou", async () => {
    const fn = mockApi({
      "PATCH /api/bills/b1": () =>
        jsonResponse(200, { ...ALUGUEL, name: "Aluguel novo" }),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.click(
      within(itemOf("Aluguel")).getByRole("button", { name: "Editar" }),
    );
    expect(screen.getByLabelText("Nome")).toHaveValue("Aluguel");
    expect(screen.getByLabelText(/Valor em reais/)).toHaveValue("1500,00");
    expect(screen.queryByRole("checkbox", { name: "Ana" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Aluguel novo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
    expect(await screen.findByText("Aluguel novo")).toBeInTheDocument();
    const body = bodyOf(fn, "PATCH", "/api/bills/b1");
    expect(body).toEqual({
      name: "Aluguel novo",
      due_day: 10,
      amount_cents: 150000,
      installments_total: null,
      start_year: null,
      start_month: null,
    });
    expect(body).not.toHaveProperty("group_id");
    expect(body).not.toHaveProperty("payment_method_id");
  });

  it("edita conta de grupo de outra pessoa sem trocar o meio", async () => {
    const fn = mockApi(
      {
        "PATCH /api/bills/b2": () =>
          jsonResponse(200, { ...INTERNET, due_day: 6 }),
      },
      [INTERNET],
    );
    render(<BillsSettings />);
    await screen.findByText("Internet");
    fireEvent.click(
      within(itemOf("Internet")).getByRole("button", { name: "Editar" }),
    );
    expect(await screen.findByRole("checkbox", { name: "Ana" })).toBeChecked();
    expect(
      screen.getByRole("option", { name: "Itaú (de outra pessoa)" }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "6" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(hasCall(fn, "PATCH")).toBe(true));
    const body = bodyOf(fn, "PATCH", "/api/bills/b2");
    expect(body).not.toHaveProperty("payment_method_id");
    expect(body).not.toHaveProperty("group_id");
    expect(body.shares).toEqual([
      { person_id: "p1", weight: 1 },
      { person_id: "p2", weight: 1 },
    ]);
  });

  it("ao editar, deixa de fora da divisão quem saiu do grupo", async () => {
    const fn = mockApi(
      { "PATCH /api/bills/b2": () => jsonResponse(200, INTERNET) },
      [
        {
          ...INTERNET,
          shares: [...INTERNET.shares, { person_id: "p9", weight: 1 }],
        },
      ],
    );
    render(<BillsSettings />);
    await screen.findByText(/Grupo: Casa/);
    fireEvent.click(
      within(itemOf("Internet")).getByRole("button", { name: "Editar" }),
    );
    expect(screen.getByLabelText("Nome")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await waitFor(() => expect(hasCall(fn, "PATCH")).toBe(true));
    expect(bodyOf(fn, "PATCH", "/api/bills/b2").shares).toEqual(
      INTERNET.shares,
    );
  });

  it("encerrar pede confirmação e cancelar não apaga", async () => {
    const fn = mockApi({
      "DELETE /api/bills/b1": () => new Response(null, { status: 204 }),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.click(
      within(itemOf("Aluguel")).getByRole("button", { name: "Encerrar" }),
    );
    expect(
      screen.getByText(/Encerrar Aluguel\? Os pagamentos antigos ficam\./),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByText("Aluguel")).toBeInTheDocument();
    expect(hasCall(fn, "DELETE")).toBe(false);
  });

  it("encerrar confirmado tira a conta da lista", async () => {
    const fn = mockApi({
      "DELETE /api/bills/b1": () => new Response(null, { status: 204 }),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.click(
      within(itemOf("Aluguel")).getByRole("button", { name: "Encerrar" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Confirmar encerramento" }),
    );
    await waitFor(() => expect(screen.queryByText("Aluguel")).toBeNull());
    expect(hasCall(fn, "DELETE")).toBe(true);
  });

  it("erro ao encerrar aparece na própria conta", async () => {
    mockApi({
      "DELETE /api/bills/b1": () =>
        jsonResponse(404, { detail: "Conta não encontrada" }),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.click(
      within(itemOf("Aluguel")).getByRole("button", { name: "Encerrar" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Confirmar encerramento" }),
    );
    expect(await screen.findByText("Conta não encontrada")).toBeInTheDocument();
    expect(screen.getByText("Aluguel")).toBeInTheDocument();
  });

  const CLOSED = { ...ALUGUEL, id: "b7", name: "Academia", active: false };
  const withClosed = (closed: unknown[] = [CLOSED]) => ({
    "GET /api/bills?include_inactive=true": () =>
      jsonResponse(200, [ALUGUEL, ...closed]),
  });

  async function openClosed() {
    fireEvent.click(
      await screen.findByRole("button", { name: "Ver encerradas" }),
    );
    await screen.findByText("Academia");
  }

  it("ver encerradas mostra só as encerradas e reabre", async () => {
    const fn = mockApi({
      ...withClosed(),
      "PATCH /api/bills/b7": () =>
        jsonResponse(200, { ...CLOSED, active: true }),
    });
    render(<BillsSettings />);
    await openClosed();
    expect(screen.getAllByText("Aluguel")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Reabrir" }));
    expect(
      await screen.findByText("Nenhuma conta encerrada."),
    ).toBeInTheDocument();
    expect(bodyOf(fn, "PATCH", "/api/bills/b7")).toEqual({ active: true });
    expect(
      within(itemOf("Academia")).getByRole("button", { name: "Encerrar" }),
    ).toBeInTheDocument();
  });

  it("apagar pede confirmação e só então apaga de vez", async () => {
    const fn = mockApi({
      ...withClosed(),
      "DELETE /api/bills/b7/forever": () => new Response(null, { status: 204 }),
    });
    render(<BillsSettings />);
    await openClosed();
    fireEvent.click(
      within(itemOf("Academia")).getByRole("button", { name: "Apagar" }),
    );
    expect(screen.getByText(/Não tem volta/)).toBeInTheDocument();
    expect(hasCall(fn, "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Sim, apagar" }));
    await waitFor(() => expect(screen.queryByText("Academia")).toBeNull());
    expect(hasCall(fn, "DELETE")).toBe(true);
  });

  it("erro 409 ao apagar aparece na própria conta", async () => {
    mockApi({
      "DELETE /api/bills/b1/forever": () =>
        jsonResponse(409, { detail: "Esta conta já teve pagamento." }),
    });
    render(<BillsSettings />);
    await screen.findByText("Aluguel");
    fireEvent.click(
      within(itemOf("Aluguel")).getByRole("button", { name: "Apagar" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sim, apagar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Esta conta já teve pagamento.",
    );
    expect(itemOf("Aluguel")).toContainElement(screen.getByRole("alert"));
  });

  it("sem deletable não há botão de apagar", async () => {
    mockApi(withClosed([{ ...CLOSED, deletable: false }]), [INTERNET]);
    render(<BillsSettings />);
    await openClosed();
    expect(
      within(itemOf("Internet")).queryByRole("button", { name: "Apagar" }),
    ).toBeNull();
    expect(
      within(itemOf("Academia")).queryByRole("button", { name: "Apagar" }),
    ).toBeNull();
  });
});
