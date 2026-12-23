import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  UnauthorizedError,
  listPendingIncomes,
  listPurchases,
  logout,
  me,
  onUnauthorized,
} from "./api";
import { queueFor } from "./queue";
import { AcceptInvite } from "./pages/AcceptInvite";
import { Appearance } from "./pages/Appearance";
import { Bills } from "./pages/Bills";
import { Incomes } from "./pages/Incomes";
import { BillsSettings } from "./pages/BillsSettings";
import { CashMonth } from "./pages/CashMonth";
import { MonthSummary } from "./pages/MonthSummary";
import { MonthTabs } from "./components/MonthParts";
import { Entry } from "./pages/Entry";
import { Invoice, type InvoiceTarget } from "./pages/Invoice";
import { currentPeriod, type Period } from "./lib/period";
import { Login } from "./pages/Login";
import { MonthOverview } from "./pages/MonthOverview";
import { Pending } from "./pages/Pending";
import { Groups } from "./pages/Groups";
import { Categories } from "./pages/Categories";
import { PaymentMethods } from "./pages/PaymentMethods";
import { Settings } from "./pages/Settings";

type State =
  | { status: "loading" }
  | { status: "out" }
  | { status: "in"; email: string; personId: string | null };

type Tab = "entry" | "pending" | "month" | "more";
type MonthView =
  "all" | "invoice" | "cash" | "bills" | "incomes" | "categories";
type MoreView =
  | "menu"
  | "groups"
  | "payment-methods"
  | "categories"
  | "bills"
  | "settings"
  | "appearance";

const INVITE_PREFIX = "#convite=";

// Só lê o endereço (idempotente, seguro no StrictMode). Hash sem convite: null.
function inviteFromHash(): string | null {
  const hash = window.location.hash;
  if (!hash.startsWith(INVITE_PREFIX)) return null;
  // O token só tem letras, números, "-" e "_": não precisa decodificar.
  const token = hash.slice(INVITE_PREFIX.length).trim();
  return token || null;
}

function clearInviteFromUrl(): void {
  if (!window.location.hash.startsWith(INVITE_PREFIX)) return;
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname + window.location.search,
  );
}

const TABS: { id: Tab; label: string }[] = [
  { id: "entry", label: "Lançar" },
  { id: "pending", label: "Conferir" },
  { id: "month", label: "Mês" },
  { id: "more", label: "Mais" },
];

const MONTH_VIEWS: { id: MonthView; label: string }[] = [
  { id: "all", label: "Tudo" },
  { id: "invoice", label: "Fatura" },
  { id: "cash", label: "À vista" },
  { id: "bills", label: "Contas" },
  { id: "incomes", label: "Entradas" },
  { id: "categories", label: "Categorias" },
];

export function App() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [tab, setTab] = useState<Tab>("entry");
  const [monthView, setMonthView] = useState<MonthView>("all");
  // Mês compartilhado entre Tudo, Contas e Entradas.
  const [period, setPeriod] = useState<Period>(currentPeriod);
  const [invoiceTarget, setInvoiceTarget] = useState<InvoiceTarget | null>(
    null,
  );
  const [moreView, setMoreView] = useState<MoreView>("menu");
  const [pendingCount, setPendingCount] = useState(0);
  // O token do convite fica só em memória.
  const [invite, setInvite] = useState<string | null>(inviteFromHash);
  const [joinedGroupId, setJoinedGroupId] = useState<string | null>(null);
  const loggedIn = state.status === "in";
  const personId = state.status === "in" ? state.personId : null;
  // Sobe quando um pendente guardado chega ao servidor: reconta.
  const [countVersion, setCountVersion] = useState(0);

  useEffect(() => {
    if (!loggedIn) return;
    let active = true;
    Promise.all([listPurchases("pendente"), listPendingIncomes()])
      .then(([purchases, incomes]) => {
        if (active) setPendingCount(purchases.length + incomes.length);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [loggedIn, countVersion]);

  // Envia o que ficou guardado: ao abrir já logado e quando a rede volta.
  useEffect(() => {
    if (!personId) return;
    const queue = queueFor(personId);
    const unsubscribe = queue.subscribe((sent) => {
      if (sent?.status === "pendente") setCountVersion((v) => v + 1);
    });
    const stop = queue.startAutoFlush();
    void queue.flush().catch(() => {});
    return () => {
      unsubscribe();
      stop();
    };
  }, [personId]);

  // A rede pode cair entre o login e o me(): tenta de novo quando voltar.
  useEffect(() => {
    if (!loggedIn || personId) return;
    function retry() {
      me()
        .then((user) =>
          setState((s) =>
            s.status === "in" ? { ...s, personId: user.person_id } : s,
          ),
        )
        .catch(() => {});
    }
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [loggedIn, personId]);

  useEffect(() => {
    clearInviteFromUrl();
    function onHashChange() {
      const token = inviteFromHash();
      if (!token) return;
      setInvite(token);
      clearInviteFromUrl();
    }
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    onUnauthorized(() => setState({ status: "out" }));
    let active = true;
    me()
      .then((user) => {
        if (active)
          setState({
            status: "in",
            email: user.email,
            personId: user.person_id,
          });
      })
      .catch(() => {
        if (active) setState({ status: "out" });
      });
    return () => {
      active = false;
      onUnauthorized(null);
    };
  }, []);

  async function handleLogout() {
    try {
      await logout();
    } catch {
      // sem sessão ou sem rede: volta ao login mesmo assim
    }
    setState({ status: "out" });
    setTab("entry");
    setMoreView("menu");
  }

  // No convite a saída precisa ter acontecido mesmo: com o cookie antigo ainda
  // válido, o cadastro seguinte entraria no grupo com a conta errada.
  async function handleInviteLogout() {
    try {
      await logout();
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) throw err;
    }
    setState({ status: "out" });
    setTab("entry");
    setMoreView("menu");
  }

  function handleLoggedIn(email: string) {
    setState({ status: "in", email, personId: null });
    // O login não devolve a pessoa; busca para o dono padrão dos meios.
    me()
      .then((user) =>
        setState({
          status: "in",
          email: user.email,
          personId: user.person_id,
        }),
      )
      .catch(() => {});
  }

  async function handleInviteAccepted(groupId: string) {
    setInvite(null);
    setTab("more");
    setMoreView("groups");
    setJoinedGroupId(groupId);
    // Sem sessão antes (cadastro): espera o me() em vez de piscar o login.
    setState((s) => (s.status === "out" ? { status: "loading" } : s));
    try {
      const user = await me();
      setState({
        status: "in",
        email: user.email,
        personId: user.person_id,
      });
    } catch {
      // Entrou no grupo mas a sessão não veio: o login aparece e resolve.
      setState((s) => (s.status === "loading" ? { status: "out" } : s));
    }
  }

  if (state.status === "loading")
    return <p className="p-4 text-center text-muted-foreground">Carregando…</p>;
  if (invite) {
    return (
      <AcceptInvite
        key={invite}
        token={invite}
        email={state.status === "in" ? state.email : null}
        onLoggedIn={handleLoggedIn}
        onLogout={handleInviteLogout}
        onAccepted={(result) => void handleInviteAccepted(result.group_id)}
        onDismiss={() => setInvite(null)}
      />
    );
  }
  if (state.status === "out") {
    return <Login onLoggedIn={handleLoggedIn} />;
  }
  const monthTabs = (
    <MonthTabs
      views={MONTH_VIEWS}
      value={monthView}
      onChange={(id) => {
        setInvoiceTarget(null);
        setMonthView(id);
      }}
    />
  );
  return (
    <>
      {tab === "entry" && (
        <Entry
          personId={state.personId}
          onPendingSaved={() => setPendingCount((n) => n + 1)}
          onOpenInvoice={(cardId, at) => {
            setInvoiceTarget({ cardId, period: at });
            setMonthView("invoice");
            setTab("month");
          }}
        />
      )}
      {tab === "pending" && (
        <Pending personId={state.personId} onCountChange={setPendingCount} />
      )}
      {tab === "month" && (
        <>
          {monthView === "all" && (
            <MonthOverview
              tabs={monthTabs}
              period={period}
              onPeriodChange={setPeriod}
              onOpenInvoice={(cardId, at) => {
                setInvoiceTarget({ cardId, period: at ?? period });
                setMonthView("invoice");
              }}
              onOpenBills={() => setMonthView("bills")}
            />
          )}
          {monthView === "invoice" && (
            <Invoice
              personId={state.personId}
              onPurchaseChanged={() => setCountVersion((v) => v + 1)}
              tabs={monthTabs}
              key={invoiceTarget ? "target" : "current"}
              target={invoiceTarget}
              onPendingSaved={() => setPendingCount((n) => n + 1)}
            />
          )}
          {monthView === "cash" && (
            <CashMonth
              personId={state.personId}
              onPurchaseChanged={() => setCountVersion((v) => v + 1)}
              tabs={monthTabs}
            />
          )}
          {monthView === "categories" && <MonthSummary tabs={monthTabs} />}
          {monthView === "bills" && (
            <Bills
              tabs={monthTabs}
              period={period}
              onPeriodChange={setPeriod}
            />
          )}
          {monthView === "incomes" && (
            <Incomes
              tabs={monthTabs}
              period={period}
              onPeriodChange={setPeriod}
              onIncomeChanged={() => setCountVersion((v) => v + 1)}
            />
          )}
        </>
      )}
      {tab === "more" && moreView === "groups" && (
        <Groups personId={state.personId} initialGroupId={joinedGroupId} />
      )}
      {tab === "more" && moreView === "payment-methods" && (
        <PaymentMethods personId={state.personId} />
      )}
      {tab === "more" && moreView === "categories" && <Categories />}
      {tab === "more" && moreView === "bills" && <BillsSettings />}
      {tab === "more" && moreView === "settings" && <Settings />}
      {tab === "more" && moreView === "appearance" && <Appearance />}
      {tab === "more" && moreView === "menu" && (
        <main className="mx-auto max-w-[480px] p-4 pb-24">
          <h1 className="mb-4 font-display text-3xl font-semibold">Mais</h1>
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-12 justify-start"
              onClick={() => {
                setJoinedGroupId(null);
                setMoreView("groups");
              }}
            >
              Grupos
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-12 justify-start"
              onClick={() => setMoreView("payment-methods")}
            >
              Meios de pagamento
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-12 justify-start"
              onClick={() => setMoreView("categories")}
            >
              Categorias
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-12 justify-start"
              onClick={() => setMoreView("bills")}
            >
              Contas fixas
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-12 justify-start"
              onClick={() => setMoreView("settings")}
            >
              Configurações
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-12 justify-start"
              onClick={() => setMoreView("appearance")}
            >
              Aparência
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-12 justify-start"
              onClick={handleLogout}
            >
              Sair
            </Button>
          </div>
        </main>
      )}
      <nav
        aria-label="Navegação"
        className="fixed inset-x-0 bottom-0 z-10 border-t border-border bg-background"
      >
        <div className="mx-auto flex max-w-[480px]">
          {TABS.map(({ id, label }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "page" : undefined}
                className={`relative flex min-h-12 flex-1 flex-col items-center justify-center gap-1 text-sm ${
                  active
                    ? "font-semibold text-foreground"
                    : "text-muted-foreground"
                }`}
                onClick={() => {
                  setTab(id);
                  setJoinedGroupId(null);
                  if (id === "more") setMoreView("menu");
                }}
              >
                <span
                  aria-hidden="true"
                  className={`size-[5px] rounded-full ${active ? "bg-valor" : "bg-transparent"}`}
                />
                {label}
                {id === "pending" && pendingCount > 0 && (
                  <span
                    aria-label={`${pendingCount} pra conferir`}
                    className="absolute top-0.5 left-1/2 ml-2 min-w-4 rounded-full bg-valor px-1 text-center text-[11px] leading-4 font-semibold text-background"
                  >
                    {pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
