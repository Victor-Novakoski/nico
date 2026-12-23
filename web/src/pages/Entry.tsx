import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  ApiError,
  listCategories,
  listPaymentMethods,
  listPeople,
  getGroup,
  listGroups,
  getSettings,
  parseDrafts,
  type ParseResult,
  type Category,
  type GroupDetail,
  type PaymentMethod,
} from "../api";
import {
  DraftCard,
  centsToInput,
  type DraftHandle,
  type DraftValues,
  type SaveResult,
} from "../components/DraftCard";
import { MicButton } from "../components/MicButton";
import { QuickForm, type QuickSaveInput } from "../components/QuickForm";
import { PhraseField } from "../components/PhraseField";
import { PhraseHighlight } from "../components/PhraseHighlight";
import type { OpenInvoice } from "../components/SavedInvoice";
import { StoredPurchases } from "../components/StoredPurchases";
import { savePurchase } from "../lib/savePurchase";
import type { Draft, DraftSources, DraftSpan, PurchaseStatus } from "../api";

type Props = {
  personId: string | null;
  onPendingSaved?: () => void;
  onOpenInvoice?: OpenInvoice;
};

type Card = {
  key: string;
  values: DraftValues;
  sources?: DraftSources;
  missing?: string[];
  looksRecurring?: boolean;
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

/** "quinta, 26 nov" */
function todayLabel(): string {
  const now = new Date();
  const weekday = now
    .toLocaleDateString("pt-BR", { weekday: "long" })
    .replace("-feira", "");
  const month = now
    .toLocaleDateString("pt-BR", { month: "short" })
    .replace(".", "");
  return `${weekday}, ${now.getDate()} ${month}`;
}

export function Entry({ personId, onPendingSaved, onOpenInvoice }: Props) {
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [groups, setGroups] = useState<GroupDetail[]>([]);
  const [groupsFailed, setGroupsFailed] = useState(false);
  const [groupsTry, setGroupsTry] = useState(0);
  const [text, setText] = useState("");
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refund, setRefund] = useState(false);
  const [cards, setCards] = useState<Card[] | null>(null);
  const [manual, setManual] = useState(false);
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const [round, setRound] = useState(0);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [savedKeys, setSavedKeys] = useState<string[]>([]);
  const [savingAll, setSavingAll] = useState(false);
  const handles = useRef(new Map<string, DraftHandle>());
  const textRef = useRef<HTMLTextAreaElement>(null);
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

  // Só para a inicial no topo; sem ela a tela funciona igual.
  useEffect(() => {
    if (!personId) return;
    let active = true;
    listPeople()
      .then((list) => {
        const mine = Array.isArray(list)
          ? list.find((p) => p.id === personId)
          : undefined;
        if (active) setName(mine?.name ?? null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [personId]);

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
    setSavedKeys([]);
    setLeftOut(empty ? [] : (result.left_out ?? []));
    if (result.fallback_reason === "estorno") {
      // Sem formulário: salvar a frase como gasto aumentaria a fatura.
      setRefund(true);
      setManual(false);
      setHighlight(null);
      setCards(null);
    } else if (empty) {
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
            kind: result.fallback_kind,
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
          looksRecurring: d.looks_recurring,
          origin: result.origin,
          suggestion: suggestionOf(d),
          values: {
            description: d.description,
            amount: d.amount_cents > 0 ? centsToInput(d.amount_cents) : "",
            methodId: d.method_id ?? "",
            date: d.purchase_date,
            installments: String(d.installments),
            ...(d.first_installment != null ||
            d.missing.includes("first_installment")
              ? {
                  current: String(d.first_installment ?? ""),
                  amountIs: "parcela" as const,
                }
              : {}),
            kind: d.kind,
            repeats: d.recurring_day != null,
            // O dia que muda ("quinto dia útil") quem escolhe é a pessoa.
            day:
              d.recurring_day == null || d.missing.includes("recurring_day")
                ? ""
                : String(d.recurring_day),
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
    setRefund(false);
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
    const saved = await savePurchase(input, status, personId);
    if (saved !== "stored" && status === "pendente") onPendingSaved?.();
    return saved;
  }

  const openCards = (cards ?? []).filter((c) => !savedKeys.includes(c.key));
  const reviewing = openCards.length > 0;
  const nothingLeft = cards !== null && !reviewing;

  function startOver() {
    setCards(null);
    setHighlight(null);
    setManual(false);
    setText("");
    setError(null);
  }

  /** Volta para a frase, sem perder o que foi escrito. */
  function editPhrase() {
    setCards(null);
    setHighlight(null);
    setManual(false);
    setTimeout(() => textRef.current?.focus());
  }

  function removeCard(key: string) {
    const rest = (cards ?? []).filter((c) => c.key !== key);
    if (rest.length === 0) startOver();
    else setCards(rest);
  }

  async function saveAll(status: PurchaseStatus) {
    if (savingAll) return;
    setSavingAll(true);
    const done = [...savedKeys];
    // Um por vez: o que falhar fica na tela, com o motivo; o resto entra.
    for (const card of openCards) {
      if (await handles.current.get(card.key)?.save(status))
        done.push(card.key);
    }
    setSavedKeys(done);
    setSavingAll(false);
    if ((cards ?? []).every((c) => done.includes(c.key))) {
      setText("");
      setHighlight(null);
      setManual(false);
    }
  }

  const count = openCards.length;

  return (
    <main className="mx-auto flex min-h-dvh max-w-[480px] flex-col px-6 pt-7 pb-[49px]">
      <div className="mb-4 flex items-center justify-between">
        <span className="font-display text-lg text-muted-foreground italic">
          {todayLabel()}
        </span>
        {name && (
          <span
            aria-hidden="true"
            className="flex size-8 items-center justify-center rounded-full border-[1.5px] border-pessoa-1 text-[13px] font-semibold text-pessoa-1"
          >
            {name.trim().charAt(0).toUpperCase()}
          </span>
        )}
      </div>
      <h1 className="mb-4 font-display text-[32px] leading-[1.15] font-medium tracking-[-0.01em]">
        Como foi
        <br />o gasto?
      </h1>
      {personId && <StoredPurchases key={personId} personId={personId} />}
      {groupsFailed && (
        <p
          role="status"
          className="mb-3 flex flex-wrap items-center gap-2 text-sm text-aviso"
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

      {quickOpen ? (
        <div className="pb-6">
          <QuickForm
            personId={personId}
            methods={methods}
            groups={groups}
            categories={categories}
            onSave={save}
            onOpenInvoice={onOpenInvoice}
            onIncomeSaved={(status) => {
              if (status === "pendente") onPendingSaved?.();
            }}
            onClose={() => setQuickOpen(false)}
          />
        </div>
      ) : (
        <>
          {!reviewing && (
            <form id="entry-form" onSubmit={handleParse}>
              <label htmlFor="entry-text" className="sr-only">
                Conte o gasto ou a entrada do jeito que vier
              </label>
              <PhraseField
                ref={textRef}
                id="entry-text"
                placeholder="120 no mercado no Azul em 3x e 15 de pão"
                value={text}
                onChange={setText}
              />
            </form>
          )}
          {error && (
            <p role="alert" className="mt-3 mb-0 text-destructive">
              {error}
            </p>
          )}
          {refund && (
            <p role="alert" className="mt-3 mb-0 text-aviso">
              Estorno ainda não dá para lançar pela frase. Abra a compra na
              Fatura e diminua o valor ou apague.
            </p>
          )}
          {!reviewing && (
            <>
              {!aiEnabled && (
                <p className="mt-3 mb-0 text-sm text-muted-foreground">
                  Para falar o gasto, use o ditado do teclado do celular (o
                  ícone de microfone).
                </p>
              )}
              <Button
                type="button"
                variant="ghost"
                className="mt-1 -ml-4 self-start font-medium text-muted-foreground"
                onClick={() => setQuickOpen(true)}
              >
                Lançar na mão
              </Button>
            </>
          )}
          {cards && (
            <section
              aria-label={
                nothingLeft ? "Lançamentos salvos" : "Lançamentos para conferir"
              }
              className="pb-4"
            >
              {reviewing && highlight && !manual && (
                <div className="rounded-[22px] border border-border bg-card p-[18px]">
                  <PhraseHighlight
                    phrase={highlight.phrase}
                    spans={highlight.spans}
                  />
                </div>
              )}
              {reviewing && (
                <div className="mt-3 flex items-center justify-between gap-1 text-sm text-muted-foreground">
                  {manual ? (
                    <p className="m-0">
                      Não entendi a frase. Preencha os campos para lançar na
                      mão.
                    </p>
                  ) : (
                    <p role="status" className="m-0">
                      Entendi{" "}
                      <span className="text-foreground">
                        {cards.length === 1
                          ? "1 lançamento"
                          : `${cards.length} lançamentos`}
                      </span>
                      . Confere?
                    </p>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    className="-mr-3 h-11 px-3 font-medium text-muted-foreground"
                    onClick={editPhrase}
                  >
                    Mudar a frase
                  </Button>
                </div>
              )}
              {reviewing && leftOut.length > 0 && (
                <p
                  role="alert"
                  className="m-0 mt-2 rounded-[22px] border border-aviso px-[18px] py-3 text-sm text-aviso"
                >
                  Ficou de fora: {leftOut.map((t) => `"${t}"`).join(", ")}.
                  Lance à parte ou mude a frase.
                </p>
              )}
              <ul className="m-0 mt-2 flex list-none flex-col gap-2.5 p-0">
                {cards.map((c) => (
                  <DraftCard
                    key={`${round}-${c.key}`}
                    ref={(handle) => {
                      if (handle) handles.current.set(c.key, handle);
                      else handles.current.delete(c.key);
                    }}
                    initial={c.values}
                    sources={c.sources}
                    missing={c.missing}
                    looksRecurring={c.looksRecurring}
                    origin={c.origin}
                    suggestion={c.suggestion}
                    methods={methods}
                    personId={personId}
                    groups={groups}
                    categories={categories}
                    onSave={save}
                    onOpenInvoice={onOpenInvoice}
                    onIncomeSaved={(status) => {
                      if (status === "pendente") onPendingSaved?.();
                    }}
                    onRemove={
                      cards.length > 1 ? () => removeCard(c.key) : undefined
                    }
                  />
                ))}
              </ul>
            </section>
          )}
          <div className="sticky bottom-[49px] mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 bg-background py-3">
            {aiEnabled && !reviewing && (
              // A fala só escreve no campo; falar de novo completa a frase.
              <MicButton
                onText={(heard) => {
                  setError(null);
                  setText((t) => (t.trim() ? `${t.trim()} ${heard}` : heard));
                }}
              />
            )}
            {reviewing ? (
              <>
                <Button
                  type="button"
                  className="h-[60px] flex-1 rounded-full text-base"
                  disabled={savingAll}
                  onClick={() => void saveAll("pendente")}
                >
                  {savingAll
                    ? "Salvando…"
                    : count === 1
                      ? "Salvar"
                      : `Salvar os ${count}`}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-11 basis-full font-medium text-muted-foreground"
                  disabled={savingAll}
                  onClick={() => void saveAll("conferido")}
                >
                  Já conferi, salvar direto na conta
                </Button>
              </>
            ) : (
              <Button
                type="submit"
                form="entry-form"
                className="h-[60px] flex-1 rounded-full text-base"
                disabled={parsing || !text.trim()}
              >
                {parsing ? "Lendo…" : "Montar lançamentos"}
              </Button>
            )}
          </div>
        </>
      )}
    </main>
  );
}
