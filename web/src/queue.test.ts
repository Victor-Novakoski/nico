import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { ApiError, type NewPurchase } from "./api";
import { createQueue, type Sender } from "./queue";

let n = 0;
function purchase(id = `p${++n}`): NewPurchase {
  return {
    id,
    payment_method_id: "pm1",
    description: "pão",
    total_cents: 1500,
    purchase_date: "2026-01-10",
    installments: 1,
    status: "pendente",
  };
}

function newQueue(send: (p: NewPurchase) => Promise<unknown>, name?: string) {
  return createQueue({
    send: send as Sender,
    dbName: name ?? `db${++n}`,
  });
}

describe("fila local", () => {
  it("sem rede guarda o item e não perde", async () => {
    const send = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const q = newQueue(send);
    await q.enqueue(purchase("a"));
    const res = await q.flush();
    expect(res.stopped).toBe(true);
    expect(await q.pendingCount()).toBe(1);
  });

  it("com rede envia uma vez só e esvazia a fila", async () => {
    const send = vi.fn().mockResolvedValue({ id: "a" });
    const q = newQueue(send);
    await q.enqueue(purchase("a"));
    await q.flush();
    await q.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await q.pendingCount()).toBe(0);
  });

  it("guarda de novo o mesmo id sem duplicar", async () => {
    const q = newQueue(vi.fn());
    await q.enqueue(purchase("a"));
    await q.enqueue(purchase("a"));
    expect(await q.pendingCount()).toBe(1);
  });

  it("dois flushes ao mesmo tempo enviam uma vez só", async () => {
    let release!: () => void;
    const send = vi.fn(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const q = newQueue(send);
    await q.enqueue(purchase("a"));
    const f1 = q.flush();
    const f2 = q.flush();
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    release();
    await Promise.all([f1, f2]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await q.pendingCount()).toBe(0);
  });

  it("erro 4xx descarta o item e avisa", async () => {
    const send = vi.fn().mockRejectedValue(new ApiError(422, "inválido"));
    const onDrop = vi.fn();
    const q = createQueue({ send, dbName: `db${++n}`, onDrop });
    await q.enqueue(purchase("a"));
    const res = await q.flush();
    expect(res.dropped).toHaveLength(1);
    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(await q.pendingCount()).toBe(0);
  });

  it("o recusado no reenvio fica registrado até a pessoa ver", async () => {
    const send = vi.fn().mockRejectedValue(new ApiError(422, "inválido"));
    const q = newQueue(send);
    await q.enqueue(purchase("a"));
    await q.flush();
    expect(await q.rejected()).toMatchObject([
      { id: "a", message: "inválido" },
    ]);
    await q.dismiss("a");
    expect(await q.rejected()).toEqual([]);
  });

  it("submit: sem rede, 5xx, 408, 429 e 401 guardam", async () => {
    for (const error of [
      new TypeError("Failed to fetch"),
      ...[500, 408, 429, 401].map((status) => new ApiError(status, "x")),
    ]) {
      const q = newQueue(vi.fn().mockRejectedValue(error));
      expect(await q.submit(purchase("a"))).toBe("stored");
      expect(await q.pendingCount()).toBe(1);
    }
  });

  it("submit devolve a compra que o servidor gravou", async () => {
    const saved = { id: "a", installments_list: [] };
    const q = newQueue(vi.fn().mockResolvedValue(saved));
    expect(await q.submit(purchase("a"))).toBe(saved);
  });

  it("submit: 4xx lança o erro e não guarda", async () => {
    const q = newQueue(vi.fn().mockRejectedValue(new ApiError(422, "não")));
    await expect(q.submit(purchase("a"))).rejects.toThrow("não");
    expect(await q.pendingCount()).toBe(0);
    expect(await q.rejected()).toEqual([]);
  });

  it("o reenvio não manda o que está sendo enviado agora", async () => {
    let release!: () => void;
    const send = vi.fn(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const q = newQueue(send);
    const saving = q.submit(purchase("a"));
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    await q.flush();
    release();
    expect(await saving).not.toBe("stored");
    await q.flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("um envio que deu certo leva junto o que estava guardado", async () => {
    const send = vi.fn().mockResolvedValue({});
    const q = newQueue(send);
    await q.enqueue(purchase("velho"));
    await q.submit(purchase("novo"));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(await q.pendingCount()).toBe(0);
  });

  it("sessão de outra pessoa (ou sem resposta) não envia nem descarta", async () => {
    for (const canSend of [
      () => Promise.resolve(false),
      () => Promise.reject(new ApiError(404, "x")),
    ]) {
      const send = vi.fn();
      const q = createQueue({ send, canSend, dbName: `db${++n}` });
      await q.enqueue(purchase("a"));
      expect((await q.flush()).stopped).toBe(true);
      expect(send).not.toHaveBeenCalled();
      expect(await q.pendingCount()).toBe(1);
    }
  });

  it("sem IndexedDB manda direto e o erro chega à tela", async () => {
    vi.stubGlobal("indexedDB", undefined);
    try {
      const send = vi.fn().mockResolvedValueOnce({});
      const q = newQueue(send);
      expect(await q.submit(purchase("a"))).not.toBe("stored");
      send.mockRejectedValue(new TypeError("Failed to fetch"));
      await expect(q.submit(purchase("b"))).rejects.toThrow("Failed to fetch");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("5xx e sessão expirada mantêm o item", async () => {
    for (const status of [500, 401]) {
      const send = vi.fn().mockRejectedValue(new ApiError(status, "x"));
      const q = newQueue(send);
      await q.enqueue(purchase("a"));
      await q.flush();
      expect(await q.pendingCount()).toBe(1);
    }
  });

  it("o item sobrevive a reabrir o banco", async () => {
    const name = `db${++n}`;
    const q1 = newQueue(vi.fn(), name);
    await q1.enqueue(purchase("a"));
    await q1.close();
    const send = vi.fn().mockResolvedValue({ id: "a" });
    const q2 = newQueue(send, name);
    expect(await q2.pendingCount()).toBe(1);
    await q2.flush();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("envia ao voltar a rede (evento online)", async () => {
    const send = vi.fn().mockResolvedValue({ id: "a" });
    const q = newQueue(send);
    await q.enqueue(purchase("a"));
    const stop = q.startAutoFlush();
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    stop();
    window.dispatchEvent(new Event("online"));
    expect(send).toHaveBeenCalledTimes(1);
  });
});
