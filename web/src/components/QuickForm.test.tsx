import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QuickForm } from "./QuickForm";
import type { Category, GroupDetail, PaymentMethod } from "../api";

const GROUP: GroupDetail = {
  id: "g1",
  name: "Casa",
  role: "dono",
  members: [
    { id: "p1", name: "Ana", role: "dono" },
    { id: "p2", name: "Beto", role: "membro" },
  ],
  my_privacy: { show_expenses: "todos", show_income: false },
};

function cat(
  id: string,
  name: string,
  groupId: string | null = null,
  children: Category[] = [],
): Category {
  return {
    id,
    name,
    parent_id: null,
    group_id: groupId,
    children: children.map((c) => ({ ...c, parent_id: id, group_id: groupId })),
  };
}

const TREE = [
  cat("c1", "Mercado", null, [cat("c1a", "Feira")]),
  cat("c2", "Lazer"),
  cat("g1c", "Contas da casa", "g1"),
];

function method(id: string, name: string, kind: PaymentMethod["kind"]) {
  return {
    id,
    name,
    owner_id: "p1",
    kind,
    closing_day: null,
    due_day: null,
    aliases: [],
    archived: false,
  } as PaymentMethod;
}

const METHODS = [
  method("m1", "Cartão A", "credito"),
  method("m2", "Cartão B", "credito"),
  method("m3", "Pix", "pix"),
];

function mockSettings(principal: string | null | "fail") {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve(
        principal === "fail"
          ? new Response("{}", { status: 500 })
          : new Response(
              JSON.stringify({
                default_method_id: principal,
                ai_enabled: false,
              }),
              { status: 200 },
            ),
      ),
    ),
  );
}

type Props = Partial<React.ComponentProps<typeof QuickForm>>;

function setup(props: Props = {}) {
  const onSave = props.onSave ?? vi.fn().mockResolvedValue(undefined);
  const ui = (
    <QuickForm
      personId="p1"
      methods={METHODS}
      groups={[GROUP]}
      onSave={onSave}
      {...props}
    />
  );
  return { onSave, ...render(ui), ui };
}

const method$ = () => screen.getByLabelText("Meio de pagamento");
const owner$ = () => screen.getByLabelText("De quem é");

function fill(amount: string, description: string) {
  fireEvent.change(screen.getByLabelText("Valor (R$)"), {
    target: { value: amount },
  });
  fireEvent.change(screen.getByLabelText("Descrição"), {
    target: { value: description },
  });
}

function pendente() {
  fireEvent.click(screen.getByRole("button", { name: "Salvar como pendente" }));
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("QuickForm", () => {
  it("valor tem teclado decimal e recebe o foco", () => {
    mockSettings(null);
    setup();
    const amount = screen.getByLabelText("Valor (R$)");
    expect(amount).toHaveAttribute("inputmode", "decimal");
    expect(amount).toHaveFocus();
  });

  it("data é hoje, em horário local", () => {
    mockSettings(null);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 11, 23, 30));
    try {
      setup();
      expect(screen.getByLabelText("Data")).toHaveValue("2026-12-11");
    } finally {
      vi.useRealTimers();
    }
  });

  it("parcelas só aparecem no crédito", async () => {
    mockSettings(null);
    setup();
    expect(screen.queryByLabelText("Parcelas")).toBeNull();
    fireEvent.change(method$(), { target: { value: "m1" } });
    expect(screen.getByLabelText("Parcelas")).toHaveValue(1);
    fireEvent.change(method$(), { target: { value: "m3" } });
    expect(screen.queryByLabelText("Parcelas")).toBeNull();
  });

  it("48 parcelas passam", async () => {
    mockSettings(null);
    const { onSave } = setup();
    fill("10", "tv");
    fireEvent.change(method$(), { target: { value: "m1" } });
    fireEvent.change(screen.getByLabelText("Parcelas"), {
      target: { value: "48" },
    });
    pendente();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ installments: 48 }),
      "pendente",
    );
  });

  it("49 parcelas mostram a mensagem e não saem", () => {
    mockSettings(null);
    const { onSave } = setup();
    fill("10", "tv");
    fireEvent.change(method$(), { target: { value: "m1" } });
    fireEvent.change(screen.getByLabelText("Parcelas"), {
      target: { value: "49" },
    });
    pendente();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Parcelas vão de 1 a 48.",
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("meio à vista não é barrado pelo teto", async () => {
    mockSettings(null);
    const { onSave } = setup();
    fill("10", "pão");
    fireEvent.change(method$(), { target: { value: "m1" } });
    fireEvent.change(screen.getByLabelText("Parcelas"), {
      target: { value: "49" },
    });
    fireEvent.change(method$(), { target: { value: "m3" } });
    pendente();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ installments: 1 }),
      "pendente",
    );
  });

  it("começa em só meu e sem grupos não mostra o seletor", () => {
    mockSettings(null);
    const { unmount } = setup();
    expect(owner$()).toHaveValue("");
    unmount();
    setup({ groups: [] });
    expect(screen.queryByLabelText("De quem é")).toBeNull();
  });

  it("salva só meu sem grupo", async () => {
    mockSettings(null);
    const { onSave } = setup();
    fireEvent.change(method$(), { target: { value: "m3" } });
    fill("5", "Café");
    pendente();
    await screen.findByRole("status");
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { groupId: null, shares: [] } }),
      "pendente",
    );
  });

  it("grupo sem ninguém marcado não salva", () => {
    mockSettings(null);
    const { onSave } = setup();
    fireEvent.change(method$(), { target: { value: "m3" } });
    fireEvent.change(owner$(), { target: { value: "g1" } });
    fireEvent.click(screen.getByLabelText("Ana"));
    fireEvent.click(screen.getByLabelText("Beto"));
    fill("5", "Café");
    pendente();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Marque quem participa.",
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("lembra o último grupo, com as partes iguais de novo", async () => {
    mockSettings(null);
    const first = setup();
    fireEvent.change(method$(), { target: { value: "m3" } });
    fireEvent.change(owner$(), { target: { value: "g1" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Mais partes para Beto" }),
    );
    fill("5", "Café");
    pendente();
    const status = await screen.findByRole("status");
    expect(status.textContent).toMatch(/Salvo como pendente: Café .* em Casa/);
    expect(first.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: {
          groupId: "g1",
          shares: [
            { person_id: "p1", weight: 1 },
            { person_id: "p2", weight: 2 },
          ],
        },
      }),
      "pendente",
    );
    expect(owner$()).toHaveValue("g1");
    expect(screen.getByText("Partes iguais")).toBeInTheDocument();
    first.unmount();
    mockSettings(null);
    setup();
    expect(owner$()).toHaveValue("g1");
  });

  it("grupos que chegam depois entram no último escolhido, sem trocar a escolha da pessoa", () => {
    mockSettings(null);
    localStorage.setItem("nico:scope:p1", JSON.stringify({ groupId: "g1" }));
    const { rerender } = setup({ groups: [] });
    expect(screen.queryByLabelText("De quem é")).toBeNull();
    const again = (groups: GroupDetail[]) => (
      <QuickForm
        personId="p1"
        methods={METHODS}
        groups={groups}
        onSave={vi.fn()}
      />
    );
    rerender(again([GROUP]));
    expect(owner$()).toHaveValue("g1");
    fireEvent.change(owner$(), { target: { value: "" } });
    rerender(again([{ ...GROUP }]));
    expect(owner$()).toHaveValue("");
  });

  it("ignora ownerId de um valor antigo", () => {
    mockSettings(null);
    localStorage.setItem(
      "nico:quick-form:p1",
      JSON.stringify({ methodId: "m3", ownerId: "p2" }),
    );
    setup();
    expect(owner$()).toHaveValue("");
  });

  it("sem principal nem lembrado, o meio é Escolha…", async () => {
    mockSettings("fail");
    setup();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(method$()).toHaveValue("");
  });

  it("principal vem escolhido", async () => {
    mockSettings("m2");
    setup();
    await waitFor(() => expect(method$()).toHaveValue("m2"));
  });

  it("principal ganha do último usado", async () => {
    localStorage.setItem(
      "nico:quick-form:p1",
      JSON.stringify({ methodId: "m3", ownerId: "p1" }),
    );
    mockSettings("m2");
    setup();
    await waitFor(() => expect(method$()).toHaveValue("m2"));
  });

  it("sem principal, vale o último usado", async () => {
    localStorage.setItem(
      "nico:quick-form:p1",
      JSON.stringify({ methodId: "m3" }),
    );
    mockSettings(null);
    setup();
    await waitFor(() => expect(method$()).toHaveValue("m3"));
  });

  it("ignora meio e dono lembrados que não existem mais", async () => {
    localStorage.setItem(
      "nico:quick-form:p1",
      JSON.stringify({ methodId: "sumiu", ownerId: "sumiu" }),
    );
    mockSettings("sumiu2");
    setup();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(method$()).toHaveValue("");
  });

  it("tolera JSON inválido no armazenamento", async () => {
    localStorage.setItem("nico:quick-form:p1", "{quebrado");
    mockSettings(null);
    setup();
    expect(owner$()).toHaveValue("");
  });

  it("não sobrescreve a escolha da pessoa quando os dados chegam", async () => {
    mockSettings("m2");
    const { rerender } = setup({ methods: [], groups: [] });
    rerender(
      <QuickForm
        personId="p1"
        methods={METHODS}
        groups={[GROUP]}
        onSave={vi.fn()}
      />,
    );
    fireEvent.change(method$(), { target: { value: "m3" } });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(method$()).toHaveValue("m3");
  });

  it("segundo lançamento vem com o meio do anterior, inclusive remontando", async () => {
    mockSettings(null);
    const first = setup();
    fireEvent.change(method$(), { target: { value: "m3" } });
    fill("12,50", "Pão");
    pendente();
    const status = await screen.findByRole("status");
    expect(status.textContent).toMatch(
      /Salvo como pendente: Pão \(R\$\s12,50\)/,
    );
    expect(screen.getByLabelText("Valor (R$)")).toHaveValue("");
    expect(screen.getByLabelText("Descrição")).toHaveValue("");
    expect(method$()).toHaveValue("m3");
    expect(screen.getByLabelText("Valor (R$)")).toHaveFocus();
    expect(first.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        totalCents: 1250,
        methodId: "m3",
        installments: 1,
      }),
      "pendente",
    );
    first.unmount();
    mockSettings(null);
    setup();
    await waitFor(() => expect(method$()).toHaveValue("m3"));
  });

  it("a chave é separada por pessoa", async () => {
    mockSettings(null);
    setup({ personId: "p1" });
    fireEvent.change(method$(), { target: { value: "m3" } });
    fill("5", "Café");
    pendente();
    await screen.findByRole("status");
    expect(localStorage.getItem("nico:quick-form:p1")).toBe(
      JSON.stringify({ methodId: "m3" }),
    );
    expect(localStorage.getItem("nico:quick-form:p2")).toBeNull();
  });

  it("erro ao salvar não lembra nem limpa", async () => {
    mockSettings(null);
    setup({ onSave: vi.fn().mockRejectedValue(new Error("falhou")) });
    fireEvent.change(method$(), { target: { value: "m3" } });
    fill("5", "Café");
    pendente();
    await screen.findByRole("alert");
    expect(localStorage.getItem("nico:quick-form:p1")).toBeNull();
    expect(screen.getByLabelText("Valor (R$)")).toHaveValue("5");
    expect(screen.getByLabelText("Descrição")).toHaveValue("Café");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("valida valor, descrição e meio", async () => {
    mockSettings(null);
    const { onSave } = setup();
    pendente();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Informe um valor maior que zero.",
    );
    fill("5", "");
    pendente();
    expect(screen.getByRole("alert")).toHaveTextContent("Informe a descrição.");
    fill("5", "Café");
    pendente();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Escolha o meio de pagamento.",
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("toque duplo salva uma vez só", async () => {
    mockSettings(null);
    const onSave = vi.fn(() => new Promise<void>((r) => setTimeout(r, 10)));
    setup({ onSave });
    fireEvent.change(method$(), { target: { value: "m3" } });
    fill("5", "Café");
    pendente();
    pendente();
    await screen.findByRole("status");
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});

describe("QuickForm categoria", () => {
  it("sem categorias o seletor some", () => {
    mockSettings(null);
    setup();
    expect(screen.queryByLabelText("Categoria")).not.toBeInTheDocument();
  });

  it("categoria e subcategoria vão no salvar e limpam depois", async () => {
    mockSettings(null);
    const { onSave } = setup({ categories: TREE });
    fireEvent.change(method$(), { target: { value: "m3" } });
    fill("5", "Café");
    fireEvent.change(screen.getByLabelText("Categoria"), {
      target: { value: "c1" },
    });
    fireEvent.change(screen.getByLabelText("Subcategoria"), {
      target: { value: "c1a" },
    });
    pendente();
    await screen.findByRole("status");
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: "c1a" }),
      "pendente",
    );
    expect(screen.getByLabelText("Categoria")).toHaveValue("");
  });

  it("trocar de escopo limpa a categoria incompatível", async () => {
    mockSettings(null);
    const { onSave } = setup({ categories: TREE });
    fireEvent.change(method$(), { target: { value: "m3" } });
    fill("5", "Café");
    fireEvent.change(screen.getByLabelText("Categoria"), {
      target: { value: "c2" },
    });
    fireEvent.change(owner$(), { target: { value: "g1" } });
    expect(screen.getByLabelText("Categoria")).toHaveValue("");
    expect(screen.queryByText("Lazer")).not.toBeInTheDocument();
    pendente();
    await screen.findByRole("status");
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: null }),
      "pendente",
    );
  });
});

describe("QuickForm compra em andamento", () => {
  const box = () => screen.queryByLabelText("Já está em andamento");
  const parcels = (value: string) =>
    fireEvent.change(screen.getByLabelText("Parcelas"), {
      target: { value },
    });
  const current = (value: string) =>
    fireEvent.change(screen.getByLabelText("Parcela atual"), {
      target: { value },
    });

  function ongoing() {
    mockSettings(null);
    const view = setup();
    fill("50", "Geladeira");
    fireEvent.change(method$(), { target: { value: "m1" } });
    parcels("10");
    fireEvent.click(box()!);
    return view;
  }

  it("a caixa só aparece no crédito com 2 parcelas ou mais", () => {
    mockSettings(null);
    setup();
    expect(box()).toBeNull();
    fireEvent.change(method$(), { target: { value: "m1" } });
    expect(box()).toBeNull();
    parcels("2");
    expect(box()).not.toBeChecked();
    fireEvent.change(method$(), { target: { value: "m3" } });
    expect(box()).toBeNull();
  });

  it("começa em 2, valor da parcela, e diz o que vai lançar", () => {
    ongoing();
    expect(screen.getByLabelText("Parcela atual")).toHaveValue(2);
    expect(screen.getByLabelText("O valor é")).toHaveValue("parcela");
    current("3");
    expect(
      screen.getByText(
        "Lança as parcelas 3 a 10, em 8 faturas. A parcela 3 entra na fatura aberta na data.",
      ),
    ).toBeInTheDocument();
    current("10");
    expect(
      screen.getByText(/Lança a parcela 10, em 1 fatura\./),
    ).toBeInTheDocument();
  });

  it("com a caixa ligada manda os campos novos e limpa depois de salvar", async () => {
    const { onSave } = ongoing();
    current("3");
    pendente();
    const status = await screen.findByRole("status");
    expect(status.textContent).toMatch(/R\$\s50,00 por parcela/);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        totalCents: 5000,
        installments: 10,
        firstInstallment: 3,
        amountIs: "parcela",
      }),
      "pendente",
    );
    expect(box()).toBeNull();
    parcels("10");
    expect(box()).not.toBeChecked();
  });

  it("com o valor total, manda total e não diz por parcela", async () => {
    const { onSave } = ongoing();
    fireEvent.change(screen.getByLabelText("O valor é"), {
      target: { value: "total" },
    });
    pendente();
    const status = await screen.findByRole("status");
    expect(status.textContent).not.toMatch(/por parcela/);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ firstInstallment: 2, amountIs: "total" }),
      "pendente",
    );
  });

  it("sem marcar a caixa não manda os campos novos", async () => {
    const { onSave } = ongoing();
    fireEvent.click(box()!);
    pendente();
    await screen.findByRole("status");
    const input = vi.mocked(onSave).mock.calls[0][0];
    expect(input).not.toHaveProperty("firstInstallment");
    expect(input).not.toHaveProperty("amountIs");
  });

  it.each(["", "1", "11", "2.5"])("parcela atual %j não passa", (value) => {
    const { onSave } = ongoing();
    current(value);
    pendente();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A parcela atual vai de 2 a 10.",
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("trocar para meio à vista desliga a caixa", () => {
    ongoing();
    fireEvent.change(method$(), { target: { value: "m3" } });
    fireEvent.change(method$(), { target: { value: "m1" } });
    expect(box()).not.toBeChecked();
  });

  it("trocar para 1 parcela desliga a caixa; digitar 12 não", () => {
    ongoing();
    parcels("1");
    parcels("12");
    expect(box()).toBeChecked();
    parcels("1");
    fireEvent.blur(screen.getByLabelText("Parcelas"));
    parcels("10");
    expect(box()).not.toBeChecked();
  });

  describe("entrada", () => {
    function mockIncomes(failFirstPayment = false) {
      let fail = failFirstPayment;
      const fn = vi.fn((url: string, init?: RequestInit) => {
        const reply = (body: unknown, status = 200) =>
          Promise.resolve(new Response(JSON.stringify(body), { status }));
        if (url.endsWith("/api/me/settings"))
          return reply({ default_method_id: null, ai_enabled: false });
        if (init?.method === "PUT" && fail) {
          fail = false;
          return reply({}, 500);
        }
        return reply({ id: "r1" }, 201);
      });
      vi.stubGlobal("fetch", fn);
      const sent = () =>
        fn.mock.calls
          .filter(([, init]) => init?.method && init.method !== "GET")
          .map(([url, init]) => ({
            call: `${init!.method} ${url}`,
            body: JSON.parse(String(init!.body)),
          }));
      return { sent };
    }

    const chooseIncome = () =>
      fireEvent.click(screen.getByRole("button", { name: "Entrada" }));

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(2026, 11, 11, 10, 0));
    });
    afterEach(() => vi.useRealTimers());

    it("começa em gasto; entrada pede só descrição, valor, data e repetição", () => {
      mockIncomes();
      setup({ categories: TREE });
      expect(screen.getByRole("button", { name: "Gasto" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      expect(method$()).toBeInTheDocument();
      fill("100", "Bico");
      chooseIncome();
      expect(screen.getByLabelText("Valor (R$)")).toHaveValue("100");
      expect(screen.getByLabelText("Descrição")).toHaveValue("Bico");
      expect(screen.getByLabelText("Data")).toBeInTheDocument();
      expect(screen.getByLabelText("Repete todo mês")).toBeInTheDocument();
      for (const label of ["Meio de pagamento", "De quem é", "Categoria"])
        expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
    });

    it("salva a avulsa como pendente, limpa e avisa", async () => {
      const { sent } = mockIncomes();
      const onIncomeSaved = vi.fn();
      const { onSave } = setup({ onIncomeSaved });
      chooseIncome();
      fill("250,50", " Bico ");
      pendente();
      expect(await screen.findByRole("status")).toHaveTextContent(
        /Entrada salva como pendente: Bico \(R\$\s250,50\)/,
      );
      expect(sent()).toEqual([
        {
          call: "POST /api/incomes",
          body: {
            id: expect.any(String),
            description: "Bico",
            amount_cents: 25050,
            received_on: "2026-12-11",
            status: "pendente",
          },
        },
      ]);
      expect(onIncomeSaved).toHaveBeenCalledWith("pendente");
      expect(onSave).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Valor (R$)")).toHaveValue("");

      // Outra igual é outra entrada: o id muda.
      fill("250,50", "Bico");
      pendente();
      await waitFor(() => expect(sent()).toHaveLength(2));
      expect(sent()[1].body.id).not.toBe(sent()[0].body.id);
    });

    it("salário que repete vira renda fixa e o mês entra como recebido", async () => {
      const { sent } = mockIncomes(true);
      const onIncomeSaved = vi.fn();
      setup({ onIncomeSaved });
      chooseIncome();
      fill("3000", "Salário");
      fireEvent.click(screen.getByLabelText("Repete todo mês"));
      fireEvent.change(screen.getByLabelText("Dia em que cai todo mês"), {
        target: { value: "5" },
      });
      const save = () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Salvar renda fixa" }),
        );
      save();
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      // Tentar de novo não cadastra outra renda.
      save();
      expect(await screen.findByRole("status")).toHaveTextContent(
        /Renda fixa salva, todo dia 5: Salário/,
      );
      const posts = sent().filter((s) => s.call.startsWith("POST"));
      expect(posts).toHaveLength(1);
      expect(posts[0].body).toEqual({
        name: "Salário",
        day: 5,
        amount_cents: 300000,
      });
      expect(onIncomeSaved).toHaveBeenCalledWith("conferido");
    });

    it("sem valor, sem descrição ou com dia errado não envia", () => {
      const { sent } = mockIncomes();
      setup();
      chooseIncome();
      pendente();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Informe um valor maior que zero.",
      );
      fill("10", "");
      pendente();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Informe a descrição.",
      );
      fill("10", "Bico");
      fireEvent.click(screen.getByLabelText("Repete todo mês"));
      fireEvent.change(screen.getByLabelText("Dia em que cai todo mês"), {
        target: { value: "32" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Salvar renda fixa" }),
      );
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Diga em que dia cai, de 1 a 31.",
      );
      expect(sent()).toEqual([]);
    });
  });
});
