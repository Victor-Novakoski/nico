import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QuickForm } from "./QuickForm";
import type { PaymentMethod } from "../api";

const PEOPLE = [
  { id: "p1", name: "Ana" },
  { id: "p2", name: "Beto" },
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
      people={PEOPLE}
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

  it("dono começa na pessoa logada", () => {
    mockSettings(null);
    setup({ personId: "p2" });
    expect(owner$()).toHaveValue("p2");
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
      JSON.stringify({ methodId: "m3", ownerId: "p2" }),
    );
    mockSettings(null);
    setup();
    await waitFor(() => expect(method$()).toHaveValue("m3"));
    expect(owner$()).toHaveValue("p2");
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
    expect(owner$()).toHaveValue("p1");
  });

  it("tolera JSON inválido no armazenamento", async () => {
    localStorage.setItem("nico:quick-form:p1", "{quebrado");
    mockSettings(null);
    setup();
    expect(owner$()).toHaveValue("p1");
  });

  it("não sobrescreve a escolha da pessoa quando os dados chegam", async () => {
    mockSettings("m2");
    const { rerender } = setup({ methods: [], people: [] });
    rerender(
      <QuickForm
        personId="p1"
        methods={METHODS}
        people={PEOPLE}
        onSave={vi.fn()}
      />,
    );
    fireEvent.change(method$(), { target: { value: "m3" } });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(method$()).toHaveValue("m3");
  });

  it("segundo lançamento vem com meio e dono do anterior, inclusive remontando", async () => {
    mockSettings(null);
    const first = setup();
    fireEvent.change(method$(), { target: { value: "m3" } });
    fireEvent.change(owner$(), { target: { value: "p2" } });
    fill("12,50", "Pão");
    pendente();
    const status = await screen.findByRole("status");
    expect(status.textContent).toMatch(
      /Salvo como pendente: Pão \(R\$\s12,50\)/,
    );
    expect(screen.getByLabelText("Valor (R$)")).toHaveValue("");
    expect(screen.getByLabelText("Descrição")).toHaveValue("");
    expect(method$()).toHaveValue("m3");
    expect(owner$()).toHaveValue("p2");
    expect(screen.getByLabelText("Valor (R$)")).toHaveFocus();
    expect(first.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        totalCents: 1250,
        methodId: "m3",
        ownerId: "p2",
        installments: 1,
      }),
      "pendente",
    );
    first.unmount();
    mockSettings(null);
    setup();
    await waitFor(() => expect(method$()).toHaveValue("m3"));
    expect(owner$()).toHaveValue("p2");
  });

  it("a chave é separada por pessoa", async () => {
    mockSettings(null);
    setup({ personId: "p1" });
    fireEvent.change(method$(), { target: { value: "m3" } });
    fill("5", "Café");
    pendente();
    await screen.findByRole("status");
    expect(localStorage.getItem("nico:quick-form:p1")).toBe(
      JSON.stringify({ methodId: "m3", ownerId: "p1" }),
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
