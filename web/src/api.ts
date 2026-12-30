const GENERIC_ERROR = "Algo deu errado. Tente de novo.";
const INVALID_FIELDS = "Confira os campos e tente de novo.";

export type User = { email: string; person_id: string };

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export class UnauthorizedError extends ApiError {
  constructor(message = "Sessão expirada. Entre de novo.") {
    super(401, message);
    this.name = "UnauthorizedError";
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function onUnauthorized(cb: (() => void) | null): void {
  unauthorizedHandler = cb;
}

type ApiOptions = { handleUnauthorized?: boolean };

async function errorDetail(res: Response): Promise<string> {
  try {
    const data = await res.json();
    const detail = data?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      // Só as mensagens dos nossos validadores ("Value error, ...") estão em
      // português; as padrão do Pydantic vêm em inglês e viram a genérica.
      const msgs = detail
        .map((d) => (typeof d?.msg === "string" ? d.msg : ""))
        .filter((m) => m.startsWith("Value error, "))
        .map((m) => m.replace(/^Value error, /, ""));
      return msgs.length > 0 ? msgs.join(" ") : INVALID_FIELDS;
    }
  } catch {
    // corpo vazio ou não é JSON
  }
  return GENERIC_ERROR;
}

export async function apiFetch<T = unknown>(
  path: string,
  init: RequestInit = {},
  { handleUnauthorized = true }: ApiOptions = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (
    init.body !== undefined &&
    init.body !== null &&
    !(init.body instanceof FormData) &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(path, { ...init, headers, credentials: "include" });
  if (res.status === 401) {
    const message = await errorDetail(res);
    if (handleUnauthorized) {
      unauthorizedHandler?.();
      throw new UnauthorizedError();
    }
    throw new ApiError(401, message);
  }
  if (!res.ok) throw new ApiError(res.status, await errorDetail(res));
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export function login(
  email: string,
  password: string,
): Promise<{ email: string }> {
  return apiFetch(
    "/api/login",
    { method: "POST", body: JSON.stringify({ email, password }) },
    { handleUnauthorized: false },
  );
}

export function me(): Promise<User> {
  return apiFetch<User>("/api/me");
}

export function logout(): Promise<void> {
  return apiFetch<void>("/api/logout", { method: "POST" });
}

export type Kind = "credito" | "debito" | "pix" | "dinheiro";

export type PaymentMethod = {
  id: string;
  name: string;
  owner_id: string;
  kind: Kind;
  closing_day: number | null;
  due_day: number | null;
  aliases: string[];
  // Arquivado some das escolhas; faturas e gastos ficam.
  archived: boolean;
};

export type Person = { id: string; name: string };

export type NewPaymentMethod = {
  name: string;
  owner_id: string;
  kind: Kind;
  closing_day?: number;
  due_day?: number;
};

export function listPaymentMethods(
  includeArchived = false,
): Promise<PaymentMethod[]> {
  return apiFetch<PaymentMethod[]>(
    `/api/payment-methods${includeArchived ? "?include_archived=true" : ""}`,
  );
}

export function createPaymentMethod(
  data: NewPaymentMethod,
): Promise<PaymentMethod> {
  return apiFetch<PaymentMethod>("/api/payment-methods", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export type PaymentMethodPatch = {
  name?: string;
  closing_day?: number;
  due_day?: number;
  // "refazer" corrige um cadastro errado; "manter" deixa as faturas já gravadas.
  invoices?: "refazer" | "manter";
  archived?: boolean;
};

export function updatePaymentMethod(
  id: string,
  data: PaymentMethodPatch,
): Promise<PaymentMethod> {
  return apiFetch<PaymentMethod>(
    `/api/payment-methods/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify(data) },
  );
}

export function addAlias(id: string, alias: string): Promise<PaymentMethod> {
  return apiFetch<PaymentMethod>(
    `/api/payment-methods/${encodeURIComponent(id)}/aliases`,
    { method: "POST", body: JSON.stringify({ alias }) },
  );
}

/** Só meio nunca usado; o usado a API recusa (409) e só dá para arquivar. */
export function deletePaymentMethod(id: string): Promise<void> {
  return apiFetch<void>(`/api/payment-methods/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function removeAlias(id: string, alias: string): Promise<PaymentMethod> {
  return apiFetch<PaymentMethod>(
    `/api/payment-methods/${encodeURIComponent(id)}/aliases/${encodeURIComponent(alias)}`,
    { method: "DELETE" },
  );
}

export function listPeople(): Promise<Person[]> {
  return apiFetch<Person[]>("/api/people");
}

export type GroupSummary = {
  id: string;
  name: string;
  role: "dono" | "membro";
};

export type GroupMember = {
  id: string;
  name: string;
  role: "dono" | "membro";
  has_login?: boolean;
};

export type GroupDetail = {
  id: string;
  name: string;
  role: "dono" | "membro";
  members: GroupMember[];
  my_privacy: { show_expenses: "grupo" | "todos"; show_income: boolean };
};

export function listGroups(): Promise<GroupSummary[]> {
  return apiFetch<GroupSummary[]>("/api/groups");
}

export function createGroup(name: string): Promise<GroupDetail> {
  return apiFetch<GroupDetail>("/api/groups", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export function getGroup(id: string): Promise<GroupDetail> {
  return apiFetch<GroupDetail>(`/api/groups/${encodeURIComponent(id)}`);
}

// Só o dono renomeia; a API devolve o grupo inteiro, já com o nome novo.
export function renameGroup(
  groupId: string,
  name: string,
): Promise<GroupDetail> {
  return apiFetch<GroupDetail>(`/api/groups/${encodeURIComponent(groupId)}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export function addGroupPerson(
  groupId: string,
  name: string,
): Promise<{ id: string; name: string }> {
  return apiFetch(`/api/groups/${encodeURIComponent(groupId)}/people`, {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

// Com `personId`, o convite é para um membro sem login; sem ele, é comum.
export function createInvite(
  groupId: string,
  personId?: string,
): Promise<{ token: string; expires_at: string }> {
  return apiFetch(`/api/groups/${encodeURIComponent(groupId)}/invites`, {
    method: "POST",
    ...(personId ? { body: JSON.stringify({ person_id: personId }) } : {}),
  });
}

export type OpenInvite = {
  id: string;
  created_by: string;
  expires_at: string;
  person_name: string | null;
};

export function listInvites(groupId: string): Promise<OpenInvite[]> {
  return apiFetch<OpenInvite[]>(
    `/api/groups/${encodeURIComponent(groupId)}/invites`,
  );
}

export function cancelInvite(groupId: string, inviteId: string): Promise<void> {
  return apiFetch<void>(
    `/api/groups/${encodeURIComponent(groupId)}/invites/${encodeURIComponent(inviteId)}`,
    { method: "DELETE" },
  );
}

export function leaveGroup(groupId: string): Promise<void> {
  return apiFetch<void>(
    `/api/groups/${encodeURIComponent(groupId)}/members/me`,
    { method: "DELETE" },
  );
}

export type PrivacyChange =
  { show_expenses: "grupo" | "todos" } | { show_income: boolean };

export function updateGroupPrivacy(
  groupId: string,
  change: PrivacyChange,
): Promise<GroupDetail["my_privacy"]> {
  return apiFetch(`/api/groups/${encodeURIComponent(groupId)}/members/me`, {
    method: "PATCH",
    body: JSON.stringify(change),
  });
}

export type DraftSources = Record<
  string,
  "frase" | "padrao" | "ia" | "historico"
>;

export type DraftSpan = { field: string; start: number; end: number };

export type Draft = {
  description: string;
  amount_cents: number;
  method_id: string | null;
  method_type: Kind | null;
  person_id: string;
  purchase_date: string;
  installments: number;
  // Compra em andamento: a parcela atual; o valor é o de cada parcela.
  first_installment?: number | null;
  missing: string[];
  // A frase diz que se repete ("por mês", "fixo").
  looks_recurring?: boolean;
  sources: DraftSources;
  spans?: DraftSpan[];
  category_id?: string | null;
  kind?: "gasto" | "entrada";
  // Só de entrada: o dia em que se repete todo mês; null é uma vez só.
  recurring_day?: number | null;
};

export type ParseResult = {
  understood: boolean;
  drafts: Draft[];
  fallback?: string;
  // Com `fallback`: o que o formulário deve abrir.
  fallback_kind?: "gasto" | "entrada";
  // "estorno": a frase não vira lançamento; a tela explica o que fazer.
  fallback_reason?: "estorno" | null;
  origin?: string;
  // Trechos com valor que a IA não pôs em nenhum rascunho.
  left_out?: string[];
};

export function parseDrafts(text: string): Promise<ParseResult> {
  return apiFetch<ParseResult>("/api/drafts/parse", {
    method: "POST",
    body: JSON.stringify({ text }),
  });
}

/** Leitura para pintar a frase no campo: só as regras, sem chamar a IA. */
export function previewDrafts(text: string): Promise<ParseResult> {
  return apiFetch<ParseResult>("/api/drafts/parse", {
    method: "POST",
    body: JSON.stringify({ text, rules_only: true }),
  });
}

// Só o que foi ouvido: quem lê os gastos é parseDraft, depois que a pessoa confere.
export type AudioResult = { transcript: string | null };

export function parseAudio(blob: Blob): Promise<AudioResult> {
  const form = new FormData();
  form.append("file", blob, "audio");
  return apiFetch<AudioResult>("/api/drafts/audio", {
    method: "POST",
    body: form,
  });
}

export type PurchaseStatus = "pendente" | "conferido";

export type NewPurchase = {
  id: string;
  payment_method_id: string;
  description: string;
  total_cents: number;
  purchase_date: string;
  installments: number;
  // Parcela atual de uma compra em andamento; ausente vale 1.
  first_installment?: number;
  // O que é o total_cents enviado; ausente vale "total".
  amount_is?: "total" | "parcela";
  status: PurchaseStatus;
  group_id?: string | null;
  category_id?: string | null;
  shares?: { person_id: string; weight: number }[];
};

export type Category = {
  id: string;
  name: string;
  parent_id: string | null;
  group_id: string | null;
  children: Category[];
};

export function listCategories(): Promise<Category[]> {
  return apiFetch<Category[]>("/api/categories");
}

export function createPurchase(data: NewPurchase): Promise<Purchase> {
  return apiFetch<Purchase>("/api/purchases", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export type PurchaseShare = { person_id: string; weight: number };

export type PurchaseInstallment = {
  number: number;
  amount_cents: number;
  invoice: {
    year: number;
    month: number;
    closing_date: string;
    due_date: string;
  };
};

export type Purchase = {
  id: string;
  payment_method_id: string;
  group_id: string | null;
  category_id?: string | null;
  description: string;
  total_cents: number;
  purchase_date: string;
  installments: number;
  first_installment?: number;
  status: PurchaseStatus;
  created_by_person_id: string;
  shares: PurchaseShare[];
  installments_list: PurchaseInstallment[];
};

export type PurchasePatch = {
  description?: string;
  total_cents?: number;
  payment_method_id?: string;
  purchase_date?: string;
  installments?: number;
  first_installment?: number;
  status?: PurchaseStatus;
  shares?: PurchaseShare[];
  group_id?: string | null;
  // Null tira a categoria.
  category_id?: string | null;
};

export function listPurchases(status?: PurchaseStatus): Promise<Purchase[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  return apiFetch<Purchase[]>(`/api/purchases${query}`);
}

export function getPurchase(id: string): Promise<Purchase> {
  return apiFetch<Purchase>(`/api/purchases/${encodeURIComponent(id)}`);
}

/** Apaga a compra inteira, com todas as parcelas. */
export function deletePurchase(id: string): Promise<void> {
  return apiFetch<void>(`/api/purchases/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function updatePurchase(
  id: string,
  data: PurchasePatch,
): Promise<Purchase> {
  return apiFetch<Purchase>(`/api/purchases/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  });
}

export type InvoiceItem = {
  purchase_id: string;
  description: string;
  purchase_date: string;
  installment_number: number;
  installments: number;
  amount_cents: number;
  status: PurchaseStatus;
  shares: Record<string, number>;
};

export type Invoice = {
  payment_method_id: string;
  year: number;
  month: number;
  opening_date: string;
  closing_date: string;
  due_date: string;
  exists: boolean;
  total_cents: number;
  per_person: Record<string, number>;
  pending_count: number;
  items: InvoiceItem[];
};

export function getCurrentInvoice(methodId: string): Promise<Invoice> {
  return apiFetch<Invoice>(
    `/api/payment-methods/${encodeURIComponent(methodId)}/invoices/current`,
  );
}

export function getInvoice(
  methodId: string,
  year: number,
  month: number,
): Promise<Invoice> {
  return apiFetch<Invoice>(
    `/api/payment-methods/${encodeURIComponent(methodId)}/invoices/${year}/${month}`,
  );
}

// Contrato da decisão 017.
export type StatementLine = {
  date: string;
  description: string;
  amount_cents: number;
  installment_number: number;
  installments: number;
  // Data a usar ao lançar a linha.
  purchase_date: string;
};

export type InvoiceCheckResult = {
  statement_total_cents: number;
  invoice_total_cents: number;
  matched: {
    line: StatementLine;
    purchase_id: string;
    description: string;
    amount_cents: number;
    exact: boolean;
  }[];
  missing: StatementLine[];
  extra: {
    purchase_id: string;
    description: string;
    purchase_date: string;
    amount_cents: number;
    installment_number: number;
    installments: number;
  }[];
  credits: StatementLine[];
};

export function checkInvoice(
  cardId: string,
  year: number,
  month: number,
  file: File,
): Promise<InvoiceCheckResult> {
  const form = new FormData();
  form.append("file", file);
  return apiFetch<InvoiceCheckResult>(
    `/api/payment-methods/${encodeURIComponent(cardId)}/invoices/${year}/${month}/check`,
    { method: "POST", body: form },
  );
}

export type CashItem = {
  purchase_id: string;
  description: string;
  purchase_date: string;
  amount_cents: number;
  status: PurchaseStatus;
  payment_method_id: string;
  shares: Record<string, number>;
};

export type CashMonth = {
  year: number;
  month: number;
  total_cents: number;
  per_person: Record<string, number>;
  pending_count: number;
  items: CashItem[];
};

export function getCashMonth(year: number, month: number): Promise<CashMonth> {
  return apiFetch<CashMonth>(`/api/months/${year}/${month}/cash`);
}

export type CategorySummarySub = {
  id: string;
  name: string;
  total_cents: number;
};

export type CategorySummaryItem = CategorySummarySub & {
  subcategories: CategorySummarySub[];
};

export type CategorySummary = {
  total_cents: number;
  categories: CategorySummaryItem[];
  uncategorized_cents: number;
};

export function getMonthCategories(
  year: number,
  month: number,
  personId?: string,
): Promise<CategorySummary> {
  const query = personId ? `?person_id=${encodeURIComponent(personId)}` : "";
  return apiFetch<CategorySummary>(
    `/api/months/${year}/${month}/categories${query}`,
  );
}

export type Settings = {
  default_method_id: string | null;
  ai_enabled: boolean;
};

export type SettingsPatch = {
  default_method_id?: string | null;
  ai_enabled?: boolean;
};

export function getSettings(): Promise<Settings> {
  return apiFetch<Settings>("/api/me/settings");
}

export function updateSettings(data: SettingsPatch): Promise<Settings> {
  return apiFetch<Settings>("/api/me/settings", {
    method: "PATCH",
    body: JSON.stringify(data),
  });
}

export type InviteInfo = {
  group_name: string;
  invited_by: string;
  // Nome do membro para quem o convite foi feito (null: convite comum).
  person_name?: string | null;
};

// Em convite ligado a um membro, o nome já existe e não é enviado.
export type InviteSignup = {
  email: string;
  name?: string;
  password: string;
};

export type InviteAccepted = {
  group_id: string;
  group_name: string;
  email: string;
};

// O token vai só no corpo, nunca no endereço.
export function lookupInvite(token: string): Promise<InviteInfo> {
  return apiFetch<InviteInfo>(
    "/api/invites/lookup",
    { method: "POST", body: JSON.stringify({ token }) },
    { handleUnauthorized: false },
  );
}

// Sem login, `signup` cria a conta e já abre a sessão.
export function acceptInvite(
  token: string,
  signup?: InviteSignup,
): Promise<InviteAccepted> {
  return apiFetch<InviteAccepted>(
    "/api/invites/accept",
    { method: "POST", body: JSON.stringify({ token, ...signup }) },
    { handleUnauthorized: false },
  );
}

export type BalanceMember = {
  person_id: string;
  name: string;
  balance_cents: number;
};

export type BalanceTransfer = {
  from_person_id: string;
  from_name: string;
  to_person_id: string;
  to_name: string;
  amount_cents: number;
};

export type Settlement = {
  id: string;
  from_person_id: string;
  from_name: string;
  to_person_id: string;
  to_name: string;
  amount_cents: number;
  paid_on: string;
  can_delete: boolean;
};

export type GroupBalance = {
  members: BalanceMember[];
  transfers: BalanceTransfer[];
  settlements: Settlement[];
};

export function getGroupBalance(groupId: string): Promise<GroupBalance> {
  return apiFetch<GroupBalance>(
    `/api/groups/${encodeURIComponent(groupId)}/balance`,
  );
}

export type NewSettlement = {
  to_person_id: string;
  amount_cents: number;
  paid_on?: string;
  from_person_id?: string;
};

export function createSettlement(
  groupId: string,
  data: NewSettlement,
): Promise<{ id: string }> {
  return apiFetch(`/api/groups/${encodeURIComponent(groupId)}/settlements`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export function deleteSettlement(
  groupId: string,
  settlementId: string,
): Promise<void> {
  return apiFetch<void>(
    `/api/groups/${encodeURIComponent(groupId)}/settlements/${encodeURIComponent(settlementId)}`,
    { method: "DELETE" },
  );
}

export type GroupPurchase = {
  id: string;
  description: string;
  purchase_date: string;
  total_cents: number;
  installments: number;
  first_installment?: number;
  status: PurchaseStatus;
  paid_by: { person_id: string; name: string };
  shares: { person_id: string; name: string; weight: number }[];
};

export function getGroupPurchases(
  groupId: string,
  year: number,
  month: number,
): Promise<GroupPurchase[]> {
  return apiFetch<GroupPurchase[]>(
    `/api/groups/${encodeURIComponent(groupId)}/purchases/${year}/${month}`,
  );
}

export type Bill = {
  id: string;
  name: string;
  due_day: number;
  // null: "varia", o valor entra a cada mês.
  amount_cents: number | null;
  payment_method_id: string;
  group_id: string | null;
  created_by_person_id: string;
  installments_total: number | null;
  start_year: number | null;
  start_month: number | null;
  active: boolean;
  shares: PurchaseShare[];
  // Nunca teve pagamento: dá para apagar de vez.
  deletable: boolean;
};

export type NewBill = {
  name: string;
  due_day: number;
  amount_cents: number | null;
  payment_method_id: string;
  group_id?: string | null;
  installments_total?: number | null;
  start_year?: number | null;
  start_month?: number | null;
  shares?: PurchaseShare[];
};

// O grupo da conta não muda depois de criada.
export type BillPatch = Partial<Omit<NewBill, "group_id">>;

export function listBills(includeInactive = false): Promise<Bill[]> {
  const query = includeInactive ? "?include_inactive=true" : "";
  return apiFetch<Bill[]>(`/api/bills${query}`);
}

export function createBill(data: NewBill): Promise<Bill> {
  return apiFetch<Bill>("/api/bills", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export function updateBill(id: string, data: BillPatch): Promise<Bill> {
  return apiFetch<Bill>(`/api/bills/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(data),
  });
}

// Encerra a conta: os pagamentos antigos ficam.
export function closeBill(id: string): Promise<void> {
  return apiFetch<void>(`/api/bills/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function reopenBill(id: string): Promise<Bill> {
  return apiFetch<Bill>(`/api/bills/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ active: true }),
  });
}

// Sem volta; a API recusa (409) conta que já teve pagamento.
export function deleteBillForever(id: string): Promise<void> {
  return apiFetch<void>(`/api/bills/${encodeURIComponent(id)}/forever`, {
    method: "DELETE",
  });
}

export type MonthBill = {
  bill_id: string;
  name: string;
  due_date: string;
  status: "paga" | "a_pagar";
  // null: "varia" ainda sem histórico para estimar.
  amount_cents: number | null;
  estimated: boolean;
  installment_number: number | null;
  installment_total: number | null;
  payment_method_id: string;
  group_id: string | null;
  purchase_id: string | null;
  can_edit: boolean;
};

export function getMonthBills(
  year: number,
  month: number,
): Promise<MonthBill[]> {
  return apiFetch<MonthBill[]>(`/api/bills/month/${year}/${month}`);
}

export function markBillPaid(
  id: string,
  year: number,
  month: number,
  amountCents: number,
): Promise<MonthBill> {
  return apiFetch<MonthBill>(
    `/api/bills/${encodeURIComponent(id)}/payments/${year}/${month}`,
    { method: "PUT", body: JSON.stringify({ amount_cents: amountCents }) },
  );
}

export function unmarkBillPaid(
  id: string,
  year: number,
  month: number,
): Promise<void> {
  return apiFetch<void>(
    `/api/bills/${encodeURIComponent(id)}/payments/${year}/${month}`,
    { method: "DELETE" },
  );
}

export type Income = {
  id: string;
  description: string;
  amount_cents: number;
  received_on: string;
  status: "pendente" | "conferido";
  recurring_income_id: string | null;
  year: number | null;
  month: number | null;
};

export type NewIncome = {
  id: string;
  description: string;
  amount_cents: number;
  received_on: string;
  status?: "pendente" | "conferido";
};

export type MonthIncomeRecurring = {
  recurring_income_id: string;
  name: string;
  due_date: string;
  status: "recebida" | "a_receber";
  // null: "varia" ainda sem histórico para estimar.
  amount_cents: number | null;
  estimated: boolean;
  income_id: string | null;
};

export type MonthIncomeExtra = {
  id: string;
  description: string;
  amount_cents: number;
  received_on: string;
  status: string;
};

export type MonthIncomePerson = {
  person_id: string;
  name: string;
  shared: boolean;
  total_cents: number | null;
};

export type MonthIncomeGroup = {
  group_id: string;
  name: string;
  total_cents: number | null;
};

export type MonthIncome = {
  year: number;
  month: number;
  recurring: MonthIncomeRecurring[];
  extras: MonthIncomeExtra[];
  received_cents: number;
  expected_cents: number;
  spending_cents: number;
  leftover_cents: number;
  estimated: boolean;
  people: MonthIncomePerson[];
  groups: MonthIncomeGroup[];
};

export function getMonthIncome(
  year: number,
  month: number,
): Promise<MonthIncome> {
  return apiFetch<MonthIncome>(`/api/incomes/month/${year}/${month}`);
}

export function markIncomeReceived(
  recurringId: string,
  year: number,
  month: number,
  amountCents: number,
  receivedOn?: string,
): Promise<Income> {
  const body: { amount_cents: number; received_on?: string } = {
    amount_cents: amountCents,
  };
  if (receivedOn) body.received_on = receivedOn;
  return apiFetch<Income>(
    `/api/incomes/recurring/${encodeURIComponent(recurringId)}/${year}/${month}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

export function unmarkIncomeReceived(
  recurringId: string,
  year: number,
  month: number,
): Promise<void> {
  return apiFetch<void>(
    `/api/incomes/recurring/${encodeURIComponent(recurringId)}/${year}/${month}`,
    { method: "DELETE" },
  );
}

/** As minhas entradas que faltam conferir. */
export function listPendingIncomes(): Promise<Income[]> {
  return apiFetch<Income[]>("/api/incomes?status=pendente");
}

export function createIncome(data: NewIncome): Promise<Income> {
  return apiFetch<Income>("/api/incomes", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export type IncomePatch = Partial<
  Pick<Income, "description" | "amount_cents" | "received_on" | "status">
>;

export function updateIncome(id: string, patch: IncomePatch): Promise<Income> {
  return apiFetch<Income>(`/api/incomes/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function deleteIncome(id: string): Promise<void> {
  return apiFetch<void>(`/api/incomes/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/** Vira renda fixa, e a entrada passa a ser o recebimento do mês em que caiu. */
export function makeIncomeRecurring(id: string): Promise<Income> {
  return apiFetch<Income>(
    `/api/incomes/${encodeURIComponent(id)}/make-recurring`,
    { method: "POST" },
  );
}

export type RecurringIncome = {
  id: string;
  name: string;
  day: number;
  // null: varia todo mês.
  amount_cents: number | null;
  active: boolean;
  // O valor fixo ou, se varia, a estimativa pelos últimos meses.
  suggested_cents: number | null;
  // Nunca teve recebimento: dá para apagar de vez.
  deletable: boolean;
};

export type NewRecurringIncome = Pick<
  RecurringIncome,
  "name" | "day" | "amount_cents"
>;

export function listRecurringIncomes(
  includeInactive = false,
): Promise<RecurringIncome[]> {
  const query = includeInactive ? "?include_inactive=true" : "";
  return apiFetch<RecurringIncome[]>(`/api/incomes/recurring${query}`);
}

export function createRecurringIncome(
  data: NewRecurringIncome,
): Promise<RecurringIncome> {
  return apiFetch<RecurringIncome>("/api/incomes/recurring", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export function updateRecurringIncome(
  id: string,
  patch: Partial<NewRecurringIncome>,
): Promise<RecurringIncome> {
  return apiFetch<RecurringIncome>(
    `/api/incomes/recurring/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify(patch) },
  );
}

/** Para de aparecer nos meses seguintes; o que já entrou continua. */
export function closeRecurringIncome(id: string): Promise<void> {
  return apiFetch<void>(`/api/incomes/recurring/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function reopenRecurringIncome(id: string): Promise<RecurringIncome> {
  return apiFetch<RecurringIncome>(
    `/api/incomes/recurring/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify({ active: true }) },
  );
}

// Sem volta; a API recusa (409) renda que já teve recebimento.
export function deleteRecurringIncomeForever(id: string): Promise<void> {
  return apiFetch<void>(
    `/api/incomes/recurring/${encodeURIComponent(id)}/forever`,
    { method: "DELETE" },
  );
}

export type MonthCard = {
  payment_method_id: string;
  name: string;
  total_cents: number;
  closing_date: string;
  due_date: string;
  status: "aberta" | "fechada";
};

// Compras do mês cuja 1ª parcela cai numa fatura de mês posterior.
export type BoughtLater = {
  payment_method_id: string;
  name: string;
  year: number;
  month: number;
  due_date: string;
  count: number;
  total_cents: number;
};

export type MonthSummary = {
  year: number;
  month: number;
  // A parte de quem pede; by_source soma exatamente este total.
  total_cents: number;
  estimated: boolean;
  by_source: { cards: number; bills: number; cash: number };
  // Cartões e contas trazem o valor cheio, o que é cobrado.
  cards: MonthCard[];
  bought_later: BoughtLater[];
  bills: { paid_count: number; count: number; total_cents: number };
  income: {
    received_cents: number;
    expected_cents: number;
    leftover_cents: number;
    estimated: boolean;
    people: {
      person_id: string;
      name: string;
      shared: boolean;
      total_cents: number | null;
    }[];
    // total_cents null: alguém do grupo não mostra a renda.
    groups: { group_id: string; name: string; total_cents: number | null }[];
  };
};

export function getMonthSummary(
  year: number,
  month: number,
): Promise<MonthSummary> {
  return apiFetch<MonthSummary>(`/api/months/${year}/${month}/summary`);
}
