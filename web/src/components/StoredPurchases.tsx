import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatCents } from "../lib/money";
import { queueFor, type RejectedItem } from "../queue";

// O que ficou guardado no celular e o que o servidor recusou no reenvio.
export function StoredPurchases({ personId }: { personId: string }) {
  const [count, setCount] = useState(0);
  const [rejected, setRejected] = useState<RejectedItem[]>([]);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const queue = queueFor(personId);
    function load() {
      Promise.all([queue.pendingCount(), queue.rejected()])
        .then(([n, items]) => {
          if (!active) return;
          setCount(n);
          setRejected(items);
        })
        // Sem IndexedDB não há nada guardado para mostrar.
        .catch(() => {});
    }
    load();
    const unsubscribe = queue.subscribe(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [personId]);

  async function sendNow() {
    setSending(true);
    setFailed(false);
    try {
      setFailed((await queueFor(personId).flush()).stopped);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      {count > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-aviso">
          <p role="status" className="m-0">
            {count === 1
              ? "1 gasto guardado no celular."
              : `${count} gastos guardados no celular.`}
            {failed && " Ainda não deu para enviar."}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={sending}
            onClick={sendNow}
          >
            Enviar agora
          </Button>
        </div>
      )}
      {rejected.map(({ id, purchase, message }) => (
        <div
          key={id}
          role="alert"
          className="mb-3 flex flex-col items-start gap-2 rounded-xl border border-destructive p-3 text-sm"
        >
          <p className="m-0">
            Não foi salvo: {purchase.description} (
            {formatCents(purchase.total_cents)}
            {purchase.amount_is === "parcela" && " por parcela"}). Motivo:{" "}
            {message.replace(/\.$/, "")}. Lance de novo.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void queueFor(personId).dismiss(id)}
          >
            Entendi
          </Button>
        </div>
      ))}
    </>
  );
}
