import { useRef, useState, type ReactNode } from "react";
import { LIST_ROW, ROW_VALUE, SECTION_TITLE } from "@/components/MonthParts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatCents } from "@/lib/money";
import {
  ApiError,
  checkInvoice,
  createPurchase,
  type InvoiceCheckResult,
  type StatementLine,
} from "../api";

function errorMessage(err: unknown): string {
  return err instanceof ApiError
    ? err.message
    : "Sem conexão com o servidor. Tente de novo.";
}

/** "2026-12-05" → "05/12". */
function formatDayMonth(iso: string): string {
  const [, month, day] = iso.split("-");
  return `${day}/${month}`;
}

function Row({
  date,
  description,
  cents,
  installmentNumber = 1,
  installments = 1,
  children,
}: {
  date: string;
  description: string;
  cents: number;
  installmentNumber?: number;
  installments?: number;
  children?: ReactNode;
}) {
  return (
    <li className={`${LIST_ROW} flex-wrap justify-end`}>
      <div className="flex w-full items-center justify-between gap-2.5">
        <div className="min-w-0">
          <p className="m-0 text-[15px] break-words">{description}</p>
          <p className="m-0 text-xs text-muted-foreground">
            {formatDayMonth(date)}
            {installments > 1 &&
              ` · parcela ${installmentNumber}/${installments}`}
          </p>
        </div>
        <span className={ROW_VALUE}>{formatCents(cents)}</span>
      </div>
      {children}
    </li>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-4">
      <h4 className={SECTION_TITLE}>{title}</h4>
      <ul className="m-0 list-none p-0">{children}</ul>
    </section>
  );
}

export function InvoiceCheck({
  cardId,
  year,
  month,
  onLaunched,
}: {
  cardId: string;
  year: number;
  month: number;
  onLaunched: () => void;
}) {
  const [result, setResult] = useState<InvoiceCheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [launched, setLaunched] = useState(new Set<StatementLine>());
  const [notice, setNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const file = useRef<File | null>(null);
  // Só a resposta do último pedido vale.
  const lastCheck = useRef(0);
  // Um id por linha do resultado: repetir o toque não duplica a compra. Linha
  // de um resultado novo ganha outro, para duas compras iguais serem duas.
  const ids = useRef(new WeakMap<StatementLine, string>());

  async function check(chosen: File) {
    const request = ++lastCheck.current;
    setChecking(true);
    setError(null);
    try {
      const data = await checkInvoice(cardId, year, month, chosen);
      if (request !== lastCheck.current) return;
      setResult(data);
      setChecking(false);
    } catch (err) {
      if (request !== lastCheck.current) return;
      setError(errorMessage(err));
      setChecking(false);
    }
  }

  function choose(chosen: File | undefined) {
    if (!chosen) return;
    file.current = chosen;
    setResult(null);
    setNotice(false);
    void check(chosen);
  }

  async function launch(line: StatementLine) {
    const id = ids.current.get(line) ?? crypto.randomUUID();
    ids.current.set(line, id);
    setLaunching(true);
    setNotice(false);
    setError(null);
    try {
      await createPurchase({
        id,
        payment_method_id: cardId,
        description: line.description,
        total_cents: line.amount_cents,
        purchase_date: line.purchase_date,
        installments: line.installments,
        ...(line.installments > 1 && {
          first_installment: line.installment_number,
          amount_is: "parcela" as const,
        }),
        status: "pendente",
      });
    } catch (err) {
      setError(errorMessage(err));
      setLaunching(false);
      return;
    }
    setLaunched((done) => new Set(done).add(line));
    setNotice(true);
    onLaunched();
    if (file.current) await check(file.current);
    setLaunching(false);
  }

  const inexact = result?.matched.filter((m) => !m.exact) ?? [];
  const allMatch =
    result !== null &&
    result.missing.length === 0 &&
    result.extra.length === 0 &&
    inexact.length === 0;

  return (
    <section
      aria-labelledby="invoice-check-title"
      className="mt-2 rounded-[18px] border border-border bg-card px-4 py-4"
    >
      <h3
        id="invoice-check-title"
        className="m-0 mb-2 font-display text-xl font-medium"
      >
        Conferir com o banco
      </h3>
      <label
        htmlFor="invoice-file"
        className="mb-1 block text-sm text-muted-foreground"
      >
        Arquivo da fatura (CSV ou OFX)
      </label>
      <Input
        id="invoice-file"
        type="file"
        accept=".csv,.ofx"
        aria-describedby="invoice-file-help"
        disabled={launching}
        // Sem isso, escolher o mesmo arquivo de novo não confere.
        onClick={(e) => (e.currentTarget.value = "")}
        onChange={(e) => choose(e.target.files?.[0])}
      />
      <p
        id="invoice-file-help"
        className="m-0 mt-1.5 text-xs text-muted-foreground"
      >
        O arquivo é lido e descartado; nada fica guardado.
      </p>

      {checking && <p className="mt-2 text-muted-foreground">Conferindo…</p>}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-2 text-sm">
          Lançado como pendente. Está na aba Conferir.
        </p>
      )}

      {result && (
        <>
          <dl className="mt-4 space-y-1 text-[15px]">
            {[
              ["Arquivo do banco", result.statement_total_cents],
              ["Nico", result.invoice_total_cents],
              [
                "Diferença",
                result.statement_total_cents - result.invoice_total_cents,
              ],
            ].map(([label, cents]) => (
              <div key={label} className="flex justify-between">
                <dt>{label}</dt>
                <dd className={ROW_VALUE}>{formatCents(cents as number)}</dd>
              </div>
            ))}
          </dl>

          {allMatch && (
            <p className="mt-4">
              Todas as compras do arquivo batem com a fatura do Nico.
            </p>
          )}

          {result.missing.length > 0 && (
            <Group title="Faltam no Nico">
              {result.missing.map((line, i) => (
                <Row
                  key={i}
                  date={line.date}
                  description={line.description}
                  cents={line.amount_cents}
                  installmentNumber={line.installment_number}
                  installments={line.installments}
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-11 rounded-full px-4"
                    aria-label={`Lançar ${line.description}`}
                    disabled={launching || checking || launched.has(line)}
                    onClick={() => void launch(line)}
                  >
                    {launched.has(line) ? "Lançado" : "Lançar"}
                  </Button>
                </Row>
              ))}
            </Group>
          )}

          {result.extra.length > 0 && (
            <Group title="Só no Nico">
              {result.extra.map((item) => (
                <Row
                  key={`${item.purchase_id}-${item.installment_number}`}
                  date={item.purchase_date}
                  description={item.description}
                  cents={item.amount_cents}
                  installmentNumber={item.installment_number}
                  installments={item.installments}
                />
              ))}
            </Group>
          )}

          {result.matched.length > 0 && (
            <section aria-label="Batem" className="mt-4">
              <h4 className={SECTION_TITLE}>Batem: {result.matched.length}</h4>
              {inexact.length > 0 && (
                <ul className="m-0 list-none p-0">
                  {inexact.map((m, i) => (
                    <Row
                      key={i}
                      date={m.line.date}
                      description={m.description}
                      cents={m.line.amount_cents}
                      installmentNumber={m.line.installment_number}
                      installments={m.line.installments}
                    >
                      <p className="m-0 w-full text-xs text-aviso">
                        Valor diferente: no Nico está{" "}
                        {formatCents(m.amount_cents)}
                      </p>
                    </Row>
                  ))}
                </ul>
              )}
            </section>
          )}

          {result.credits.length > 0 && (
            <Group title="Pagamentos e estornos">
              {result.credits.map((line, i) => (
                <Row
                  key={i}
                  date={line.date}
                  description={line.description}
                  cents={line.amount_cents}
                />
              ))}
            </Group>
          )}
        </>
      )}
    </section>
  );
}
