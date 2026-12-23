import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Incomes } from "../pages/Incomes";
import type { MonthIncomeExtra } from "../api";
import { IncomeSheet } from "./IncomeSheet";

const SALE: MonthIncomeExtra = {
  id: "e1",
  description: "Venda de bicicleta",
  amount_cents: 45000,
  received_on: "2026-11-10",
  status: "conferido",
};

function mockApi(status = 200, body: unknown = {}) {
  const fn = vi.fn((_path: string, init?: RequestInit) =>
    Promise.resolve(
      new Response(
        init?.method === "DELETE" && status === 200
          ? null
          : JSON.stringify(body),
        { status: init?.method === "DELETE" && status === 200 ? 204 : status },
      ),
    ),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

const sent = (fn: ReturnType<typeof mockApi>, method: string) =>
  fn.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([path, init]) => ({
      path,
      body: init?.body ? JSON.parse(init.body as string) : null,
    }));

function open(target: MonthIncomeExtra | "new") {
  const onClose = vi.fn();
  const onChanged = vi.fn();
  render(
    <IncomeSheet
      target={target}
      defaultDate="2026-11-25"
      onClose={onClose}
      onChanged={onChanged}
    />,
  );
  return { onClose, onChanged };
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("IncomeSheet", () => {
  it("adiciona já conferida e repete o mesmo id depois de um erro", async () => {
    const fn = mockApi(500);
    const { onClose, onChanged } = open("new");
    click("Adicionar");
    expect(screen.getByRole("alert")).toHaveTextContent("descrição");
    type("Descrição", " Freela ");
    click("Adicionar");
    expect(screen.getByRole("alert")).toHaveTextContent("valor");
    type("Valor (R$)", "1.250,50");
    click("Adicionar");
    await waitFor(() => expect(sent(fn, "POST")).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Adicionar" })).toBeEnabled(),
    );
    expect(onClose).not.toHaveBeenCalled();
    click("Adicionar");
    await waitFor(() => expect(sent(fn, "POST")).toHaveLength(2));
    const [first, second] = sent(fn, "POST");
    expect(first.body).toEqual({
      id: expect.any(String),
      description: "Freela",
      amount_cents: 125050,
      received_on: "2026-11-25",
      status: "conferido",
    });
    expect(second.body.id).toBe(first.body.id);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("edita mandando só o que mudou", async () => {
    const fn = mockApi();
    const { onClose, onChanged } = open(SALE);
    expect(screen.queryByRole("button", { name: "Conferir" })).toBeNull();
    type("Valor (R$)", "400");
    click("Salvar");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent(fn, "PATCH")).toEqual([
      { path: "/api/incomes/e1", body: { amount_cents: 40000 } },
    ]);
    expect(onChanged).toHaveBeenCalledWith("2026-11-10");
  });

  it("pendente dá para conferir", async () => {
    const fn = mockApi();
    const { onClose } = open({ ...SALE, status: "pendente" });
    click("Conferir");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent(fn, "PATCH")[0].body).toEqual({ status: "conferido" });
  });

  it("só apaga depois de confirmar", async () => {
    const fn = mockApi();
    const { onClose, onChanged } = open(SALE);
    click("Apagar entrada");
    click("Não apagar");
    click("Apagar entrada");
    expect(sent(fn, "DELETE")).toHaveLength(0);
    click("Sim, apagar");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent(fn, "DELETE")[0].path).toBe("/api/incomes/e1");
    expect(onChanged).toHaveBeenCalled();
  });
});

describe("na tela de entradas", () => {
  const MONTH = {
    year: 2026,
    month: 11,
    recurring: [],
    extras: [SALE],
    received_cents: 45000,
    expected_cents: 45000,
    spending_cents: 0,
    leftover_cents: 45000,
    estimated: false,
    people: [],
    groups: [],
  };
  const PERIOD = { year: 2026, month: 11 };

  it("busca o mês de novo depois de apagar", async () => {
    const fn = mockApi(200, MONTH);
    render(<Incomes period={PERIOD} onPeriodChange={() => {}} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Venda de bicicleta/ }),
    );
    click("Apagar entrada");
    click("Sim, apagar");
    const months = () =>
      fn.mock.calls.filter(([path]) => path === "/api/incomes/month/2026/11");
    await waitFor(() => expect(months()).toHaveLength(2));
  });

  it("vai para o mês da entrada que mudou de data", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 23) });
    mockApi(200, MONTH);
    const onPeriodChange = vi.fn();
    render(<Incomes period={PERIOD} onPeriodChange={onPeriodChange} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Adicionar entrada" }),
    );
    // Mês que não é o de hoje: começa no dia 1º.
    expect(screen.getByLabelText("Data")).toHaveValue("2026-11-01");
    type("Descrição", "Freela");
    type("Valor (R$)", "10");
    type("Data", "2026-12-02");
    click("Adicionar");
    await waitFor(() =>
      expect(onPeriodChange).toHaveBeenCalledWith({ year: 2026, month: 12 }),
    );
  });
});

describe("IncomeSheet: avulsa que vira fixa", () => {
  it("salva o que mudou e transforma em renda fixa", async () => {
    const fn = mockApi();
    const { onClose, onChanged } = open(SALE);
    type("Data", "2026-11-05");
    expect(screen.getByText(/todo dia 5\./)).toBeInTheDocument();
    click("Repete todo mês");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent(fn, "PATCH")).toEqual([
      { path: "/api/incomes/e1", body: { received_on: "2026-11-05" } },
    ]);
    expect(sent(fn, "POST")).toEqual([
      { path: "/api/incomes/e1/make-recurring", body: null },
    ]);
    expect(onChanged).toHaveBeenCalledWith("2026-11-05");
  });

  it("sem mudança, só transforma; se falhar, a folha fica aberta", async () => {
    const fn = mockApi(500);
    const { onClose } = open(SALE);
    click("Repete todo mês");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(sent(fn, "PATCH")).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("entrada nova não mostra o botão", () => {
    open("new");
    expect(
      screen.queryByRole("button", { name: "Repete todo mês" }),
    ).not.toBeInTheDocument();
  });
});
