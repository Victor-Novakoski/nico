import { useEffect, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { CardDays } from "../components/CardDays";
import { EditPaymentMethod } from "../components/EditPaymentMethod";
import {
  ApiError,
  addAlias,
  createPaymentMethod,
  deletePaymentMethod,
  listPaymentMethods,
  listPeople,
  removeAlias,
  updatePaymentMethod,
  type Kind,
  type NewPaymentMethod,
  type PaymentMethod,
  type Person,
} from "../api";

type Props = { personId: string | null };

const KIND_LABELS: Record<Kind, string> = {
  credito: "Crédito",
  debito: "Débito",
  pix: "Pix",
  dinheiro: "Dinheiro",
};

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

function replaceMethod(list: PaymentMethod[], updated: PaymentMethod) {
  return list.map((m) => (m.id === updated.id ? updated : m));
}

type ItemProps = {
  method: PaymentMethod;
  ownerName: string;
  onChanged: (method: PaymentMethod) => void;
  onDeleted: () => void;
};

function MethodItem({ method: m, ownerName, onChanged, onDeleted }: ItemProps) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<"archive" | "delete" | null>(null);
  const [alias, setAlias] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(request: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await request();
      setAsking(null);
    } catch (err) {
      setAsking(null);
      setError(errorMessage(err));
    }
    setBusy(false);
  }

  function handleAlias(e: FormEvent) {
    e.preventDefault();
    const text = alias.trim();
    if (!text) return;
    void send(async () => {
      onChanged(await addAlias(m.id, text));
      setAlias("");
    });
  }

  const setArchived = (archived: boolean) =>
    void send(async () =>
      onChanged(await updatePaymentMethod(m.id, { archived })),
    );

  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-card-foreground">
      {editing ? (
        <EditPaymentMethod
          method={m}
          onSaved={(updated) => {
            onChanged(updated);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className="flex items-center justify-between gap-2">
          <strong className="min-w-0 font-display text-lg break-words">
            {m.name}
          </strong>
          {!m.archived && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={`Editar ${m.name}`}
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              Editar
            </Button>
          )}
        </div>
      )}
      <p className="my-1 text-muted-foreground">
        {KIND_LABELS[m.kind]}
        {m.kind === "credito" &&
          ` · fecha dia ${m.closing_day}, vence dia ${m.due_day}`}
        {` · de ${ownerName}`}
      </p>
      {m.aliases.length > 0 && (
        <ul
          aria-label={`Apelidos de ${m.name}`}
          className="m-0 flex list-none flex-wrap gap-2 p-0"
        >
          {m.aliases.map((a) => (
            <li
              key={a}
              className="flex items-center rounded-full border border-border pl-3 text-sm"
            >
              <span className="min-w-0 break-all">{a}</span>
              <Button
                type="button"
                variant="ghost"
                className="size-9 rounded-full"
                aria-label={`Tirar apelido ${a} de ${m.name}`}
                disabled={busy}
                onClick={() =>
                  void send(async () => onChanged(await removeAlias(m.id, a)))
                }
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!m.archived && (
        <form className="mt-2 flex flex-col gap-2" onSubmit={handleAlias}>
          <label htmlFor={`alias-${m.id}`}>Novo apelido de {m.name}</label>
          <Input
            id={`alias-${m.id}`}
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
          />
          <Button type="submit" variant="outline" disabled={busy}>
            Adicionar apelido
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      )}
      {asking ? (
        <div
          role="group"
          aria-label={`${asking === "archive" ? "Arquivar" : "Apagar"} ${m.name}?`}
          className="flex flex-col gap-2"
        >
          <p className="m-0">
            {asking === "archive"
              ? `Arquivar ${m.name}? Ele some das escolhas e não é mais reconhecido na frase. As faturas e os gastos ficam, e dá para reativar.`
              : `Apagar ${m.name}? Não tem volta.`}
          </p>
          <Button
            type="button"
            variant={asking === "delete" ? "destructive" : "default"}
            disabled={busy}
            onClick={() => {
              if (asking === "archive") setArchived(true);
              else
                void send(async () => {
                  await deletePaymentMethod(m.id);
                  onDeleted();
                });
            }}
          >
            {asking === "archive" ? "Sim, arquivar" : "Sim, apagar"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => setAsking(null)}
          >
            Cancelar
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`${m.archived ? "Reativar" : "Arquivar"} ${m.name}`}
            disabled={busy}
            onClick={() => {
              setError(null);
              if (m.archived) setArchived(false);
              else setAsking("archive");
            }}
          >
            {m.archived ? "Reativar" : "Arquivar"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive"
            aria-label={`Apagar ${m.name}`}
            disabled={busy}
            onClick={() => {
              setError(null);
              setAsking("delete");
            }}
          >
            Apagar
          </Button>
        </div>
      )}
    </li>
  );
}

export function PaymentMethods({ personId }: Props) {
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>("credito");
  const [closingDay, setClosingDay] = useState("");
  const [dueDay, setDueDay] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([listPaymentMethods(true), listPeople()])
      .then(([ms, ps]) => {
        if (!active) return;
        setMethods(ms);
        setPeople(ps);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const personName = (id: string) =>
    people.find((p) => p.id === id)?.name ?? "—";

  // Dono escolhido; sem escolha, a pessoa logada (ou a primeira da lista).
  const selectedOwner =
    ownerId ??
    (people.some((p) => p.id === personId) ? personId : people[0]?.id) ??
    "";

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    const body: NewPaymentMethod = {
      name,
      owner_id: selectedOwner,
      kind,
    };
    if (kind === "credito") {
      body.closing_day = Number(closingDay);
      body.due_day = Number(dueDay);
    }
    try {
      const created = await createPaymentMethod(body);
      setMethods((list) => [...list, created]);
      setName("");
      setClosingDay("");
      setDueDay("");
    } catch (err) {
      setError(errorMessage(err));
    }
    setSubmitting(false);
  }

  const active = methods.filter((m) => !m.archived);
  const archived = methods.filter((m) => m.archived);

  const renderItem = (m: PaymentMethod) => (
    <MethodItem
      key={m.id}
      method={m}
      ownerName={personName(m.owner_id)}
      onChanged={(updated) =>
        setMethods((list) => replaceMethod(list, updated))
      }
      onDeleted={() => setMethods((list) => list.filter((i) => i.id !== m.id))}
    />
  );

  return (
    <section className="mx-auto max-w-[480px] p-4">
      <h1 className="mb-4 font-display text-3xl font-semibold">
        Meios de pagamento
      </h1>
      {loading ? (
        <p>Carregando…</p>
      ) : active.length === 0 ? (
        <p className="mb-6">
          {methods.length === 0
            ? "Nenhum meio de pagamento cadastrado ainda."
            : "Nenhum meio de pagamento ativo."}
        </p>
      ) : (
        <ul className="mb-6 flex list-none flex-col gap-3 p-0">
          {active.map(renderItem)}
        </ul>
      )}

      {archived.length > 0 && (
        <div className="mb-6 flex flex-col gap-3">
          <Button
            type="button"
            variant="outline"
            aria-expanded={showArchived}
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived ? "Esconder arquivados" : "Ver arquivados"}
          </Button>
          {showArchived && (
            <ul
              aria-label="Meios arquivados"
              className="m-0 flex list-none flex-col gap-3 p-0"
            >
              {archived.map(renderItem)}
            </ul>
          )}
        </div>
      )}

      <h2 className="mb-2 font-display text-xl font-semibold">
        Novo meio de pagamento
      </h2>
      <form onSubmit={handleCreate} className="flex flex-col gap-2">
        <label htmlFor="pm-name" className="font-semibold">
          Nome
        </label>
        <Input
          id="pm-name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <label htmlFor="pm-owner" className="font-semibold">
          Dono
        </label>
        <Select
          id="pm-owner"
          value={selectedOwner}
          onChange={(e) => setOwnerId(e.target.value)}
        >
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        <label htmlFor="pm-kind" className="font-semibold">
          Tipo
        </label>
        <Select
          id="pm-kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as Kind)}
        >
          {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </Select>
        {kind === "credito" && (
          <CardDays
            idPrefix="pm"
            closingDay={closingDay}
            dueDay={dueDay}
            onClosingDay={setClosingDay}
            onDueDay={setDueDay}
          />
        )}
        {error && (
          <p role="alert" className="m-0 text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={submitting || !selectedOwner}>
          {submitting ? "Salvando…" : "Cadastrar"}
        </Button>
      </form>
    </section>
  );
}
