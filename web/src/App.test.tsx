import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { App } from "./App";
import { queueFor } from "./queue";

function jsonResponse(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
  });
}

const SUMMARY = {
  year: 2026,
  month: 12,
  total_cents: 0,
  estimated: false,
  by_source: { cards: 0, bills: 0, cash: 0 },
  cards: [],
  bills: { paid_count: 0, count: 0, total_cents: 0 },
  income: {
    received_cents: 0,
    expected_cents: 0,
    leftover_cents: 0,
    estimated: false,
    people: [],
    groups: [],
  },
};

afterEach(() => vi.unstubAllGlobals());

describe("App", () => {
  it("mostra o login quando não há sessão", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(401, { detail: "x" })),
    );
    render(<App />);
    expect(screen.getByText("Carregando…")).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Entrar" }),
    ).toBeInTheDocument();
  });

  it("mostra a tela inicial quando há sessão", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string) =>
        Promise.resolve(
          path === "/api/me"
            ? jsonResponse(200, { email: "ana@example.com", person_id: "p1" })
            : jsonResponse(200, []),
        ),
      ),
    );
    render(<App />);
    expect(
      await screen.findByRole("heading", { name: /Como foi/ }),
    ).toBeInTheDocument();
  });

  function stubSession() {
    const fetchMock = vi.fn((path: string) =>
      Promise.resolve(
        path === "/api/logout"
          ? jsonResponse(204)
          : path === "/api/me"
            ? jsonResponse(200, { email: "ana@example.com", person_id: "p1" })
            : path.endsWith("/summary")
              ? jsonResponse(200, SUMMARY)
              : jsonResponse(200, []),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function tab(name: string) {
    return within(
      screen.getByRole("navigation", { name: "Navegação" }),
    ).getByRole("button", { name });
  }

  it("marca a aba ativa na barra de baixo", async () => {
    stubSession();
    render(<App />);
    await screen.findByRole("heading", { name: /Como foi/ });
    expect(tab("Lançar")).toHaveAttribute("aria-current", "page");
    expect(tab("Conferir")).not.toHaveAttribute("aria-current");
    fireEvent.click(tab("Conferir"));
    expect(tab("Conferir")).toHaveAttribute("aria-current", "page");
    expect(tab("Lançar")).not.toHaveAttribute("aria-current");
  });

  it("o contador de Conferir sobe ao salvar um pendente", async () => {
    const draft = {
      description: "padaria",
      amount_cents: 1800,
      method_id: "m1",
      method_type: "pix",
      person_id: "p1",
      purchase_date: "2026-11-20",
      installments: 1,
      missing: [],
      sources: {},
    };
    const method = {
      id: "m1",
      name: "Pix",
      owner_id: "p1",
      kind: "pix",
      closing_day: null,
      due_day: null,
      aliases: [],
    };
    const routes: Record<string, unknown> = {
      "/api/me": { email: "ana@example.com", person_id: "p1" },
      "/api/people": [{ id: "p1", name: "Ana" }],
      "/api/payment-methods": [method],
      "/api/purchases?status=pendente": [{ id: "c1" }],
      "/api/incomes?status=pendente": [{ id: "e1" }],
      "/api/drafts/parse": { understood: true, drafts: [draft] },
      "/api/purchases": { id: "c2" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string) => Promise.resolve(jsonResponse(200, routes[path]))),
    );
    render(<App />);
    expect(await screen.findByLabelText("2 pra conferir")).toBeInTheDocument();
    fireEvent.change(
      screen.getByLabelText("Conte o gasto ou a entrada do jeito que vier"),
      {
        target: { value: "18 de padaria" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Montar lançamentos" }));
    fireEvent.click(await screen.findByRole("button", { name: "Salvar" }));
    expect(await screen.findByLabelText("3 pra conferir")).toBeInTheDocument();
  });

  it("envia o guardado ao abrir e reconta os pendentes", async () => {
    await queueFor("fila1").enqueue({
      id: "u1",
      payment_method_id: "m1",
      description: "pão",
      total_cents: 1500,
      purchase_date: "2026-11-20",
      installments: 1,
      status: "pendente",
    });
    let arrived = false;
    const fetchMock = vi.fn((path: string, init: RequestInit = {}) => {
      if (path === "/api/me")
        return Promise.resolve(
          jsonResponse(200, { email: "a@example.com", person_id: "fila1" }),
        );
      if (init.method === "POST") {
        arrived = true;
        return Promise.resolve(jsonResponse(201, { id: "u1" }));
      }
      if (path === "/api/purchases?status=pendente")
        return Promise.resolve(
          jsonResponse(200, arrived ? [{ id: "u1" }] : []),
        );
      return Promise.resolve(jsonResponse(200, []));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<App />);
    expect(await screen.findByLabelText("1 pra conferir")).toBeInTheDocument();
    expect(await queueFor("fila1").pendingCount()).toBe(0);
  });

  it("vai a Conferir", async () => {
    stubSession();
    render(<App />);
    await screen.findByRole("heading", { name: /Como foi/ });
    fireEvent.click(tab("Conferir"));
    expect(
      screen.getByRole("heading", { name: "Pra conferir" }),
    ).toBeInTheDocument();
  });

  it("Mês abre em Tudo e alterna entre Fatura, À vista, Contas e Entradas", async () => {
    stubSession();
    render(<App />);
    await screen.findByRole("heading", { name: /Como foi/ });
    fireEvent.click(tab("Mês"));
    expect(
      screen.getByRole("heading", { name: "O mês inteiro" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Contas" }));
    expect(
      screen.getByRole("heading", { name: "Contas do mês" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Entradas" }));
    expect(
      screen.getByRole("heading", { name: "Entradas do mês" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "À vista" }));
    expect(
      screen.getByRole("heading", { name: "À vista" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fatura" }));
    expect(screen.getByRole("heading", { name: "Fatura" })).toBeInTheDocument();
  });

  it("abre Contas fixas por Mais", async () => {
    stubSession();
    render(<App />);
    await screen.findByRole("heading", { name: /Como foi/ });
    fireEvent.click(tab("Mais"));
    fireEvent.click(screen.getByRole("button", { name: "Contas fixas" }));
    expect(
      screen.getByRole("heading", { name: "Contas fixas" }),
    ).toBeInTheDocument();
  });

  it("abre Aparência por Mais", async () => {
    stubSession();
    render(<App />);
    await screen.findByRole("heading", { name: /Como foi/ });
    fireEvent.click(tab("Mais"));
    fireEvent.click(screen.getByRole("button", { name: "Aparência" }));
    expect(
      screen.getByRole("heading", { name: "Aparência" }),
    ).toBeInTheDocument();
  });

  it("abre Configurações por Mais", async () => {
    stubSession();
    render(<App />);
    await screen.findByRole("heading", { name: /Como foi/ });
    fireEvent.click(tab("Mais"));
    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));
    expect(
      screen.getByRole("heading", { name: "Configurações" }),
    ).toBeInTheDocument();
  });

  it("volta ao login depois de sair", async () => {
    const fetchMock = stubSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Mais" }));
    fireEvent.click(screen.getByRole("button", { name: "Sair" }));
    expect(
      await screen.findByRole("button", { name: "Entrar" }),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/logout",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("abre a tela de meios de pagamento por Mais", async () => {
    stubSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Mais" }));
    fireEvent.click(screen.getByRole("button", { name: "Meios de pagamento" }));
    expect(
      await screen.findByRole("heading", { name: "Meios de pagamento" }),
    ).toBeInTheDocument();
  });

  it("abre a tela de grupos por Mais", async () => {
    stubSession();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Mais" }));
    fireEvent.click(screen.getByRole("button", { name: "Grupos" }));
    expect(
      await screen.findByRole("heading", { name: "Grupos" }),
    ).toBeInTheDocument();
  });
});
