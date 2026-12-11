import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Groups } from "./Groups";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const MEMBERS = [
  { id: "p1", name: "Ana", role: "dono", has_login: true },
  { id: "p2", name: "Beto", role: "membro", has_login: false },
];

function detail(role: "dono" | "membro" = "dono") {
  return {
    id: "g1",
    name: "Casa",
    role,
    members: MEMBERS,
    my_privacy: { show_expenses: "grupo", show_income: false },
  };
}

type Handler = (init: RequestInit) => Response;

function mockApi(extra: Record<string, Handler> = {}) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (extra[key]) return Promise.resolve(extra[key](init));
    if (key === "GET /api/groups")
      return Promise.resolve(
        jsonResponse(200, [{ id: "g1", name: "Casa", role: "dono" }]),
      );
    if (key === "GET /api/groups/g1")
      return Promise.resolve(jsonResponse(200, detail()));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const INVITE = {
  "POST /api/groups/g1/invites": () =>
    jsonResponse(200, { token: "tok123", expires_at: "2026-12-18T12:00:00Z" }),
};

async function openGroup() {
  fireEvent.click(await screen.findByRole("button", { name: /Casa/ }));
  await screen.findByRole("heading", { name: "Casa" });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Groups", () => {
  it("lista meus grupos", async () => {
    mockApi();
    render(<Groups personId="p1" />);
    expect(
      await screen.findByRole("button", { name: /Casa/ }),
    ).toBeInTheDocument();
  });

  it("explica para que serve um grupo quando não há nenhum", async () => {
    mockApi({ "GET /api/groups": () => jsonResponse(200, []) });
    render(<Groups personId="p1" />);
    expect(await screen.findByText(/Um grupo junta as pessoas/)).toBeVisible();
  });

  it("criar um grupo abre o grupo", async () => {
    const fn = mockApi({
      "GET /api/groups": () => jsonResponse(200, []),
      "POST /api/groups": () => jsonResponse(201, detail()),
    });
    render(<Groups personId="p1" />);
    fireEvent.change(await screen.findByLabelText("Nome do grupo"), {
      target: { value: "Casa" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar grupo" }));
    expect(
      await screen.findByRole("heading", { name: "Casa" }),
    ).toBeInTheDocument();
    const post = fn.mock.calls.find(
      ([p, i]) => p === "/api/groups" && i?.method === "POST",
    );
    expect(JSON.parse(post![1]!.body as string)).toEqual({ name: "Casa" });
  });

  it("mostra membros com você, dono e sem login", async () => {
    mockApi();
    render(<Groups personId="p1" />);
    await openGroup();
    expect(screen.getByText("você · dono")).toBeInTheDocument();
    expect(screen.getByText("sem login")).toBeInTheDocument();
  });

  it("o dono convida e vê o link certo", async () => {
    mockApi(INVITE);
    render(<Groups personId="p1" />);
    await openGroup();
    fireEvent.click(screen.getByRole("button", { name: "Convidar" }));
    const field = (await screen.findByLabelText(
      "Link do convite",
    )) as HTMLInputElement;
    expect(field.value).toBe(`${window.location.origin}/#convite=tok123`);
    expect(field).toHaveAttribute("readonly");
    expect(screen.getByText(/Vale uma vez, até 18\/12/)).toBeInTheDocument();
  });

  it("membro comum não vê Convidar", async () => {
    mockApi({
      "GET /api/groups/g1": () => jsonResponse(200, detail("membro")),
    });
    render(<Groups personId="p2" />);
    await openGroup();
    expect(
      screen.queryByRole("button", { name: "Convidar" }),
    ).not.toBeInTheDocument();
  });

  it("copia o link", async () => {
    mockApi(INVITE);
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<Groups personId="p1" />);
    await openGroup();
    fireEvent.click(screen.getByRole("button", { name: "Convidar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Copiar link" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Link copiado");
    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/#convite=tok123`,
    );
  });

  it("compartilha com navigator.share", async () => {
    mockApi(INVITE);
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share });
    render(<Groups personId="p1" />);
    await openGroup();
    fireEvent.click(screen.getByRole("button", { name: "Convidar" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Compartilhar" }),
    );
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(share.mock.calls[0][0].url).toBe(
      `${window.location.origin}/#convite=tok123`,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("adiciona uma pessoa sem login", async () => {
    const fn = mockApi({
      "POST /api/groups/g1/people": () =>
        jsonResponse(201, { id: "p3", name: "Cris" }),
    });
    render(<Groups personId="p1" />);
    await openGroup();
    fireEvent.change(screen.getByLabelText("Nome da pessoa"), {
      target: { value: "Cris" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar pessoa" }));
    expect(await screen.findByText("Cris")).toBeInTheDocument();
    const post = fn.mock.calls.find(
      ([p, i]) => p === "/api/groups/g1/people" && i?.method === "POST",
    );
    expect(JSON.parse(post![1]!.body as string)).toEqual({ name: "Cris" });
  });

  it("sair com saldo mostra o aviso da API", async () => {
    mockApi({
      "DELETE /api/groups/g1/members/me": () =>
        jsonResponse(409, { detail: "Acerte o saldo antes de sair." }),
    });
    render(<Groups personId="p1" />);
    await openGroup();
    fireEvent.click(screen.getByRole("button", { name: "Sair do grupo" }));
    fireEvent.click(screen.getByRole("button", { name: "Sim, sair do grupo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Acerte o saldo antes de sair.",
    );
    expect(screen.getByRole("heading", { name: "Casa" })).toBeInTheDocument();
  });

  it("sair com sucesso volta à lista", async () => {
    mockApi({
      "DELETE /api/groups/g1/members/me": () =>
        new Response(null, { status: 204 }),
    });
    render(<Groups personId="p1" />);
    await openGroup();
    fireEvent.click(screen.getByRole("button", { name: "Sair do grupo" }));
    fireEvent.click(screen.getByRole("button", { name: "Sim, sair do grupo" }));
    expect(
      await screen.findByRole("heading", { name: "Grupos" }),
    ).toBeInTheDocument();
  });

  it("muda a privacidade pelo grupo, volta e reabre com o valor novo", async () => {
    const fn = mockApi({
      "PATCH /api/groups/g1/members/me": () =>
        jsonResponse(200, { show_expenses: "todos", show_income: false }),
    });
    render(<Groups personId="p1" />);
    await openGroup();
    fireEvent.click(
      screen.getByRole("button", { name: "O que este grupo vê de mim" }),
    );
    fireEvent.click(
      await screen.findByRole("switch", {
        name: "Mostrar todos os meus gastos",
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Salvo.");
    fireEvent.click(screen.getByRole("button", { name: "← Voltar" }));
    expect(
      await screen.findByRole("heading", { name: "Casa" }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "O que este grupo vê de mim" }),
    );
    expect(
      await screen.findByRole("switch", {
        name: "Mostrar todos os meus gastos",
      }),
    ).toHaveAttribute("aria-checked", "true");
    const patch = fn.mock.calls.find(([, i]) => i?.method === "PATCH");
    expect(patch![0]).toBe("/api/groups/g1/members/me");
    expect(JSON.parse(patch![1]!.body as string)).toEqual({
      show_expenses: "todos",
    });
  });

  it("abre o saldo do grupo e volta para o grupo aberto", async () => {
    mockApi({
      "GET /api/groups/g1/balance": () =>
        jsonResponse(200, { members: [], transfers: [], settlements: [] }),
    });
    render(<Groups personId="p1" />);
    await openGroup();
    fireEvent.click(screen.getByRole("button", { name: "Saldo e gastos" }));
    expect(
      await screen.findByText("Tudo acertado no grupo."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "← Voltar" }));
    expect(
      await screen.findByRole("heading", { name: "Casa" }),
    ).toBeInTheDocument();
  });
});
