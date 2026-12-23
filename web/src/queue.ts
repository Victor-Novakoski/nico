import {
  ApiError,
  createPurchase,
  me,
  type NewPurchase,
  type Purchase,
} from "./api";

const DB_NAME = "nico-queue";
const STORE = "purchases";
// Recusados no reenvio: ficam guardados até a pessoa ver o aviso.
const REJECTED = "rejected";

export type Sender = (purchase: NewPurchase) => Promise<Purchase>;

export type DroppedItem = { purchase: NewPurchase; error: ApiError };

export type RejectedItem = {
  id: string;
  purchase: NewPurchase;
  message: string;
};

export type FlushResult = {
  sent: number;
  dropped: DroppedItem[];
  // Sobraram itens por falha de rede, servidor (5xx) ou sessão expirada.
  stopped: boolean;
};

export type QueueOptions = {
  send?: Sender;
  dbName?: string;
  onDrop?: (item: DroppedItem) => void;
  // Confere, antes de cada reenvio, se a sessão ainda é a do dono da fila.
  canSend?: () => Promise<boolean>;
};

// `sent` vem preenchido quando um item guardado foi enviado pelo reenvio.
export type Listener = (sent?: NewPurchase) => void;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// O servidor é idempotente pelo id: reenvio responde 200 com a compra que já
// existe. 401, 408, 429 e 5xx são temporários: o item fica. Outros 4xx são
// recusa definitiva da validação: o item sai da fila.
function isDefinitiveRejection(err: unknown): err is ApiError {
  return (
    err instanceof ApiError &&
    err.status >= 400 &&
    err.status < 500 &&
    ![401, 408, 429].includes(err.status)
  );
}

export function createQueue({
  send = createPurchase,
  dbName = DB_NAME,
  onDrop,
  canSend,
}: QueueOptions = {}) {
  let dbPromise: Promise<IDBDatabase> | null = null;
  let running: Promise<FlushResult> | null = null;
  // Em envio agora por `submit`: o reenvio não toca neles.
  const submitting = new Set<string>();
  // Já resolvidos: um reenvio que leu a fila antes não manda de novo.
  const settled = new Set<string>();
  const listeners = new Set<Listener>();

  function notify(sent?: NewPurchase) {
    for (const listener of listeners) listener(sent);
  }

  function subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function db(): Promise<IDBDatabase> {
    dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(dbName, 2);
      open.onupgradeneeded = () => {
        for (const name of [STORE, REJECTED]) {
          if (!open.result.objectStoreNames.contains(name)) {
            open.result.createObjectStore(name, { keyPath: "id" });
          }
        }
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    }).catch((err: unknown) => {
      dbPromise = null;
      throw err;
    });
    return dbPromise;
  }

  async function write(
    change: (tx: IDBTransaction) => void,
    stores: string[] = [STORE],
  ): Promise<void> {
    const tx = (await db()).transaction(stores, "readwrite");
    const committed = done(tx);
    change(tx);
    await committed;
  }

  async function all<T>(name: string): Promise<T[]> {
    const tx = (await db()).transaction(name, "readonly");
    return request(tx.objectStore(name).getAll() as IDBRequest<T[]>);
  }

  async function enqueue(purchase: NewPurchase): Promise<void> {
    // put: guardar o mesmo id duas vezes não duplica.
    await write((tx) => tx.objectStore(STORE).put(purchase));
    settled.delete(purchase.id);
  }

  async function pending(): Promise<NewPurchase[]> {
    const items = await all<NewPurchase>(STORE);
    return items.filter((p) => !submitting.has(p.id) && !settled.has(p.id));
  }

  async function pendingCount(): Promise<number> {
    return (await pending()).length;
  }

  function rejected(): Promise<RejectedItem[]> {
    return all<RejectedItem>(REJECTED);
  }

  async function dismiss(id: string): Promise<void> {
    await write((tx) => tx.objectStore(REJECTED).delete(id), [REJECTED]);
    notify();
  }

  async function remove(id: string): Promise<void> {
    settled.add(id);
    await write((tx) => tx.objectStore(STORE).delete(id));
  }

  // Envia agora um gasto novo, guardando antes para não perder. "stored": ficou
  // na fila; senão, a compra que o servidor gravou. Recusa definitiva (ou falha sem IndexedDB) é lançada para a tela.
  async function submit(purchase: NewPurchase): Promise<Purchase | "stored"> {
    submitting.add(purchase.id);
    let saved: Purchase;
    try {
      let stored = false;
      try {
        await enqueue(purchase);
        stored = true;
      } catch {
        // Sem IndexedDB (aba anônima, por exemplo): manda direto.
      }
      try {
        saved = await send(purchase);
      } catch (err) {
        if (!stored) throw err;
        if (!isDefinitiveRejection(err)) return "stored";
        await remove(purchase.id).catch(() => {});
        throw err;
      }
      if (stored) await remove(purchase.id).catch(() => {});
    } finally {
      submitting.delete(purchase.id);
      notify();
    }
    void flush().catch(() => {});
    return saved;
  }

  async function run(): Promise<FlushResult> {
    const result: FlushResult = { sent: 0, dropped: [], stopped: false };
    for (const purchase of await pending()) {
      if (submitting.has(purchase.id) || settled.has(purchase.id)) continue;
      // Falha ao conferir a sessão não pode parecer recusa do item.
      if (canSend && !(await canSend().catch(() => false))) {
        result.stopped = true;
        break;
      }
      try {
        await send(purchase);
        await remove(purchase.id);
        result.sent += 1;
        notify(purchase);
      } catch (err) {
        if (!isDefinitiveRejection(err)) {
          result.stopped = true;
          break;
        }
        const { id } = purchase;
        await write(
          (tx) => {
            tx.objectStore(REJECTED).put({
              id,
              purchase,
              message: err.message,
            });
            tx.objectStore(STORE).delete(id);
          },
          [STORE, REJECTED],
        );
        const item = { purchase, error: err };
        result.dropped.push(item);
        onDrop?.(item);
        notify();
      }
    }
    return result;
  }

  // Chamadas simultâneas dividem a mesma execução: nada é enviado duas vezes.
  function flush(): Promise<FlushResult> {
    running ??= run().finally(() => {
      running = null;
    });
    return running;
  }

  function startAutoFlush(): () => void {
    const handler = () => void flush().catch(() => {});
    window.addEventListener("online", handler);
    return () => window.removeEventListener("online", handler);
  }

  async function close(): Promise<void> {
    if (!dbPromise) return;
    (await dbPromise).close();
    dbPromise = null;
  }

  return {
    enqueue,
    submit,
    flush,
    pendingCount,
    rejected,
    dismiss,
    subscribe,
    startAutoFlush,
    close,
  };
}

export type Queue = ReturnType<typeof createQueue>;

const queues = new Map<string, Queue>();

// Uma fila por pessoa: quem lança é quem está logado, então o que uma pessoa
// guardou nunca é enviado na conta de outra.
export function queueFor(personId: string): Queue {
  let queue = queues.get(personId);
  if (!queue) {
    queue = createQueue({
      dbName: `${DB_NAME}-${personId}`,
      // O cookie pode ter trocado (login em outra aba).
      canSend: async () => (await me()).person_id === personId,
    });
    queues.set(personId, queue);
  }
  return queue;
}
