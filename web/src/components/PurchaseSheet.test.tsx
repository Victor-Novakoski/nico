import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PurchaseSheet } from "./PurchaseSheet";
import type { PaymentMethod } from "../api";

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

function mockApi(purchase: object = BOOK, deleteStatus = 204) {
  const fn = vi.fn((path: string, init: RequestInit = {}) => {
    const key = `${init.method ?? "GET"} ${path}`;
    if (key === "GET /api/purchases/c1")
      return Promise.resolve(jsonResponse(200, purchase));
    if (key === "GET /api/groups")
      return Promise.resolve(jsonResponse(200, []));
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

  it("gasto de outra pessoa é só para ver", async () => {
    mockApi({ ...BOOK, created_by_person_id: "p2" });
    open("p1", []);
    expect(
      await screen.findByText(/Só quem lançou este gasto/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Apagar gasto" })).toBeNull();
  });
});
