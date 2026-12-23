import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { App } from "../App";

function jsonResponse(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
  });
}

const TOKEN = "tok-secreto-de-teste";
const DEAD =
  "Este convite não vale mais. Peça um link novo a quem te convidou.";

type Handler = (init: RequestInit) => Response;

// `session` muda com o login/logout simulados.
function mockApi(
  opts: { loggedIn: boolean },
  extra: Record<string, Handler> = {},
) {
  let loggedIn = opts.loggedIn;
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    // Promise.resolve().then: um handler que lança vira rejeição, como no fetch.
    if (extra[key]) return Promise.resolve().then(() => extra[key](init));
    switch (key) {
      case "GET /api/me":
        return Promise.resolve(
          loggedIn
            ? jsonResponse(200, { email: "ana@example.com", person_id: "p1" })
            : jsonResponse(401, { detail: "x" }),
        );
      case "POST /api/invites/lookup":
        return Promise.resolve(
          jsonResponse(200, { group_name: "Casa", invited_by: "Beto" }),
        );
      case "POST /api/invites/accept":
        loggedIn = true;
        return Promise.resolve(
          jsonResponse(200, {
            group_id: "g1",
            group_name: "Casa",
            email: "ana@example.com",
          }),
        );
      case "POST /api/login":
        loggedIn = true;
        return Promise.resolve(jsonResponse(200, { email: "ana@example.com" }));
      case "POST /api/logout":
        loggedIn = false;
        return Promise.resolve(jsonResponse(204));
      case "GET /api/groups":
        return Promise.resolve(
          jsonResponse(200, [{ id: "g1", name: "Casa", role: "membro" }]),
        );
      case "GET /api/groups/g1":
        return Promise.resolve(
          jsonResponse(200, {
            id: "g1",
            name: "Casa",
            role: "membro",
            members: [
              { id: "p1", name: "Ana", role: "membro", has_login: true },
            ],
            my_privacy: { show_expenses: "grupo", show_income: false },
          }),
        );
      default:
        return Promise.resolve(jsonResponse(200, []));
    }
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function calls(fn: ReturnType<typeof mockApi>, key: string) {
  return fn.mock.calls
    .filter(
      ([p, i]) =>
        `${(i as RequestInit | undefined)?.method ?? "GET"} ${p}` === key,
    )
    .map(([, i]) => String((i as RequestInit).body));
}

function fillSignup(password = "senha-de-teste") {
  fireEvent.change(screen.getByLabelText("E-mail"), {
    target: { value: "ana@example.com" },
  });
  fireEvent.change(screen.getByLabelText("Seu nome"), {
    target: { value: "Ana" },
  });
  fireEvent.change(screen.getByLabelText("Senha"), {
    target: { value: password },
  });
}

beforeEach(() => {
  window.history.replaceState(null, "", `/?x=1#convite=${TOKEN}`);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("AcceptInvite", () => {
  it("logado: mostra o convite e entra no grupo, já dentro dele", async () => {
    const fn = mockApi({ loggedIn: true });
    render(<App />);
    await screen.findByRole("heading", { name: "Beto te convidou para Casa" });
    expect(
      screen.getByText("Você vai entrar como ana@example.com."),
    ).toBeInTheDocument();
    // não aceita sozinho
    expect(calls(fn, "POST /api/invites/accept")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Entrar no grupo" }));
    await screen.findByRole("heading", { name: "Casa" });
    expect(JSON.parse(calls(fn, "POST /api/invites/accept")[0])).toEqual({
      token: TOKEN,
    });
    // sair do grupo e reabrir Grupos pelo menu mostra a lista
    fireEvent.click(screen.getByRole("button", { name: /Voltar/ }));
    await screen.findByRole("button", { name: /Casa/ });
  });

  it("reabrir Grupos pelo menu mostra a lista, não o grupo", async () => {
    mockApi({ loggedIn: true });
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Entrar no grupo" }),
    );
    await screen.findByRole("heading", { name: "Casa" });
    fireEvent.click(screen.getByRole("button", { name: "Mais" }));
    fireEvent.click(screen.getByRole("button", { name: "Grupos" }));
    expect(
      await screen.findByRole("button", { name: /Casa/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Casa" })).toBeNull();
  });

  it("tira o convite do endereço e não o põe em nenhuma URL", async () => {
    const fn = mockApi({ loggedIn: true });
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await screen.findByRole("heading", { name: "Beto te convidou para Casa" });
    expect(window.location.hash).toBe("");
    expect(window.location.pathname + window.location.search).toBe("/?x=1");
    fireEvent.click(screen.getByRole("button", { name: "Entrar no grupo" }));
    await screen.findByRole("heading", { name: "Casa" });
    for (const [path] of fn.mock.calls) {
      expect(String(path)).not.toContain(TOKEN);
    }
    expect(calls(fn, "POST /api/invites/lookup")[0]).toContain(TOKEN);
  });

  it("ignora hash sem convite e não mexe nele", async () => {
    window.history.replaceState(null, "", "/#outra-coisa");
    mockApi({ loggedIn: true });
    render(<App />);
    await screen.findByRole("heading", { name: /Como foi/ });
    expect(window.location.hash).toBe("#outra-coisa");
  });

  it("sem login: cria a conta e cai dentro do grupo", async () => {
    const fn = mockApi({ loggedIn: false });
    render(<App />);
    await screen.findByRole("heading", { name: "Beto te convidou para Casa" });
    expect(screen.getByText(/pelo menos 8 caracteres/)).toBeInTheDocument();
    expect(screen.getByLabelText("E-mail")).toHaveAttribute(
      "autocapitalize",
      "none",
    );
    fillSignup();
    fireEvent.click(
      screen.getByRole("button", { name: "Criar conta e entrar" }),
    );
    await screen.findByRole("heading", { name: "Casa" });
    expect(JSON.parse(calls(fn, "POST /api/invites/accept")[0])).toEqual({
      token: TOKEN,
      email: "ana@example.com",
      name: "Ana",
      password: "senha-de-teste",
    });
  });

  it("409 no cadastro mostra a mensagem e mantém o que foi digitado", async () => {
    mockApi(
      { loggedIn: false },
      {
        "POST /api/invites/accept": () =>
          jsonResponse(409, {
            detail:
              "Este e-mail já tem conta. Entre com ele e abra o convite de novo.",
          }),
      },
    );
    render(<App />);
    await screen.findByRole("heading", { name: "Beto te convidou para Casa" });
    fillSignup();
    fireEvent.click(
      screen.getByRole("button", { name: "Criar conta e entrar" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Este e-mail já tem conta. Entre com ele e abra o convite de novo.",
    );
    expect(screen.getByLabelText("E-mail")).toHaveValue("ana@example.com");
    expect(screen.getByLabelText("Seu nome")).toHaveValue("Ana");
    expect(screen.getByLabelText("Senha")).toHaveValue("senha-de-teste");
  });

  it("já tenho conta: entra e volta ao convite, sem aceitar sozinho", async () => {
    const fn = mockApi({ loggedIn: false });
    render(<App />);
    await screen.findByRole("heading", { name: "Beto te convidou para Casa" });
    fireEvent.click(screen.getByRole("button", { name: "Já tenho conta" }));
    fireEvent.change(screen.getByLabelText("E-mail"), {
      target: { value: "ana@example.com" },
    });
    fireEvent.change(screen.getByLabelText("Senha"), {
      target: { value: "senha-de-teste" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Entrar" }));
    await screen.findByRole("button", { name: "Entrar no grupo" });
    expect(
      screen.getByText("Você vai entrar como ana@example.com."),
    ).toBeInTheDocument();
    expect(calls(fn, "POST /api/invites/accept")).toHaveLength(0);
  });

  it("dá para voltar do login ao cadastro", async () => {
    mockApi({ loggedIn: false });
    render(<App />);
    await screen.findByRole("button", { name: "Já tenho conta" });
    fireEvent.click(screen.getByRole("button", { name: "Já tenho conta" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Criar uma conta nova" }),
    );
    expect(
      screen.getByRole("button", { name: "Criar conta e entrar" }),
    ).toBeInTheDocument();
  });

  it("convite vencido: mensagem clara e segue para o app", async () => {
    mockApi(
      { loggedIn: true },
      {
        "POST /api/invites/lookup": () =>
          jsonResponse(410, { detail: "detalhe técnico" }),
      },
    );
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(DEAD);
    fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    await screen.findByRole("heading", { name: /Como foi/ });
  });

  it("convite que morreu na hora de aceitar mostra a mesma mensagem", async () => {
    mockApi(
      { loggedIn: true },
      {
        "POST /api/invites/accept": () =>
          jsonResponse(410, { detail: "usado" }),
      },
    );
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Entrar no grupo" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(DEAD);
  });

  it("falha de rede no lookup oferece tentar de novo", async () => {
    let first = true;
    mockApi(
      { loggedIn: true },
      {
        "POST /api/invites/lookup": () => {
          if (first) {
            first = false;
            throw new TypeError("rede");
          }
          return jsonResponse(200, { group_name: "Casa", invited_by: "Beto" });
        },
      },
    );
    render(<App />);
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    await screen.findByRole("heading", { name: "Beto te convidou para Casa" });
  });

  it("Usar outra conta: sai da sessão e continua no convite", async () => {
    mockApi({ loggedIn: true });
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Usar outra conta" }),
    );
    await screen.findByRole("button", { name: "Criar conta e entrar" });
    expect(
      screen.getByRole("heading", { name: "Beto te convidou para Casa" }),
    ).toBeInTheDocument();
  });

  it("Usar outra conta sem rede: não abre o cadastro com a sessão antiga", async () => {
    mockApi(
      { loggedIn: true },
      {
        "POST /api/logout": () => {
          throw new TypeError("rede");
        },
      },
    );
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Usar outra conta" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Não deu para sair da conta",
    );
    expect(
      screen.getByText("Você vai entrar como ana@example.com."),
    ).toBeInTheDocument();
  });

  it("cadastro com sessão ainda válida mostra a conta em vez de aceitar", async () => {
    let first = true;
    const fn = mockApi(
      { loggedIn: true },
      {
        "GET /api/me": () => {
          if (first) {
            first = false;
            throw new TypeError("rede");
          }
          return jsonResponse(200, {
            email: "ana@example.com",
            person_id: "p1",
          });
        },
      },
    );
    render(<App />);
    const submit = await screen.findByRole("button", {
      name: "Criar conta e entrar",
    });
    fillSignup();
    fireEvent.click(submit);
    await screen.findByText("Você vai entrar como ana@example.com.");
    expect(calls(fn, "POST /api/invites/accept")).toHaveLength(0);
  });

  it("link com % inválido não derruba o app", async () => {
    window.history.replaceState(null, "", "/#convite=%");
    mockApi(
      { loggedIn: false },
      { "POST /api/invites/lookup": () => jsonResponse(404, { detail: "x" }) },
    );
    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(DEAD);
  });

  it("Agora não descarta o convite e abre o app", async () => {
    mockApi({ loggedIn: true });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Agora não" }));
    await screen.findByRole("heading", { name: /Como foi/ });
  });

  it("um segundo convite com o app aberto troca o primeiro", async () => {
    const fn = mockApi({ loggedIn: true });
    render(<App />);
    await screen.findByRole("heading", { name: "Beto te convidou para Casa" });
    window.location.hash = "#convite=outro-token";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() =>
      expect(calls(fn, "POST /api/invites/lookup")).toHaveLength(2),
    );
    expect(calls(fn, "POST /api/invites/lookup")[1]).toContain("outro-token");
    expect(window.location.hash).toBe("");
  });

  describe("convite ligado a um membro", () => {
    const LINKED = {
      "POST /api/invites/lookup": () =>
        jsonResponse(200, {
          group_name: "Casa",
          invited_by: "Beto",
          person_name: "Bia",
        }),
    };

    it("sem login: mostra o nome, pede só e-mail e senha e envia só isso", async () => {
      const fn = mockApi({ loggedIn: false }, LINKED);
      render(<App />);
      await screen.findByRole("heading", {
        name: "Beto te convidou para Casa",
      });
      expect(
        screen.getByText(
          "Você vai entrar como Bia. Informe seu e-mail e crie uma senha.",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText("Seu nome")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Já tenho conta" }),
      ).not.toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("E-mail"), {
        target: { value: "bia@example.com" },
      });
      fireEvent.change(screen.getByLabelText("Senha"), {
        target: { value: "senha-de-teste" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Criar conta e entrar" }),
      );
      await screen.findByRole("heading", { name: "Casa" });
      expect(JSON.parse(calls(fn, "POST /api/invites/accept")[0])).toEqual({
        token: TOKEN,
        email: "bia@example.com",
        password: "senha-de-teste",
      });
    });

    it("409 no cadastro mostra a mensagem da API", async () => {
      mockApi(
        { loggedIn: false },
        {
          ...LINKED,
          "POST /api/invites/accept": () =>
            jsonResponse(409, {
              detail:
                "Este e-mail já tem conta. Entre com ele e abra o convite de novo.",
            }),
        },
      );
      render(<App />);
      await screen.findByLabelText("E-mail");
      fireEvent.change(screen.getByLabelText("E-mail"), {
        target: { value: "bia@example.com" },
      });
      fireEvent.change(screen.getByLabelText("Senha"), {
        target: { value: "senha-de-teste" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Criar conta e entrar" }),
      );
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "Este e-mail já tem conta. Entre com ele e abra o convite de novo.",
      );
    });

    it("com login aberto: explica, sai da conta e não oferece entrar no grupo", async () => {
      const fn = mockApi({ loggedIn: true }, LINKED);
      render(<App />);
      await screen.findByRole("heading", {
        name: "Beto te convidou para Casa",
      });
      expect(
        screen.getByText(/criar a conta de Bia.*saia da conta atual/),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Entrar no grupo" }),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Agora não" })).toBeVisible();
      fireEvent.click(
        screen.getByRole("button", { name: "Sair e criar a conta" }),
      );
      await screen.findByText(
        "Você vai entrar como Bia. Informe seu e-mail e crie uma senha.",
      );
      expect(calls(fn, "POST /api/logout")).toHaveLength(1);
      expect(calls(fn, "POST /api/invites/accept")).toHaveLength(0);
    });

    it("convite comum continua pedindo o nome e oferecendo Já tenho conta", async () => {
      mockApi({ loggedIn: false });
      render(<App />);
      await screen.findByLabelText("Seu nome");
      expect(
        screen.getByRole("button", { name: "Já tenho conta" }),
      ).toBeInTheDocument();
    });
  });
});
