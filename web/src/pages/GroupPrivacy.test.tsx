import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GroupPrivacy } from "./GroupPrivacy";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

type Privacy = { show_expenses: "grupo" | "todos"; show_income: boolean };

const GROUPO: Privacy = { show_expenses: "grupo", show_income: false };

function mockPatch(handler: (body: unknown) => Response) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    if (init.method === "PATCH" && path === "/api/groups/g1/members/me") {
      return Promise.resolve(handler(JSON.parse(init.body as string)));
    }
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function sentBodies(fn: ReturnType<typeof mockPatch>) {
  return fn.mock.calls.map(([, init]) => JSON.parse(init!.body as string));
}

function Harness({
  initial,
  onBack = () => {},
}: {
  initial: Privacy;
  onBack?: () => void;
}) {
  const [privacy, setPrivacy] = useState(initial);
  return (
    <GroupPrivacy
      groupId="g1"
      groupName="Casa"
      privacy={privacy}
      onChange={setPrivacy}
      onBack={onBack}
    />
  );
}

function expensesSwitch() {
  return screen.getByRole("switch", { name: "Mostrar todos os meus gastos" });
}

function incomeSwitch() {
  return screen.getByRole("switch", { name: "Mostrar minha renda" });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GroupPrivacy", () => {
  it("mostra o estado inicial e o texto de cada escolha", () => {
    render(<Harness initial={GROUPO} />);
    expect(
      screen.getByRole("heading", { name: "Privacidade em Casa" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Esta escolha vale só para este grupo."),
    ).toBeVisible();
    expect(expensesSwitch()).toHaveAttribute("aria-checked", "false");
    expect(incomeSwitch()).toHaveAttribute("aria-checked", "false");
    expect(
      screen.getByText("O grupo vê só os gastos lançados nele."),
    ).toBeVisible();
    expect(
      screen.getByText("O grupo não vê quanto você recebe."),
    ).toBeVisible();
  });

  it("ligar gastos manda PATCH só com show_expenses todos", async () => {
    const fn = mockPatch(() =>
      jsonResponse(200, { show_expenses: "todos", show_income: false }),
    );
    render(<Harness initial={GROUPO} />);
    fireEvent.click(expensesSwitch());
    expect(await screen.findByRole("status")).toHaveTextContent("Salvo.");
    expect(sentBodies(fn)).toEqual([{ show_expenses: "todos" }]);
    expect(fn.mock.calls[0][0]).toBe("/api/groups/g1/members/me");
    expect(fn.mock.calls[0][1]!.method).toBe("PATCH");
  });

  it("desligar gastos manda show_expenses grupo", async () => {
    const fn = mockPatch(() =>
      jsonResponse(200, { show_expenses: "grupo", show_income: false }),
    );
    render(
      <Harness initial={{ show_expenses: "todos", show_income: false }} />,
    );
    fireEvent.click(expensesSwitch());
    await screen.findByRole("status");
    expect(sentBodies(fn)).toEqual([{ show_expenses: "grupo" }]);
  });

  it("renda manda só show_income", async () => {
    const fn = mockPatch(() =>
      jsonResponse(200, { show_expenses: "grupo", show_income: true }),
    );
    render(<Harness initial={GROUPO} />);
    fireEvent.click(incomeSwitch());
    await screen.findByRole("status");
    expect(sentBodies(fn)).toEqual([{ show_income: true }]);
  });

  it("a prévia muda só depois que a API salva", async () => {
    let resolveSave: (res: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveSave = resolve;
          }),
      ),
    );
    render(<Harness initial={GROUPO} />);
    fireEvent.click(incomeSwitch());
    expect(incomeSwitch()).toBeDisabled();
    expect(screen.getByText("Sua renda: não")).toBeVisible();
    resolveSave(
      jsonResponse(200, { show_expenses: "grupo", show_income: true }),
    );
    expect(await screen.findByText("Sua renda: o total do mês")).toBeVisible();
    expect(incomeSwitch()).toHaveAttribute("aria-checked", "true");
    expect(
      screen.getByText(
        "O grupo vê o total que entra para você no mês, sem a lista.",
      ),
    ).toBeVisible();
    expect(incomeSwitch()).not.toBeDisabled();
  });

  it("erro mantém o estado e mostra alerta", async () => {
    mockPatch(() => jsonResponse(500, { detail: "Falhou aqui." }));
    render(<Harness initial={GROUPO} />);
    fireEvent.click(expensesSwitch());
    expect(await screen.findByRole("alert")).toHaveTextContent("Falhou aqui.");
    expect(expensesSwitch()).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("Seus gastos pessoais: não")).toBeVisible();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("voltar chama onBack", async () => {
    const onBack = vi.fn();
    render(<Harness initial={GROUPO} onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "← Voltar" }));
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });
});
