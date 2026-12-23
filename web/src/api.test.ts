import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  UnauthorizedError,
  addAlias,
  closeBill,
  closeRecurringIncome,
  createBill,
  createIncome,
  createRecurringIncome,
  deleteIncome,
  getMonthBills,
  getMonthIncome,
  getMonthSummary,
  listBills,
  listRecurringIncomes,
  markBillPaid,
  markIncomeReceived,
  unmarkBillPaid,
  unmarkIncomeReceived,
  updateBill,
  updateIncome,
  updateRecurringIncome,
  apiFetch,
  createPaymentMethod,
  getCashMonth,
  getCurrentInvoice,
  getInvoice,
  getSettings,
  listPurchases,
  updatePurchase,
  updateSettings,
  listPaymentMethods,
  listPeople,
  login,
  onUnauthorized,
} from "./api";

function reply(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
  });
}

function mockFetch(res: Response) {
  const fn = vi.fn().mockResolvedValue(res);
  vi.stubGlobal("fetch", fn);
  return fn;
}

async function thrown(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    return e as ApiError;
  }
  throw new Error("esperava um erro");
}

afterEach(() => {
  vi.unstubAllGlobals();
  onUnauthorized(null);
});

describe("apiFetch", () => {
  it("envia o cookie (credentials include) e JSON quando há corpo", async () => {
    const fetchMock = mockFetch(reply(200, { ok: true }));
    await apiFetch("/api/x", { method: "POST", body: "{}" });
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe("/api/x");
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).get("Content-Type")).toBe(
      "application/json",
    );
  });

  it("401 chama o handler e lança UnauthorizedError", async () => {
    mockFetch(reply(401, { detail: "Não autenticado" }));
    const handler = vi.fn();
    onUnauthorized(handler);
    await expect(apiFetch("/api/me")).rejects.toBeInstanceOf(UnauthorizedError);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("erro com detail usa a mensagem da API", async () => {
    mockFetch(reply(429, { detail: "Muitas tentativas." }));
    const err = await thrown(apiFetch("/api/x"));
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(429);
    expect(err.message).toBe("Muitas tentativas.");
  });

  it("detail em lista junta as mensagens dos nossos validadores", async () => {
    mockFetch(
      reply(422, {
        detail: [
          { msg: "Value error, Dia inválido" },
          { msg: "Value error, Nome vazio" },
        ],
      }),
    );
    const err = await thrown(apiFetch("/api/x"));
    expect(err.message).toBe("Dia inválido Nome vazio");
  });

  it("mensagem padrão do Pydantic (em inglês) vira a de conferir os campos", async () => {
    mockFetch(
      reply(422, {
        detail: [{ msg: "Input should be greater than or equal to 1" }, {}],
      }),
    );
    const err = await thrown(apiFetch("/api/x"));
    expect(err.message).toBe("Confira os campos e tente de novo.");
  });

  it("corpo sem detail usa a mensagem padrão", async () => {
    mockFetch(reply(500, {}));
    const err = await thrown(apiFetch("/api/x"));
    expect(err.message).toBe("Algo deu errado. Tente de novo.");
  });
});

describe("login", () => {
  it("401 no login não chama o handler e mostra a mensagem", async () => {
    const fetchMock = mockFetch(
      reply(401, { detail: "E-mail ou senha incorretos" }),
    );
    const handler = vi.fn();
    onUnauthorized(handler);
    const err = await thrown(login("ana@example.com", "errada"));
    expect(handler).not.toHaveBeenCalled();
    expect(err).toBeInstanceOf(ApiError);
    expect(err).not.toBeInstanceOf(UnauthorizedError);
    expect(err.message).toBe("E-mail ou senha incorretos");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      email: "ana@example.com",
      password: "errada",
    });
  });
});

describe("meios de pagamento", () => {
  it("lista meios e pessoas pelas rotas certas", async () => {
    const fetchMock = mockFetch(reply(200, []));
    await listPaymentMethods();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/payment-methods");
    fetchMock.mockResolvedValue(reply(200, []));
    await listPeople();
    expect(fetchMock.mock.calls[1][0]).toBe("/api/people");
  });

  it("cria meio com POST e corpo JSON", async () => {
    const fetchMock = mockFetch(reply(201, { id: "m1" }));
    await createPaymentMethod({ name: "Roxinho", owner_id: "p1", kind: "pix" });
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe("/api/payment-methods");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      name: "Roxinho",
      owner_id: "p1",
      kind: "pix",
    });
  });

  it("adiciona apelido em /aliases", async () => {
    const fetchMock = mockFetch(reply(201, { id: "m1" }));
    await addAlias("m1", "roxo");
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe("/api/payment-methods/m1/aliases");
    expect(JSON.parse(init.body)).toEqual({ alias: "roxo" });
  });
});

describe("telas do marco 2", () => {
  it("lista compras sem filtro e com filtro de status", async () => {
    const fetchMock = mockFetch(reply(200, []));
    await listPurchases();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/purchases");
    fetchMock.mockResolvedValue(reply(200, []));
    await listPurchases("pendente");
    expect(fetchMock.mock.calls[1][0]).toBe("/api/purchases?status=pendente");
  });

  it("edita compra com PATCH e corpo JSON", async () => {
    const fetchMock = mockFetch(reply(200, { id: "c1" }));
    await updatePurchase("c1", { status: "conferido" });
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe("/api/purchases/c1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({ status: "conferido" });
  });

  it("busca a fatura atual do meio", async () => {
    const fetchMock = mockFetch(reply(200, {}));
    await getCurrentInvoice("m1");
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/payment-methods/m1/invoices/current",
    );
  });

  it("busca a fatura de um mês", async () => {
    const fetchMock = mockFetch(reply(200, {}));
    await getInvoice("m1", 2026, 12);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "/api/payment-methods/m1/invoices/2026/12",
    );
  });

  it("busca os gastos à vista do mês", async () => {
    const fetchMock = mockFetch(reply(200, {}));
    await getCashMonth(2026, 11);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/months/2026/11/cash");
  });

  it("lê e edita as configurações", async () => {
    const fetchMock = mockFetch(reply(200, {}));
    await getSettings();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/me/settings");
    fetchMock.mockResolvedValue(reply(200, {}));
    await updateSettings({ ai_enabled: false, default_method_id: null });
    const [path, init] = fetchMock.mock.calls[1];
    expect(path).toBe("/api/me/settings");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({
      ai_enabled: false,
      default_method_id: null,
    });
  });

  it("cadastra, edita, lista e encerra contas fixas", async () => {
    const bill = {
      name: "Internet",
      due_day: 10,
      amount_cents: null,
      payment_method_id: "m1",
    };
    const fetchMock = mockFetch(reply(200, {}));
    fetchMock.mockImplementation(() => Promise.resolve(reply(200, {})));
    await listBills();
    await createBill(bill);
    await updateBill("b1", { amount_cents: 9000 });
    fetchMock.mockImplementation(() => Promise.resolve(reply(204)));
    await closeBill("b1");
    const calls = fetchMock.mock.calls.map(([path, init]) => [
      path,
      init.method ?? "GET",
      init.body ? JSON.parse(init.body) : null,
    ]);
    expect(calls).toEqual([
      ["/api/bills", "GET", null],
      ["/api/bills", "POST", bill],
      ["/api/bills/b1", "PATCH", { amount_cents: 9000 }],
      ["/api/bills/b1", "DELETE", null],
    ]);
  });

  it("lê as contas do mês, marca e desmarca", async () => {
    const fetchMock = mockFetch(reply(200, []));
    await getMonthBills(2026, 12);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/bills/month/2026/12");
    fetchMock.mockResolvedValue(reply(201, {}));
    await markBillPaid("b1", 2026, 12, 9000);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/bills/b1/payments/2026/12");
    expect(fetchMock.mock.calls[1][1].method).toBe("PUT");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      amount_cents: 9000,
    });
    fetchMock.mockResolvedValue(reply(204));
    await unmarkBillPaid("b1", 2026, 12);
    expect(fetchMock.mock.calls[2][0]).toBe("/api/bills/b1/payments/2026/12");
    expect(fetchMock.mock.calls[2][1].method).toBe("DELETE");
  });

  it("lê as entradas do mês, marca, desmarca e cria avulsa", async () => {
    const fetchMock = mockFetch(reply(200, {}));
    await getMonthIncome(2026, 12);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/incomes/month/2026/12");
    fetchMock.mockImplementation(() => Promise.resolve(reply(201, {})));
    await markIncomeReceived("r1", 2026, 12, 500000);
    expect(fetchMock.mock.calls[1][0]).toBe(
      "/api/incomes/recurring/r1/2026/12",
    );
    expect(fetchMock.mock.calls[1][1].method).toBe("PUT");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      amount_cents: 500000,
    });
    await markIncomeReceived("r1", 2026, 12, 500000, "2026-12-05");
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
      amount_cents: 500000,
      received_on: "2026-12-05",
    });
    const income = {
      id: "i1",
      description: "Freela",
      amount_cents: 20000,
      received_on: "2026-12-10",
    };
    await createIncome(income);
    expect(fetchMock.mock.calls[3][0]).toBe("/api/incomes");
    expect(fetchMock.mock.calls[3][1].method).toBe("POST");
    expect(JSON.parse(fetchMock.mock.calls[3][1].body)).toEqual(income);
    fetchMock.mockResolvedValue(reply(204));
    await unmarkIncomeReceived("r1", 2026, 12);
    expect(fetchMock.mock.calls[4][0]).toBe(
      "/api/incomes/recurring/r1/2026/12",
    );
    expect(fetchMock.mock.calls[4][1].method).toBe("DELETE");
  });

  it("edita e apaga entrada, e cuida da renda fixa", async () => {
    const salary = { name: "Salário", day: 5, amount_cents: 300000 };
    const calls: [() => Promise<unknown>, string, string, unknown][] = [
      [
        () => updateIncome("i1", { amount_cents: 100 }),
        "PATCH",
        "/api/incomes/i1",
        { amount_cents: 100 },
      ],
      [() => deleteIncome("i1"), "DELETE", "/api/incomes/i1", undefined],
      [
        () => listRecurringIncomes(),
        "GET",
        "/api/incomes/recurring",
        undefined,
      ],
      [
        () => createRecurringIncome(salary),
        "POST",
        "/api/incomes/recurring",
        salary,
      ],
      [
        () => updateRecurringIncome("r1", { amount_cents: null }),
        "PATCH",
        "/api/incomes/recurring/r1",
        { amount_cents: null },
      ],
      [
        () => closeRecurringIncome("r1"),
        "DELETE",
        "/api/incomes/recurring/r1",
        undefined,
      ],
    ];
    for (const [call, method, path, body] of calls) {
      const fetchMock = mockFetch(reply(200, {}));
      await call();
      const [url, init] = fetchMock.mock.calls[0];
      expect([url, init?.method ?? "GET"]).toEqual([path, method]);
      expect(init?.body ? JSON.parse(init.body) : undefined).toEqual(body);
    }
  });

  it("busca o resumo do mês", async () => {
    const fetchMock = mockFetch(reply(200, {}));
    await getMonthSummary(2026, 12);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/months/2026/12/summary");
  });
});
