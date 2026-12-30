import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import {
  DraftCard as Card,
  type DraftHandle,
  type DraftValues,
} from "./DraftCard";
import * as api from "../api";
import type { Category, GroupDetail } from "../api";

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

const METHODS = [
  {
    id: "m1",
    name: "Nubank",
    owner_id: "p1",
    kind: "credito" as const,
    closing_day: 5,
    due_day: 12,
    aliases: [],
    archived: false,
  },
  {
    id: "m2",
    name: "Pix",
    owner_id: "p1",
    kind: "pix" as const,
    closing_day: null,
    due_day: null,
    aliases: [],
    archived: false,
  },
];

const INITIAL: DraftValues = {
  description: "mercado",
  amount: "120,00",
  methodId: "m2",
  date: "2026-11-26",
  installments: "1",
};

function renderCard(
  sources: api.DraftSources,
  groups: GroupDetail[] = [GROUP],
  onSave = vi.fn(() => Promise.resolve()),
  extra: {
    missing?: string[];
    origin?: string;
    looksRecurring?: boolean;
  } = {},
) {
  const view = render(
    <DraftCard
      initial={INITIAL}
      sources={sources}
      {...extra}
      methods={METHODS}
      personId="p1"
      groups={groups}
      onSave={onSave}
    />,
  );
  openForm();
  return view;
}

/** O cartão com o formulário aberto e o botão de salvar, que fica na tela. */
function DraftCard(props: React.ComponentProps<typeof Card>) {
  const ref = createRef<DraftHandle>();
  return (
    <>
      <Card {...props} ref={ref} />
      <button onClick={() => void ref.current?.save("conferido")}>
        Conferido
      </button>
    </>
  );
}

function openForm() {
  for (const b of screen.queryAllByRole("button", { name: /^Ajustar / }))
    fireEvent.click(b);
}

describe("DraftCard", () => {
  beforeEach(() => localStorage.clear());

  it("avisa que parece conta fixa, no cartão aberto e no curto", () => {
    renderCard({}, [GROUP], undefined, { looksRecurring: true });
    expect(screen.getByText(/Parece conta fixa/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Pronto" }));
    expect(screen.getByText(/Parece conta fixa/)).toBeInTheDocument();
  });

  it("divisão dita na frase abre o cartão e pede com quem", () => {
    render(
      <Card
        initial={INITIAL}
        missing={["shares"]}
        methods={METHODS}
        personId="p1"
        groups={[GROUP]}
        onSave={vi.fn()}
      />,
    );
    expect(
      screen.getByText("Você falou em dividir: escolha com quem."),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("De quem é"), {
      target: { value: "g1" },
    });
    expect(screen.queryByText(/Você falou em dividir/)).toBeNull();
  });

  it("divisão sem grupo diz onde criar um", () => {
    renderCard({}, [], undefined, { missing: ["shares"] });
    expect(
      screen.getByText(/crie um grupo em Mais › Grupos/),
    ).toBeInTheDocument();
  });

  it("campo em missing fica inválido, com aviso e foco no primeiro", () => {
    renderCard({}, [GROUP], undefined, {
      missing: ["description", "amount"],
    });
    const desc = screen.getByLabelText("Descrição");
    expect(desc.getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByLabelText("Valor (R$)").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(screen.getAllByText("Não entendi, preencha.")).toHaveLength(2);
    expect(document.activeElement).toBe(desc);
    expect(
      screen.getByLabelText("Data").getAttribute("aria-invalid"),
    ).toBeNull();
  });

  it("campo chutado pela IA ganha destaque e aviso, sem ser inválido", () => {
    renderCard({ description: "ia" }, [GROUP], undefined, { origin: "groq" });
    const desc = screen.getByLabelText("Descrição");
    expect(desc.className).toContain("border-aviso");
    expect(desc.getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByText("Palpite da IA, confira.")).toBeTruthy();
  });

  it("cartão curto resume o gasto e só abre o formulário em Ajustar", () => {
    render(
      <Card
        initial={{ ...INITIAL, methodId: "m1", installments: "3" }}
        methods={METHODS}
        personId="p1"
        groups={[]}
        onSave={vi.fn()}
      />,
    );
    expect(screen.getByText(/120,00/)).toBeInTheDocument();
    expect(screen.getByText(/●○○ 3× R\$\s40,00/)).toBeInTheDocument();
    expect(screen.getByLabelText("Meio de pagamento")).toHaveValue("m1");
    expect(screen.queryByLabelText("Descrição")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ajustar mercado" }));
    expect(screen.getByLabelText("Descrição")).toHaveValue("mercado");
    fireEvent.click(screen.getByRole("button", { name: "Pronto" }));
    expect(screen.queryByLabelText("Descrição")).toBeNull();
  });

  it("parcela que não divide certo aparece como aproximada", () => {
    render(
      <Card
        initial={{
          ...INITIAL,
          amount: "100,00",
          methodId: "m1",
          installments: "3",
        }}
        methods={METHODS}
        personId="p1"
        groups={[]}
        onSave={vi.fn()}
      />,
    );
    expect(screen.getByText(/3× ~R\$\s33,33/)).toBeInTheDocument();
  });

  it("palpite da IA e meio faltando aparecem no cartão curto", () => {
    const onSave = vi.fn();
    const ref = createRef<DraftHandle>();
    render(
      <Card
        ref={ref}
        initial={{ ...INITIAL, methodId: "" }}
        sources={{ description: "ia" }}
        missing={["method_id"]}
        methods={METHODS}
        personId="p1"
        groups={[]}
        onSave={onSave}
      />,
    );
    expect(screen.getByText("Palpite da IA, confira.")).toBeInTheDocument();
    const method = screen.getByLabelText("Meio de pagamento");
    expect(method).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByLabelText("Descrição")).toBeNull();
  });

  it("mostra a origem: regras ou IA", () => {
    const { unmount } = renderCard({}, [GROUP], undefined, { origin: "rules" });
    expect(screen.getByText("Lido pelas regras")).toBeTruthy();
    unmount();
    renderCard({}, [GROUP], undefined, { origin: "groq" });
    expect(screen.getByText("Lido pela IA")).toBeTruthy();
  });

  it("meio vindo do padrão mostra o aviso e foca a escolha ao tocar", () => {
    renderCard({ method_id: "padrao" });
    const aviso = screen.getByRole("button", {
      name: "seu principal, você não disse",
    });
    fireEvent.click(aviso);
    expect(document.activeElement).toBe(
      screen.getByLabelText("Meio de pagamento"),
    );
  });

  it("meio vindo da frase não mostra aviso", () => {
    renderCard({ method_id: "frase" });
    expect(
      screen.queryByText("seu principal, você não disse"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Assumido pelo app, confira."),
    ).not.toBeInTheDocument();
  });

  it("pessoa vinda do padrão mantém o aviso genérico", () => {
    renderCard({ person_id: "padrao" });
    expect(screen.getByText("Assumido pelo app, confira.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("De quem é"), {
      target: { value: "g1" },
    });
    expect(
      screen.queryByText("Assumido pelo app, confira."),
    ).not.toBeInTheDocument();
  });

  it("sem grupos não há seletor nem aviso de pessoa", () => {
    renderCard({ person_id: "padrao" }, []);
    expect(screen.queryByLabelText("De quem é")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Assumido pelo app, confira."),
    ).not.toBeInTheDocument();
  });

  it("salva em grupo com as partes mudadas e avisa o grupo", async () => {
    const onSave = vi.fn(() => Promise.resolve());
    renderCard({}, [GROUP], onSave);
    fireEvent.change(screen.getByLabelText("De quem é"), {
      target: { value: "g1" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Mais partes para Beto" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    await screen.findByText(/Salvo como conferido: mercado .* em Casa/);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: {
          groupId: "g1",
          shares: [
            { person_id: "p1", weight: 1 },
            { person_id: "p2", weight: 2 },
          ],
        },
      }),
      "conferido",
    );
    expect(localStorage.getItem("nico:scope:p1")).toBe(
      JSON.stringify({ groupId: "g1" }),
    );
  });

  it("salvar um cartão em um grupo não muda o padrão dos outros abertos", async () => {
    const groups = [GROUP];
    const card = (key: string) => (
      <DraftCard
        key={key}
        initial={INITIAL}
        methods={METHODS}
        personId="p1"
        groups={groups}
        onSave={vi.fn(() => Promise.resolve())}
      />
    );
    const { rerender } = render(<>{[card("a"), card("b")]}</>);
    openForm();
    fireEvent.change(screen.getAllByLabelText("De quem é")[0], {
      target: { value: "g1" },
    });
    fireEvent.click(screen.getAllByRole("button", { name: "Conferido" })[0]);
    await screen.findByText(/Salvo como conferido/);
    rerender(<>{[card("a"), card("b")]}</>);
    expect(screen.getByLabelText("De quem é")).toHaveValue("");
  });

  it("grupo sem ninguém marcado não salva", () => {
    const onSave = vi.fn(() => Promise.resolve());
    renderCard({}, [GROUP], onSave);
    fireEvent.change(screen.getByLabelText("De quem é"), {
      target: { value: "g1" },
    });
    fireEvent.click(screen.getByLabelText("Ana"));
    fireEvent.click(screen.getByLabelText("Beto"));
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Marque quem participa.",
    );
    expect(onSave).not.toHaveBeenCalled();
    expect(
      screen.queryByText("seu principal, você não disse"),
    ).not.toBeInTheDocument();
  });

  it("mais de 48 parcelas mostra o aviso e não salva", () => {
    const onSave = vi.fn(() => Promise.resolve());
    render(
      <DraftCard
        initial={{ ...INITIAL, methodId: "m1", installments: "60" }}
        methods={METHODS}
        personId="p1"
        groups={[GROUP]}
        onSave={onSave}
      />,
    );
    openForm();
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Parcelas vão de 1 a 48.",
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("sem meios cadastrados mostra onde cadastrar e usa a mesma frase ao salvar", () => {
    const onSave = vi.fn(() => Promise.resolve());
    render(
      <DraftCard
        initial={{ ...INITIAL, methodId: "" }}
        methods={[]}
        personId="p1"
        groups={[GROUP]}
        onSave={onSave}
      />,
    );
    openForm();
    const frase =
      "Nenhum meio cadastrado. Cadastre em Mais › Meios de pagamento.";
    expect(screen.getByText(frase)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    expect(screen.getByRole("alert")).toHaveTextContent(frase);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("com meios cadastrados não mostra a frase de cadastro", () => {
    renderCard({});
    expect(
      screen.queryByText(
        "Nenhum meio cadastrado. Cadastre em Mais › Meios de pagamento.",
      ),
    ).not.toBeInTheDocument();
  });

  it("entrada não mostra meio nem parcelas e salva como entrada", async () => {
    const create = vi
      .spyOn(api, "createIncome")
      .mockResolvedValue({} as api.Income);
    const onSave = vi.fn(() => Promise.resolve());
    render(
      <DraftCard
        initial={{
          ...INITIAL,
          description: "salário",
          amount: "3000,00",
          kind: "entrada",
        }}
        methods={METHODS}
        personId="p1"
        groups={[GROUP]}
        onSave={onSave}
      />,
    );
    openForm();
    expect(screen.getByText("Entrada")).toBeTruthy();
    expect(screen.queryByLabelText("Meio de pagamento")).toBeNull();
    expect(screen.queryByLabelText("Parcelas")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    await screen.findByText(/Entrada salva como conferido/);
    expect(onSave).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith({
      id: expect.any(String),
      description: "salário",
      amount_cents: 300000,
      received_on: "2026-11-26",
      status: "conferido",
    });
  });
});

describe("DraftCard categoria", () => {
  beforeEach(() => localStorage.clear());

  function renderWith(
    props: Partial<React.ComponentProps<typeof DraftCard>> = {},
    onSave = vi.fn(() => Promise.resolve()),
  ) {
    render(
      <DraftCard
        initial={INITIAL}
        methods={METHODS}
        personId="p1"
        groups={[GROUP]}
        categories={TREE}
        onSave={onSave}
        {...props}
      />,
    );
    openForm();
    return onSave;
  }

  it("categoria e subcategoria escolhidas vão no salvar", async () => {
    const onSave = renderWith();
    fireEvent.change(screen.getByLabelText("Categoria"), {
      target: { value: "c1" },
    });
    fireEvent.change(screen.getByLabelText("Subcategoria"), {
      target: { value: "c1a" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    await screen.findByText(/Salvo como conferido/);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: "c1a" }),
      "conferido",
    );
  });

  it("só mostra categorias do escopo e limpa a que não serve mais", async () => {
    const onSave = renderWith();
    fireEvent.change(screen.getByLabelText("Categoria"), {
      target: { value: "c2" },
    });
    fireEvent.change(screen.getByLabelText("De quem é"), {
      target: { value: "g1" },
    });
    const select = screen.getByLabelText("Categoria");
    expect(select).toHaveValue("");
    expect(screen.queryByText("Lazer")).not.toBeInTheDocument();
    expect(screen.getByText("Contas da casa")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    await screen.findByText(/Salvo como conferido/);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: null }),
      "conferido",
    );
  });

  it("sem categorias o seletor some", () => {
    renderWith({ categories: [] });
    expect(screen.queryByLabelText("Categoria")).not.toBeInTheDocument();
  });

  it("entrada de dinheiro não tem categoria", () => {
    renderWith({ initial: { ...INITIAL, kind: "entrada" } });
    expect(screen.queryByLabelText("Categoria")).not.toBeInTheDocument();
  });

  it("sugestão vem marcada e some o aviso ao mudar", async () => {
    const onSave = renderWith({
      suggestion: { category_id: "c2", source: "historico" },
    });
    expect(screen.getByLabelText("Categoria")).toHaveValue("c2");
    expect(screen.getByText("Sugerida pelo histórico.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Categoria"), {
      target: { value: "c1" },
    });
    expect(
      screen.queryByText("Sugerida pelo histórico."),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    await screen.findByText(/Salvo como conferido/);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: "c1" }),
      "conferido",
    );
  });

  it("sugestão da IA mostra o palpite", () => {
    renderWith({ suggestion: { category_id: "c2", source: "ia" } });
    expect(screen.getByLabelText("Categoria")).toHaveValue("c2");
    expect(screen.getByText("Palpite da IA, confira.")).toBeInTheDocument();
  });

  it("sugestão de grupo num cartão pessoal não é aplicada", () => {
    renderWith({
      categories: [...TREE, cat("g-c1", "Casa", "g1")],
      suggestion: { category_id: "g-c1", source: "historico" },
    });
    expect(screen.getByLabelText("Categoria")).toHaveValue("");
    expect(
      screen.queryByText("Sugerida pelo histórico."),
    ).not.toBeInTheDocument();
  });

  it("trocar o escopo limpa a sugestão que não cabe", async () => {
    const onSave = renderWith({
      suggestion: { category_id: "c2", source: "historico" },
    });
    fireEvent.change(screen.getByLabelText("De quem é"), {
      target: { value: "g1" },
    });
    expect(screen.getByLabelText("Categoria")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("De quem é"), {
      target: { value: "" },
    });
    expect(screen.getByLabelText("Categoria")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));
    await screen.findByText(/Salvo como conferido/);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ categoryId: null }),
      "conferido",
    );
  });
});

describe("DraftCard entrada que repete", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 26, 12) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function mockIncome() {
    return {
      once: vi.spyOn(api, "createIncome").mockResolvedValue({} as api.Income),
      create: vi
        .spyOn(api, "createRecurringIncome")
        .mockResolvedValue({ id: "r1" } as api.RecurringIncome),
      update: vi
        .spyOn(api, "updateRecurringIncome")
        .mockResolvedValue({ id: "r1" } as api.RecurringIncome),
      mark: vi
        .spyOn(api, "markIncomeReceived")
        .mockResolvedValue({} as api.Income),
    };
  }

  function renderSalary(
    values: Partial<DraftValues> = {},
    props: Partial<React.ComponentProps<typeof Card>> = {},
  ) {
    render(
      <DraftCard
        initial={{
          ...INITIAL,
          description: "salário",
          amount: "3000,00",
          date: "2026-11-10",
          kind: "entrada",
          repeats: true,
          day: "10",
          ...values,
        }}
        methods={METHODS}
        personId="p1"
        groups={[]}
        onSave={vi.fn(() => Promise.resolve())}
        {...props}
      />,
    );
  }
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));

  it("cadastra a renda fixa e marca o mês como recebido", async () => {
    const calls = mockIncome();
    renderSalary();
    expect(
      screen.getByText(/Entra como recebida em 10\/11/),
    ).toBeInTheDocument();
    save();
    await screen.findByText(/Renda fixa salva, todo dia 10/);
    expect(calls.create).toHaveBeenCalledWith({
      name: "salário",
      day: 10,
      amount_cents: 300000,
    });
    expect(calls.mark).toHaveBeenCalledWith(
      "r1",
      2026,
      11,
      300000,
      "2026-11-10",
    );
    expect(calls.once).not.toHaveBeenCalled();
  });

  it("o que ainda não caiu fica só previsto", async () => {
    const calls = mockIncome();
    renderSalary({ date: "2026-11-30", day: "30" });
    expect(screen.getByText(/Fica prevista para 30\/11/)).toBeInTheDocument();
    save();
    await screen.findByText(/Renda fixa salva/);
    expect(calls.create).toHaveBeenCalledOnce();
    expect(calls.mark).not.toHaveBeenCalled();
  });

  it("desligado, salva só desta vez", async () => {
    const calls = mockIncome();
    renderSalary();
    fireEvent.click(screen.getByRole("switch", { name: /Repete todo mês/ }));
    save();
    await screen.findByText(/Entrada salva como conferido/);
    expect(calls.once).toHaveBeenCalledOnce();
    expect(calls.create).not.toHaveBeenCalled();
  });

  it("entrada comum pode virar fixa, com o dia em que caiu", () => {
    renderSalary({ repeats: false, day: "" });
    fireEvent.click(screen.getByRole("switch", { name: /Repete todo mês/ }));
    expect(screen.getByLabelText("Dia em que cai todo mês")).toHaveValue("10");
  });

  it("sem o dia, não salva e diz o que falta", async () => {
    const calls = mockIncome();
    renderSalary({ day: "" }, { missing: ["recurring_day"] });
    expect(screen.getByText(/O dia útil muda/)).toBeInTheDocument();
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent("de 1 a 31");
    expect(calls.create).not.toHaveBeenCalled();
  });

  it("falhou ao marcar: tentar de novo não cadastra outra", async () => {
    const calls = mockIncome();
    calls.mark.mockRejectedValueOnce(new TypeError("rede"));
    renderSalary();
    save();
    await screen.findByRole("alert");
    save();
    await screen.findByText(/Renda fixa salva/);
    expect(calls.create).toHaveBeenCalledOnce();
    expect(calls.mark).toHaveBeenCalledTimes(2);
  });

  it("gasto não oferece repetição", () => {
    renderSalary({ kind: "gasto" });
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });
});

describe("compra em andamento", () => {
  beforeEach(() => localStorage.clear());

  function renderOngoing(values: Partial<DraftValues>, missing: string[] = []) {
    const onSave = vi.fn(() => Promise.resolve());
    render(
      <DraftCard
        initial={{
          ...INITIAL,
          methodId: "m1",
          installments: "10",
          current: "9",
          amountIs: "parcela",
          ...values,
        }}
        missing={missing}
        methods={METHODS}
        personId="p1"
        groups={[]}
        onSave={onSave}
      />,
    );
    return onSave;
  }
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "Conferido" }));

  it("mostra a parcela atual e manda com o valor da parcela", async () => {
    const onSave = renderOngoing({});
    expect(
      screen.getByText(/parcela 9 de 10, R\$\s120,00 cada/),
    ).toBeInTheDocument();
    save();
    expect(await screen.findByText(/por parcela/)).toBeInTheDocument();
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        totalCents: 12000,
        installments: 10,
        firstInstallment: 9,
        amountIs: "parcela",
      }),
      "conferido",
    );
  });

  it("dá para dizer que o valor é o total da compra", async () => {
    const onSave = renderOngoing({});
    openForm();
    fireEvent.change(screen.getByLabelText("O valor é"), {
      target: { value: "total" },
    });
    save();
    await screen.findByText(/Salvo como/);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ amountIs: "total" }),
      "conferido",
    );
  });

  it("sem a parcela atual, pede para preencher e não salva", async () => {
    const onSave = renderOngoing({ current: "" }, ["first_installment"]);
    expect(screen.getByLabelText("Parcela atual")).toHaveFocus();
    expect(screen.getByText("Não entendi, preencha.")).toBeInTheDocument();
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent("de 1 a 10");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("à vista não tem parcela atual", async () => {
    const onSave = renderOngoing({ methodId: "m2" });
    save();
    await screen.findByText(/Salvo como/);
    expect(onSave).toHaveBeenCalledWith(
      expect.not.objectContaining({ firstInstallment: 9 }),
      "conferido",
    );
  });
});
