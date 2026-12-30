import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PaymentMethods } from "./PaymentMethods";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

const PEOPLE = [
  { id: "p1", name: "Ana" },
  { id: "p2", name: "Beto" },
];

const ROXINHO = {
  id: "m1",
  name: "Roxinho",
  owner_id: "p2",
  kind: "credito",
  closing_day: 5,
  due_day: 12,
  aliases: ["roxo"],
  archived: false,
};

type Handler = (init: RequestInit) => Response;

function mockApi(extra: Record<string, Handler> = {}) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (extra[key]) return Promise.resolve(extra[key](init));
    if (key === "GET /api/payment-methods?include_archived=true")
      return Promise.resolve(jsonResponse(200, [ROXINHO]));
    if (key === "GET /api/people")
      return Promise.resolve(jsonResponse(200, PEOPLE));
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function postBody(fn: ReturnType<typeof mockApi>, path: string) {
  const call = fn.mock.calls.find(
    ([p, init]) => p === path && init?.method === "POST",
  );
  return JSON.parse(call![1]!.body as string);
}

afterEach(() => vi.unstubAllGlobals());

describe("PaymentMethods", () => {
  it("mostra a lista vinda da API", async () => {
    mockApi();
    render(<PaymentMethods personId="p1" />);
    expect(await screen.findByText("Roxinho")).toBeInTheDocument();
    expect(
      screen.getByText(/Crédito · fecha dia 5, vence dia 12 · de Beto/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Tirar apelido roxo de Roxinho" }),
    ).toBeInTheDocument();
  });

  it("edita os dias, pergunta o motivo e atualiza a lista", async () => {
    const fn = mockApi({
      "PATCH /api/payment-methods/m1": () =>
        jsonResponse(200, { ...ROXINHO, closing_day: 12, due_day: 19 }),
    });
    render(<PaymentMethods personId="p2" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Editar Roxinho" }),
    );
    const form = within(screen.getByRole("form", { name: "Editar Roxinho" }));
    expect(form.queryByText("Por que mudou o dia?")).toBeNull();
    expect(form.getByRole("status")).toHaveTextContent(/compra feita hoje/);
    fireEvent.change(form.getByLabelText(/Dia de fechamento/), {
      target: { value: "12" },
    });
    fireEvent.change(form.getByLabelText(/Dia de vencimento/), {
      target: { value: "19" },
    });
    fireEvent.submit(screen.getByRole("form", { name: "Editar Roxinho" }));
    const patches = () =>
      fn.mock.calls.filter(([, init]) => init?.method === "PATCH");
    expect(patches()).toHaveLength(0); // sem o motivo não envia

    fireEvent.click(form.getByLabelText(/Estava errado aqui/));
    fireEvent.click(form.getByRole("button", { name: "Salvar" }));
    expect(
      await screen.findByText(/fecha dia 12, vence dia 19/),
    ).toBeInTheDocument();
    expect(JSON.parse(patches()[0][1]!.body as string)).toEqual({
      name: "Roxinho",
      closing_day: 12,
      due_day: 19,
      invoices: "refazer",
    });
    expect(screen.queryByRole("form", { name: "Editar Roxinho" })).toBeNull();
  });

  it("só o nome mudou: não pergunta nem manda os dias", async () => {
    const fn = mockApi({
      "PATCH /api/payment-methods/m1": () =>
        jsonResponse(200, { ...ROXINHO, name: "Roxo" }),
    });
    render(<PaymentMethods personId="p2" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Editar Roxinho" }),
    );
    fireEvent.change(screen.getByLabelText("Nome do meio"), {
      target: { value: "Roxo" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(await screen.findByText("Roxo")).toBeInTheDocument();
    const call = fn.mock.calls.find(([, init]) => init?.method === "PATCH");
    expect(JSON.parse(call![1]!.body as string)).toEqual({ name: "Roxo" });
  });

  it("cria um crédito com os dias e ele aparece na lista", async () => {
    const created = {
      id: "m2",
      name: "Azulão",
      owner_id: "p1",
      kind: "credito",
      closing_day: 10,
      due_day: 17,
      aliases: [],
    };
    const fn = mockApi({
      "POST /api/payment-methods": () => jsonResponse(201, created),
    });
    render(<PaymentMethods personId="p1" />);
    await screen.findByText("Roxinho");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Azulão" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de fechamento/), {
      target: { value: "10" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "17" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar" }));
    expect(await screen.findByText("Azulão")).toBeInTheDocument();
    expect(postBody(fn, "/api/payment-methods")).toEqual({
      name: "Azulão",
      owner_id: "p1",
      kind: "credito",
      closing_day: 10,
      due_day: 17,
    });
  });

  it("Pix esconde os dias e não os envia", async () => {
    const fn = mockApi({
      "POST /api/payment-methods": () =>
        jsonResponse(201, {
          id: "m3",
          name: "Pix da casa",
          owner_id: "p1",
          kind: "pix",
          closing_day: null,
          due_day: null,
          aliases: [],
        }),
    });
    render(<PaymentMethods personId="p1" />);
    await screen.findByText("Roxinho");
    expect(screen.getByLabelText(/Dia de fechamento/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Tipo"), {
      target: { value: "pix" },
    });
    expect(screen.queryByLabelText(/Dia de fechamento/)).toBeNull();
    expect(screen.queryByLabelText(/Dia de vencimento/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Pix da casa" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar" }));
    expect(await screen.findByText("Pix da casa")).toBeInTheDocument();
    expect(postBody(fn, "/api/payment-methods")).toEqual({
      name: "Pix da casa",
      owner_id: "p1",
      kind: "pix",
    });
  });

  it("mostra a mensagem quando a API recusa o cadastro", async () => {
    mockApi({
      "POST /api/payment-methods": () =>
        jsonResponse(422, { detail: "Dono não encontrado" }),
    });
    render(<PaymentMethods personId="p1" />);
    await screen.findByText("Roxinho");
    fireEvent.change(screen.getByLabelText("Nome"), {
      target: { value: "Azulão" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de fechamento/), {
      target: { value: "10" },
    });
    fireEvent.change(screen.getByLabelText(/Dia de vencimento/), {
      target: { value: "17" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cadastrar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Dono não encontrado",
    );
  });

  it("adiciona apelido pela URL do meio e mostra na lista", async () => {
    const fn = mockApi({
      "POST /api/payment-methods/m1/aliases": () =>
        jsonResponse(201, { ...ROXINHO, aliases: ["roxo", "nu"] }),
    });
    render(<PaymentMethods personId="p1" />);
    await screen.findByText("Roxinho");
    fireEvent.change(screen.getByLabelText("Novo apelido de Roxinho"), {
      target: { value: "nu" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar apelido" }));
    expect(
      await screen.findByRole("button", {
        name: "Tirar apelido nu de Roxinho",
      }),
    ).toBeInTheDocument();
    expect(postBody(fn, "/api/payment-methods/m1/aliases")).toEqual({
      alias: "nu",
    });
  });

  it("mostra a mensagem quando o apelido já é de outro meio", async () => {
    mockApi({
      "POST /api/payment-methods/m1/aliases": () =>
        jsonResponse(409, {
          detail: "Apelido já usado em outro meio de pagamento",
        }),
    });
    render(<PaymentMethods personId="p1" />);
    await screen.findByText("Roxinho");
    fireEvent.change(screen.getByLabelText("Novo apelido de Roxinho"), {
      target: { value: "nu" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Adicionar apelido" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Apelido já usado em outro meio de pagamento",
      ),
    );
  });

  const LIST = "GET /api/payment-methods?include_archived=true";
  const OLD = { ...ROXINHO, id: "m9", name: "Velhinho", archived: true };

  function calls(fn: ReturnType<typeof mockApi>, method: string) {
    return fn.mock.calls.filter(([, init]) => init?.method === method);
  }

  it("arquiva só depois de confirmar", async () => {
    const fn = mockApi({
      "PATCH /api/payment-methods/m1": () =>
        jsonResponse(200, { ...ROXINHO, archived: true }),
    });
    render(<PaymentMethods personId="p1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Arquivar Roxinho" }),
    );
    expect(screen.getByText(/some das escolhas/)).toHaveTextContent(
      /faturas e os gastos ficam.*reativar/,
    );
    expect(calls(fn, "PATCH")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Sim, arquivar" }));
    expect(
      await screen.findByText("Nenhum meio de pagamento ativo."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Roxinho")).toBeNull();
    expect(JSON.parse(calls(fn, "PATCH")[0][1]!.body as string)).toEqual({
      archived: true,
    });
  });

  it("vê os arquivados e reativa", async () => {
    const fn = mockApi({
      [LIST]: () => jsonResponse(200, [ROXINHO, OLD]),
      "PATCH /api/payment-methods/m9": () =>
        jsonResponse(200, { ...OLD, archived: false }),
    });
    render(<PaymentMethods personId="p1" />);
    await screen.findByText("Roxinho");
    expect(screen.queryByText("Velhinho")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ver arquivados" }));
    expect(
      screen.getByRole("button", { name: "Apagar Velhinho" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Editar Velhinho" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reativar Velhinho" }));
    expect(
      await screen.findByRole("button", { name: "Editar Velhinho" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ver arquivados" })).toBeNull();
    expect(JSON.parse(calls(fn, "PATCH")[0][1]!.body as string)).toEqual({
      archived: false,
    });
  });

  it("tira um apelido com espaço", async () => {
    const path = "/api/payment-methods/m1/aliases/cart%C3%A3o%20roxo";
    const fn = mockApi({
      [LIST]: () =>
        jsonResponse(200, [{ ...ROXINHO, aliases: ["cartão roxo"] }]),
      [`DELETE ${path}`]: () => jsonResponse(200, { ...ROXINHO, aliases: [] }),
    });
    render(<PaymentMethods personId="p1" />);
    const button = await screen.findByRole("button", {
      name: "Tirar apelido cartão roxo de Roxinho",
    });
    fireEvent.click(button);
    await waitFor(() => expect(button).not.toBeInTheDocument());
    expect(calls(fn, "DELETE")[0][0]).toBe(path);
  });

  it("apaga depois de confirmar", async () => {
    const fn = mockApi({
      "DELETE /api/payment-methods/m1": () =>
        new Response(null, { status: 204 }),
    });
    render(<PaymentMethods personId="p1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Apagar Roxinho" }),
    );
    expect(screen.getByText(/Não tem volta/)).toBeInTheDocument();
    expect(calls(fn, "DELETE")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Sim, apagar" }));
    expect(
      await screen.findByText("Nenhum meio de pagamento cadastrado ainda."),
    ).toBeInTheDocument();
  });

  it("mostra no próprio meio quando a API recusa apagar", async () => {
    const detail =
      "Este meio já foi usado em gastos ou contas fixas. Arquive em vez de apagar";
    mockApi({
      "DELETE /api/payment-methods/m1": () => jsonResponse(409, { detail }),
    });
    render(<PaymentMethods personId="p1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Apagar Roxinho" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sim, apagar" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(detail);
    expect(alert.closest("li")).toHaveTextContent("Roxinho");
  });
});
