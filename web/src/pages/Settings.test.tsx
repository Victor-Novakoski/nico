import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Settings } from "./Settings";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const ROXINHO = {
  id: "m1",
  name: "Roxinho",
  owner_id: "p1",
  kind: "credito",
  closing_day: 5,
  due_day: 12,
  aliases: [],
};

const PIX = {
  id: "m2",
  name: "Pix da casa",
  owner_id: "p1",
  kind: "pix",
  closing_day: null,
  due_day: null,
  aliases: [],
};

type Handler = (init: RequestInit) => Response;

function mockApi(
  settings: { default_method_id: string | null; ai_enabled: boolean },
  extra: Record<string, Handler> = {},
) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (extra[key]) return Promise.resolve(extra[key](init));
    if (key === "GET /api/me/settings")
      return Promise.resolve(jsonResponse(200, settings));
    if (key === "GET /api/payment-methods")
      return Promise.resolve(jsonResponse(200, [ROXINHO, PIX]));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function patchBody(fn: ReturnType<typeof mockApi>) {
  const call = fn.mock.calls.find(
    ([p, init]) => p === "/api/me/settings" && init?.method === "PATCH",
  );
  return JSON.parse(call![1]!.body as string);
}

afterEach(() => vi.unstubAllGlobals());

describe("Settings", () => {
  it("mostra o meio principal atual já selecionado", async () => {
    mockApi({ default_method_id: "m1", ai_enabled: true });
    render(<Settings />);
    const select = await screen.findByLabelText("Meio principal");
    expect(select).toHaveValue("m1");
    expect(
      screen.getByText("Usado quando a frase não diz o meio."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Roxinho · Crédito" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "Pix da casa · Pix" }),
    ).toBeInTheDocument();
  });

  it("escolher outro meio envia PATCH com o id e mostra Salvo.", async () => {
    const fn = mockApi(
      { default_method_id: "m1", ai_enabled: true },
      {
        "PATCH /api/me/settings": () =>
          jsonResponse(200, { default_method_id: "m2", ai_enabled: true }),
      },
    );
    render(<Settings />);
    const select = await screen.findByLabelText("Meio principal");
    fireEvent.change(select, { target: { value: "m2" } });
    expect(await screen.findByText("Salvo.")).toBeInTheDocument();
    expect(patchBody(fn)).toEqual({ default_method_id: "m2" });
    expect(select).toHaveValue("m2");
  });

  it("escolher Nenhum envia default_method_id null", async () => {
    const fn = mockApi(
      { default_method_id: "m1", ai_enabled: true },
      {
        "PATCH /api/me/settings": () =>
          jsonResponse(200, { default_method_id: null, ai_enabled: true }),
      },
    );
    render(<Settings />);
    const select = await screen.findByLabelText("Meio principal");
    fireEvent.change(select, { target: { value: "" } });
    expect(await screen.findByText("Salvo.")).toBeInTheDocument();
    expect(patchBody(fn)).toEqual({ default_method_id: null });
  });

  it("mostra a mensagem quando a API recusa a troca", async () => {
    mockApi(
      { default_method_id: "m1", ai_enabled: true },
      {
        "PATCH /api/me/settings": () =>
          jsonResponse(422, { detail: "Meio de pagamento não encontrado" }),
      },
    );
    render(<Settings />);
    const select = await screen.findByLabelText("Meio principal");
    fireEvent.change(select, { target: { value: "m2" } });
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Meio de pagamento não encontrado",
      ),
    );
    expect(screen.queryByText("Salvo.")).toBeNull();
  });

  it("liga a IA mandando só ai_enabled e diz o que é enviado", async () => {
    const fn = mockApi(
      { default_method_id: "m1", ai_enabled: false },
      {
        "PATCH /api/me/settings": () =>
          jsonResponse(200, { default_method_id: "m1", ai_enabled: true }),
      },
    );
    render(<Settings />);
    const toggle = await screen.findByRole("switch", { name: "Usar IA" });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/recebe o áudio e as frases/);
    fireEvent.click(toggle);
    expect(await screen.findByText("Salvo.")).toBeInTheDocument();
    expect(patchBody(fn)).toEqual({ ai_enabled: true });
    expect(toggle).toBeChecked();
  });

  it("desliga a IA", async () => {
    const fn = mockApi(
      { default_method_id: null, ai_enabled: true },
      {
        "PATCH /api/me/settings": () =>
          jsonResponse(200, { default_method_id: null, ai_enabled: false }),
      },
    );
    render(<Settings />);
    const toggle = await screen.findByRole("switch", { name: "Usar IA" });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(patchBody(fn)).toEqual({ ai_enabled: false });
  });

  it("se a API recusa, a chave continua como estava", async () => {
    mockApi(
      { default_method_id: null, ai_enabled: false },
      {
        "PATCH /api/me/settings": () =>
          jsonResponse(500, { detail: "Deu ruim" }),
      },
    );
    render(<Settings />);
    const toggle = await screen.findByRole("switch", { name: "Usar IA" });
    fireEvent.click(toggle);
    expect(await screen.findByRole("alert")).toHaveTextContent("Deu ruim");
    expect(toggle).not.toBeChecked();
  });
});
