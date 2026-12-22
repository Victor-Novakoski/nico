import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Categories } from "./Categories";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

type Node = {
  id: string;
  name: string;
  parent_id: string | null;
  group_id: string | null;
  children: Node[];
};

const FOOD: Node = {
  id: "c1",
  name: "Alimentação",
  parent_id: null,
  group_id: null,
  children: [],
};
const TRANSPORT: Node = {
  id: "c2",
  name: "Transporte",
  parent_id: null,
  group_id: null,
  children: [
    {
      id: "c3",
      name: "Combustível",
      parent_id: "c2",
      group_id: null,
      children: [],
    },
  ],
};

type Handler = (init: RequestInit) => Response;

// `tree` pode mudar entre chamadas: cada GET devolve o valor atual.
function mockApi(
  state: { tree: Node[]; groups?: unknown[] },
  extra: Record<string, Handler> = {},
) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (extra[key]) return Promise.resolve(extra[key](init));
    if (key === "GET /api/categories")
      return Promise.resolve(jsonResponse(200, state.tree));
    if (key === "GET /api/groups")
      return Promise.resolve(jsonResponse(200, state.groups ?? []));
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

afterEach(() => vi.unstubAllGlobals());

describe("Categories", () => {
  it("lista a árvore de dois níveis", async () => {
    mockApi({ tree: [FOOD, TRANSPORT] });
    render(<Categories />);
    expect(await screen.findByText("Alimentação")).toBeInTheDocument();
    expect(screen.getByText("Transporte")).toBeInTheDocument();
    expect(screen.getByText("Combustível")).toBeInTheDocument();
    expect(screen.queryByLabelText("De quem")).not.toBeInTheDocument();
  });

  it("cria uma categoria raiz", async () => {
    const state = { tree: [FOOD] };
    const fn = mockApi(state, {
      "POST /api/categories": () => {
        state.tree = [FOOD, { ...FOOD, id: "c9", name: "Pets", children: [] }];
        return jsonResponse(201, state.tree[1]);
      },
    });
    render(<Categories />);
    await screen.findByText("Alimentação");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Pets" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar categoria" }));
    expect(await screen.findByText("Pets")).toBeInTheDocument();
    expect(bodyOf(fn, "POST", "/api/categories")).toEqual({ name: "Pets" });
  });

  it("cria uma subcategoria dentro da raiz", async () => {
    const state = { tree: [FOOD] };
    const fn = mockApi(state, {
      "POST /api/categories": () => {
        state.tree = [
          {
            ...FOOD,
            children: [
              {
                id: "c8",
                name: "Mercado",
                parent_id: "c1",
                group_id: null,
                children: [],
              },
            ],
          },
        ];
        return jsonResponse(201, state.tree[0].children[0]);
      },
    });
    render(<Categories />);
    await screen.findByText("Alimentação");
    fireEvent.click(
      screen.getByRole("button", { name: "Nova subcategoria em Alimentação" }),
    );
    fireEvent.change(
      screen.getByLabelText("Nome da subcategoria de Alimentação"),
      { target: { value: "Mercado" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Adicionar" }));
    expect(await screen.findByText("Mercado")).toBeInTheDocument();
    expect(bodyOf(fn, "POST", "/api/categories")).toEqual({
      name: "Mercado",
      parent_id: "c1",
    });
  });

  it("renomeia uma categoria", async () => {
    const state = { tree: [FOOD] };
    const fn = mockApi(state, {
      "PATCH /api/categories/c1": () => {
        state.tree = [{ ...FOOD, name: "Comida" }];
        return jsonResponse(200, state.tree[0]);
      },
    });
    render(<Categories />);
    await screen.findByText("Alimentação");
    fireEvent.click(
      screen.getByRole("button", { name: "Renomear Alimentação" }),
    );
    fireEvent.change(screen.getByLabelText("Novo nome de Alimentação"), {
      target: { value: "Comida" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Comida")).toBeInTheDocument();
    expect(bodyOf(fn, "PATCH", "/api/categories/c1")).toEqual({
      name: "Comida",
    });
  });

  it("apagar uma categoria com filhas mostra o erro da API", async () => {
    mockApi(
      { tree: [TRANSPORT] },
      {
        "DELETE /api/categories/c2": () =>
          jsonResponse(409, { detail: "Apague as subcategorias antes" }),
      },
    );
    render(<Categories />);
    await screen.findByText("Transporte");
    fireEvent.click(screen.getByRole("button", { name: "Apagar Transporte" }));
    fireEvent.click(screen.getByRole("button", { name: "Apagar" }));
    expect(
      await screen.findByText("Apague as subcategorias antes"),
    ).toBeInTheDocument();
    expect(screen.getByText("Transporte")).toBeInTheDocument();
  });

  it("apagar pede confirmação e cancelar não chama a API", async () => {
    const state = { tree: [FOOD] };
    const fn = mockApi(state);
    render(<Categories />);
    await screen.findByText("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Apagar Alimentação" }));
    expect(
      screen.getByText("Apagar Alimentação? As compras ficam sem categoria."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(
      screen.queryByText("Apagar Alimentação? As compras ficam sem categoria."),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Alimentação")).toBeInTheDocument();
    expect(fn.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(
      false,
    );
  });

  it("apaga uma categoria sem filhas depois de confirmar", async () => {
    const state = { tree: [FOOD] };
    const fn = mockApi(state, {
      "DELETE /api/categories/c1": () => {
        state.tree = [];
        return new Response(null, { status: 204 });
      },
    });
    render(<Categories />);
    await screen.findByText("Alimentação");
    fireEvent.click(screen.getByRole("button", { name: "Apagar Alimentação" }));
    fireEvent.click(screen.getByRole("button", { name: "Apagar" }));
    await waitFor(() =>
      expect(screen.queryByText("Alimentação")).not.toBeInTheDocument(),
    );
    expect(
      fn.mock.calls.some(
        ([p, init]) => p === "/api/categories/c1" && init?.method === "DELETE",
      ),
    ).toBe(true);
  });

  it("escopo vazio oferece as categorias iniciais", async () => {
    const state: { tree: Node[] } = { tree: [] };
    const fn = mockApi(state, {
      "POST /api/categories/defaults": () => {
        state.tree = [FOOD, TRANSPORT];
        return jsonResponse(200, state.tree);
      },
    });
    render(<Categories />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Criar categorias iniciais" }),
    );
    expect(await screen.findByText("Combustível")).toBeInTheDocument();
    expect(bodyOf(fn, "POST", "/api/categories/defaults")).toEqual({});
  });

  it("troca o escopo para um grupo e manda o group_id", async () => {
    const group = {
      ...FOOD,
      id: "g-c1",
      name: "Mercado da casa",
      group_id: "g1",
    };
    const state = {
      tree: [FOOD, group],
      groups: [{ id: "g1", name: "Casa", role: "dono" }],
    };
    const fn = mockApi(state, {
      "POST /api/categories": () => jsonResponse(201, {}),
    });
    render(<Categories />);
    await screen.findByText("Alimentação");
    fireEvent.change(screen.getByLabelText("De quem"), {
      target: { value: "g1" },
    });
    expect(screen.getByText("Mercado da casa")).toBeInTheDocument();
    expect(screen.queryByText("Alimentação")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Pets" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar categoria" }));
    await waitFor(() =>
      expect(bodyOf(fn, "POST", "/api/categories")).toEqual({
        name: "Pets",
        group_id: "g1",
      }),
    );
  });

  it("nome repetido mostra o 409", async () => {
    mockApi(
      { tree: [FOOD] },
      {
        "POST /api/categories": () =>
          jsonResponse(409, {
            detail: "Já existe uma categoria com esse nome",
          }),
      },
    );
    render(<Categories />);
    await screen.findByText("Alimentação");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Alimentação" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Criar categoria" }));
    expect(
      await screen.findByText("Já existe uma categoria com esse nome"),
    ).toBeInTheDocument();
  });
});
