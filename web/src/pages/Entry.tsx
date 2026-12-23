import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  ApiError,
  createPurchase,
  listCategories,
  listPaymentMethods,
  getGroup,
  listGroups,
  getSettings,
  me,
  parseDrafts,
  type AudioResult,
  type ParseResult,
  type Category,
  type GroupDetail,
  type PaymentMethod,
  type NewPurchase,
} from "../api";
import {
  DraftCard,
  centsToInput,
  type DraftValues,
  type SaveResult,
} from "../components/DraftCard";
import { MicButton } from "../components/MicButton";
import { QuickForm, type QuickSaveInput } from "../components/QuickForm";
import { PhraseHighlight } from "../components/PhraseHighlight";
import { StoredPurchases } from "../components/StoredPurchases";
import { queueFor } from "../queue";
import type { Draft, DraftSources, DraftSpan, PurchaseStatus } from "../api";

type Props = { personId: string | null; onPendingSaved?: () => void };

type Card = {
  key: string;
  values: DraftValues;
  sources?: DraftSources;
  missing?: string[];
  origin?: string;
  suggestion?: { category_id: string; source: "historico" | "ia" } | null;
};

function suggestionOf(d: Draft): Card["suggestion"] {
  const source = d.sources.category_id;
  if (!d.category_id || (source !== "historico" && source !== "ia")) {
    return null;
  }
  return { category_id: d.category_id, source };
}

function today(): string {
  const d = new Date();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

export function Entry({ personId, onPendingSaved }: Props) {
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [groups, setGroups] = useState<GroupDetail[]>([]);
  const [groupsFailed, setGroupsFailed] = useState(false);
  const [groupsTry, setGroupsTry] = useState(0);
  const [text, setText] = useState("");
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cards, setCards] = useState<Card[] | null>(null);
  const [manual, setManual] = useState(false);
  const [round, setRound] = useState(0);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [transcript, setTranscript] = useState<string | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [highlight, setHighlight] = useState<{
    phrase: string;
    spans: DraftSpan[];
  } | null>(null);

  useEffect(() => {
    let active = true;
    listPaymentMethods()
      .then((ms) => {
        if (active) setMethods(Array.isArray(ms) ? ms : []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Sem categorias (ou falha ao carregar), o seletor simplesmente não aparece.
  useEffect(() => {
    let active = true;
    listCategories()
      .then((list) => {
        if (active) setCategories(Array.isArray(list) ? list : []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    getSettings()
      .then((s) => {
        if (active) setAiEnabled(s.ai_enabled);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Os grupos (com membros) carregam à parte: falhar não derruba os meios.
  useEffect(() => {
    let active = true;
    listGroups()
      .then((list) => Promise.all(list.map((g) => getGroup(g.id))))
      .then((details) => {
        if (!active) return;
        setGroups(details);
        setGroupsFailed(false);
      })
      .catch(() => {
        if (!active) return;
        setGroups([]);
        setGroupsFailed(true);
      });
    return () => {
      active = false;
    };
  }, [groupsTry]);

  function showResult(result: ParseResult, phrase: string) {
    const empty =
      !result.drafts ||
      result.drafts.length === 0 ||
      result.fallback === "form";
    setRound((r) => r + 1);
    if (empty) {
      setManual(true);
      setHighlight(null);
      setCards([
        {
          key: "manual",
          values: {
            description: phrase,
            amount: "",
            methodId: "",
            date: today(),
            installments: "1",
          },
        },
      ]);
    } else {
      setManual(false);
      setHighlight({
        phrase,
        spans: result.drafts.flatMap((d) => d.spans ?? []),
      });
      setCards(
        result.drafts.map((d, i) => ({
          key: `draft-${i}`,
          sources: d.sources,
          missing: d.missing,
          origin: result.origin,
          suggestion: suggestionOf(d),
          values: {
            description: d.description,
            amount: centsToInput(d.amount_cents),
            methodId: d.method_id ?? "",
            date: d.purchase_date,
            installments: String(d.installments),
            kind: d.kind,
          },
        })),
      );
    }
  }

  async function handleParse(e: FormEvent) {
    e.preventDefault();
    const phrase = text.trim();
    if (!phrase) return;
    setError(null);
    setTranscript(null);
    setParsing(true);
    try {
      showResult(await parseDrafts(phrase), phrase);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Sem conexão com o servidor. Tente de novo.",
      );
    } finally {
      setParsing(false);
    }
  }

  async function save(
    input: QuickSaveInput,
    status: PurchaseStatus,
  ): Promise<SaveResult> {
    // Logo depois do login a pessoa ainda não chegou: pergunta agora. Sem
    // saber quem é, manda direto, sem fila.
    const owner =
      personId ??
      (await me()
        .then((u) => u.person_id)
        .catch(() => null));
    const purchase: NewPurchase = {
      id: crypto.randomUUID(),
      payment_method_id: input.methodId,
      description: input.description,
      total_cents: input.totalCents,
      purchase_date: input.date,
      installments: input.installments,
      ...(input.firstInstallment
        ? {
            first_installment: input.firstInstallment,
            amount_is: input.amountIs,
          }
        : {}),
      status,
      ...(input.categoryId ? { category_id: input.categoryId } : {}),
      ...(input.scope.groupId
        ? { group_id: input.scope.groupId, shares: input.scope.shares }
        : owner
          ? { shares: [{ person_id: owner, weight: 1 }] }
          : {}),
    };
    if (!owner) await createPurchase(purchase);
    else if ((await queueFor(owner).submit(purchase)) === "stored") {
      return "stored";
    }
    if (status === "pendente") onPendingSaved?.();
  }

  return (
    <main className="mx-auto max-w-[480px] p-4">
      <h1 className="mb-4 font-display text-3xl font-semibold">Lançar</h1>
      {personId && <StoredPurchases key={personId} personId={personId} />}
      <form onSubmit={handleParse} className="flex flex-col gap-2">
        <label htmlFor="entry-text" className="font-semibold">
          Conte o gasto ou a entrada do jeito que vier
        </label>
        <Textarea
          id="entry-text"
          rows={5}
          placeholder="Ex.: 120 no mercado no cartão X em 3x"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {error && (
          <p role="alert" className="m-0 text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={parsing || !text.trim()}>
          {parsing ? "Lendo…" : "Montar lançamentos"}
        </Button>
      </form>
      {aiEnabled ? (
        <MicButton
          onResult={(r: AudioResult) => {
            setError(null);
            const phrase = r.transcript?.trim() ?? "";
            setTranscript(phrase || null);
            setText(phrase);
            showResult(r, phrase);
          }}
        />
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          Para falar o gasto, use o ditado do teclado do celular (o ícone de
          microfone).
        </p>
      )}
      {transcript && (
        <p role="status" className="mt-2 text-sm">
          Entendi: “{transcript}”
        </p>
      )}
      {groupsFailed && (
        <p
          role="status"
          className="mt-2 flex flex-wrap items-center gap-2 text-sm text-aviso"
        >
          Não deu para carregar seus grupos. O gasto será salvo como só seu.
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setGroupsTry((n) => n + 1)}
          >
            Tentar de novo
          </Button>
        </p>
      )}
      <Button
        type="button"
        variant="outline"
        size="lg"
        className="mt-2 w-full"
        aria-expanded={quickOpen}
        aria-controls="quick-form"
        onClick={() => setQuickOpen((o) => !o)}
      >
        Lançar na mão
      </Button>
      {quickOpen && (
        <div id="quick-form">
          <QuickForm
            personId={personId}
            methods={methods}
            groups={groups}
            categories={categories}
            onSave={save}
          />
        </div>
      )}
      {cards && (
        <section aria-label="Lançamentos para conferir">
          {highlight && !manual && (
            <div className="mt-4 rounded-2xl border bg-card p-4">
              <PhraseHighlight
                phrase={highlight.phrase}
                spans={highlight.spans}
              />
            </div>
          )}
          {manual && (
            <p>Não entendi a frase. Preencha os campos para lançar na mão.</p>
          )}
          <ul className="mt-4 flex list-none flex-col gap-3 p-0">
            {cards.map((c) => (
              <DraftCard
                key={`${round}-${c.key}`}
                initial={c.values}
                sources={c.sources}
                missing={c.missing}
                origin={c.origin}
                suggestion={c.suggestion}
                methods={methods}
                personId={personId}
                groups={groups}
                categories={categories}
                onSave={save}
              />
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
