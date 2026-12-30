import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PurchaseSheet } from "./PurchaseSheet";
import type { Category, PaymentMethod } from "../api";

function jsonResponse(status: number, body: unknown) {
  return new Response(status === 204 ? null : JSON.stringify(body), { status });
}

const METHODS: PaymentMethod[] = [
  {
    id: "m1",
    name: "Cartão Azul",
    owner_id: "p1",
    kind: "credito",
    closing_day: 6,
    due_day: 12,
    aliases: [],
    archived: false,
  },
];

const parcel = (number: number) => ({
  number,
  amount_cents: 5000,
  invoice: {
    year: 2027,
    month: number,
    closing_date: `2027-0${number}-06`,
    due_date: `2027-0${number}-12`,
  },
});

const BOOK = {
  id: "c1",
  payment_method_id: "m1",
  group_id: null,
  description: "livro",
  total_cents: 10000,
  purchase_date: "2026-12-23",
  installments: 2,
  first_installment: 1,
  status: "conferido",
  created_by_person_id: "p1",
  shares: [{ person_id: "p1", weight: 1 }],
  installments_list: [parcel(1), parcel(2)],
};

const category = (
  id: string,
  name: string,
  children: Category[] = [],
  parent_id: string | null = null,
): Category => ({ id, name, parent_id, group_id: null, children });

const CATEGORIES = [
  category("k1", "Lazer", [category("k11", "Leitura", [], "k1")]),
  category("k2", "Estudo"),
];

function mockApi(
  purchase: object = BOOK,
  deleteStatus = 204,
  categoriesStatus = 200,
) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (key === "GET /api/purchases/c1")
      return Promise.resolve(jsonResponse(200, purchase));
    if (key === "GET /api/groups")
      return Promise.resolve(jsonResponse(200, []));
    if (key === "GET /api/categories")
      return Promise.resolve(
        categoriesStatus === 200
          ? jsonResponse(200, CATEGORIES)
          : jsonResponse(categoriesStatus, { detail: "Deu ruim" }),
      );
    if (key === "PATCH /api/purchases/c1")
      return Promise.resolve(jsonResponse(200, purchase));
    if (key === "DELETE /api/purchases/c1")
      return Promise.resolve(
        jsonResponse(deleteStatus, { detail: "Compra não encontrada" }),
      );
    return Promise.resolve(jsonResponse(404, { detail: "Não encontrado" }));
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

function open(personId = "p1", methods = METHODS) {
  const onClose = vi.fn();
  const onChanged = vi.fn();
  render(
    <PurchaseSheet
      purchaseId="c1"
      personId={personId}
      methods={methods}
      onClose={onClose}
      onChanged={onChanged}
    />,
  );
  return { onClose, onChanged };
}

const sent = (fn: ReturnType<typeof mockApi>, method: string) =>
  fn.mock.calls.filter(([, init]) => init?.method === method);

afterEach(() => vi.unstubAllGlobals());

describe("PurchaseSheet", () => {
  it("só apaga depois de confirmar e diz que as parcelas vão junto", async () => {
    const fn = mockApi();
    const { onClose, onChanged } = open();
    fireEvent.click(
      await screen.findByRole("button", { name: "Apagar gasto" }),
    );
    expect(
      screen.getByRole("group", { name: "Apagar gasto" }),
    ).toHaveTextContent(
      "Apagar “livro”, com as 2 parcelas? Não dá para desfazer.",
    );
    expect(sent(fn, "DELETE")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Sim, apagar" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(onClose).toHaveBeenCalledOnce();
    expect(sent(fn, "DELETE")).toHaveLength(1);
  });

  it("Não apagar volta sem apagar", async () => {
    const fn = mockApi();
    open();
    fireEvent.click(
      await screen.findByRole("button", { name: "Apagar gasto" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Não apagar" }));
    expect(screen.queryByRole("button", { name: "Sim, apagar" })).toBeNull();
    expect(sent(fn, "DELETE")).toHaveLength(0);
  });

  it("falha ao apagar mostra o erro e continua aberto", async () => {
    mockApi(BOOK, 404);
    const { onClose, onChanged } = open();
    fireEvent.click(
      await screen.findByRole("button", { name: "Apagar gasto" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sim, apagar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Compra não encontrada",
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("edita um gasto conferido e manda só o que mudou", async () => {
    const fn = mockApi();
    const { onChanged } = open();
    fireEvent.change(await screen.findByLabelText("Data"), {
      target: { value: "2026-12-14" },
    });
    expect(screen.queryByRole("button", { name: "Conferir" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(JSON.parse(sent(fn, "PATCH")[0][1]!.body as string)).toEqual({
      purchase_date: "2026-12-14",
    });
  });

  async function save(purchase: object, act: () => void): Promise<unknown> {
    const fn = mockApi(purchase);
    const { onClose } = open();
    await screen.findByLabelText("Categoria");
    act();
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [call] = sent(fn, "PATCH");
    return call ? JSON.parse(call[1]!.body as string) : null;
  }

  const select = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  const SAVED = { ...BOOK, category_id: "k2" };

  it("trocar a categoria manda só category_id", async () => {
    const body = await save(SAVED, () => select("Categoria", "k1"));
    expect(body).toEqual({ category_id: "k1" });
  });

  it("tirar a categoria manda null", async () => {
    const body = await save(SAVED, () => select("Categoria", ""));
    expect(body).toEqual({ category_id: null });
  });

  it("escolhe a subcategoria", async () => {
    const body = await save(SAVED, () => {
      select("Categoria", "k1");
      select("Subcategoria", "k11");
    });
    expect(body).toEqual({ category_id: "k11" });
  });

  it("sem mexer na categoria, ela não vai no PATCH", async () => {
    const body = await save(SAVED, () => select("Data", "2026-12-14"));
    expect(body).toEqual({ purchase_date: "2026-12-14" });
  });

  it("falha ao carregar as categorias não impede editar", async () => {
    const fn = mockApi(SAVED, 204, 500);
    const { onChanged } = open();
    fireEvent.change(await screen.findByLabelText("Data"), {
      target: { value: "2026-12-14" },
    });
    expect(screen.queryByLabelText("Categoria")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(JSON.parse(sent(fn, "PATCH")[0][1]!.body as string)).toEqual({
      purchase_date: "2026-12-14",
    });
  });

  it("gasto de outra pessoa é só para ver", async () => {
    mockApi({ ...BOOK, created_by_person_id: "p2" });
    open("p1", []);
    expect(
      await screen.findByText(/Só quem lançou este gasto/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apagar gasto" })).toBeNull();
  });
});
