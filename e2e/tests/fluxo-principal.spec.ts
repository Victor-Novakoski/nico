import { expect, test, type Page } from "@playwright/test";

const email = process.env.E2E_EMAIL ?? "e2e@example.com";
const password = process.env.E2E_PASSWORD ?? "";

// Os dois casos dividem o mesmo banco: rodam um depois do outro.
test.describe.configure({ mode: "serial" });

async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: /Como foi/ })).toBeVisible();
}

// Prepara pela API (com o cookie do login): grupo com duas pessoas e um
// cartão de crédito com apelido. Cada teste usa um nome só seu.
async function prepare(page: Page, tag: string) {
  const api = page.request;
  const people = await (await api.get("/api/people")).json();
  const me = people.find((p: { name: string }) => p.name === "Pessoa de Teste");
  const group = await (
    await api.post("/api/groups", { data: { name: `Casa ${tag}` } })
  ).json();
  const second = await api.post(`/api/groups/${group.id}/people`, {
    data: { name: `Dona ${tag}` },
  });
  expect(second.ok()).toBeTruthy();
  const card = await (
    await api.post("/api/payment-methods", {
      data: {
        name: `Cartão ${tag}`,
        owner_id: me.id,
        kind: "credito",
        closing_day: 31,
        due_day: 10,
      },
    })
  ).json();
  const alias = await api.post(`/api/payment-methods/${card.id}/aliases`, {
    data: { alias: tag },
  });
  expect(alias.ok()).toBeTruthy();
  return { group: `Casa ${tag}`, card: `Cartão ${tag}` };
}

// Abre a fatura e escolhe o cartão (só troca se não for o que já vem marcado:
// o select só dispara mudança quando o valor muda, como numa pessoa de verdade).
async function openInvoice(page: Page, card: string) {
  await page.getByRole("button", { name: "Fatura", exact: true }).click();
  const select = page.getByLabel("Cartão", { exact: true });
  await expect(select).toHaveValue(/.+/);
  const current = await select.locator("option:checked").textContent();
  if (current !== card) await select.selectOption({ label: card });
}

async function enterPurchase(page: Page, alias: string, group: string) {
  await page
    .getByLabel("Conte o gasto ou a entrada do jeito que vier")
    .fill(`120 mercado ${alias} 3x`);
  await page.getByRole("button", { name: "Montar lançamentos" }).click();
  await page.getByRole("button", { name: "Ajustar mercado" }).click();
  await expect(page.getByLabel("Descrição")).toHaveValue("mercado");
  await expect(page.getByLabel("Valor (R$)")).toHaveValue("120,00");
  await expect(page.getByLabel("Parcelas")).toHaveValue("3");
  await page.getByLabel("De quem é").selectOption({ label: group });
}

test("lançar, conferir e ver a parcela na fatura", async ({ page }) => {
  await login(page);
  const { group, card } = await prepare(page, "roxinho");

  await page.reload();
  await expect(page.getByRole("heading", { name: /Como foi/ })).toBeVisible();
  await enterPurchase(page, "roxinho", group);
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText(/Salvo como pendente: mercado/)).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Navegação" });
  await nav.getByRole("button", { name: /Conferir/ }).click();
  await expect(
    page.getByRole("heading", { name: "Pra conferir" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /mercado/ }).click();
  await page.getByRole("button", { name: "Conferir", exact: true }).click();
  await expect(page.getByText("Nada pra conferir.")).toBeVisible();

  await nav.getByRole("button", { name: "Mês" }).click();
  await page.getByRole("button", { name: "Fatura", exact: true }).click();
  await openInvoice(page, card);
  await expect(page.getByText("parcela 1/3")).toBeVisible();
  await expect(page.getByTestId("invoice-total")).toHaveText(/40,00/);
  const perPerson = page.getByRole("heading", { name: "Por pessoa" });
  await expect(perPerson).toBeVisible();
  const totals = page.locator("[data-testid^='person-total-']");
  await expect(totals).toHaveCount(2);
  await expect(totals.first()).toHaveText(/20,00/);
  await expect(totals.last()).toHaveText(/20,00/);
});

test("o mesmo lançamento enviado duas vezes aparece uma vez só", async ({
  page,
}) => {
  await login(page);
  const { group, card } = await prepare(page, "azulzinho");

  await page.reload();
  await expect(page.getByRole("heading", { name: /Como foi/ })).toBeVisible();
  await enterPurchase(page, "azulzinho", group);
  await page.getByRole("button", { name: "Salvar", exact: true }).dblclick();
  await expect(page.getByText(/Salvo como pendente: mercado/)).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Navegação" });
  await nav.getByRole("button", { name: /Conferir/ }).click();
  await expect(page.getByRole("button", { name: /mercado/ })).toHaveCount(1);

  await nav.getByRole("button", { name: "Mês" }).click();
  await openInvoice(page, card);
  await expect(page.getByText("parcela 1/3")).toHaveCount(1);
  await expect(page.getByTestId("invoice-total")).toHaveText(/40,00/);
});

test("lançar uma compra que já está na parcela 3 de 10", async ({ page }) => {
  await login(page);
  const { group, card } = await prepare(page, "verdinho");

  await page.reload();
  await expect(page.getByRole("heading", { name: /Como foi/ })).toBeVisible();
  await page.getByRole("button", { name: "Lançar na mão" }).click();
  const form = page.getByRole("region", { name: "Lançar na mão" });
  await form.getByLabel("Valor").first().fill("50,00");
  await form.getByLabel("Descrição").fill("geladeira");
  await form.getByLabel("Meio de pagamento").selectOption({ label: card });
  await form.getByLabel("Parcelas", { exact: true }).fill("10");
  await form.getByLabel("Já está em andamento").click();
  await form.getByLabel("Parcela atual").fill("3");
  await expect(form.getByText(/parcelas 3 a 10, em 8 faturas/)).toBeVisible();
  await form.getByLabel("De quem é").selectOption({ label: group });
  await form.getByRole("button", { name: "Salvar como pendente" }).click();
  await expect(page.getByText(/50,00 por parcela/)).toBeVisible();

  const nav = page.getByRole("navigation", { name: "Navegação" });
  await nav.getByRole("button", { name: /Conferir/ }).click();
  await expect(page.getByText(/parcelas 3 a 10/)).toBeVisible();
  await page.getByRole("button", { name: /geladeira/ }).click();
  await expect(page.getByLabel("Valor que falta (R$)")).toHaveValue("400,00");
  await expect(
    page.getByText(/Parcela 3 na fatura de .*parcela 10/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Conferir", exact: true }).click();
  await expect(page.getByRole("button", { name: /geladeira/ })).toHaveCount(0);

  await nav.getByRole("button", { name: "Mês" }).click();
  await openInvoice(page, card);
  await expect(page.getByText("parcela 3/10")).toBeVisible();
  await expect(page.getByTestId("invoice-total")).toHaveText(/50,00/);
});

test("conferir a fatura com o arquivo do banco e lançar o que falta", async ({
  page,
}) => {
  await login(page);
  const { card } = await prepare(page, "amarelinho");

  // Data de hoje no fuso do navegador: cai sempre na fatura aberta.
  const now = new Date();
  const today = [now.getDate(), now.getMonth() + 1, now.getFullYear()]
    .map((n) => String(n).padStart(2, "0"))
    .join("/");
  const file = {
    name: "fatura.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        "data;descricao;valor",
        `${today};PAG*Padaria Sol;12,50`,
        `${today};Loja Mar 3/10;100,00`,
      ].join("\n"),
    ),
  };

  await page.reload();
  const nav = page.getByRole("navigation", { name: "Navegação" });
  await nav.getByRole("button", { name: "Mês" }).click();
  await openInvoice(page, card);
  await page.getByLabel("Arquivo da fatura (CSV ou OFX)").setInputFiles(file);
  const missing = page.getByRole("region", { name: "Faltam no Nico" });
  await expect(missing.getByText("parcela 3/10")).toBeVisible();

  await missing.getByRole("button", { name: "Lançar Padaria Sol" }).click();
  await expect(missing.getByText("Padaria Sol")).toHaveCount(0);
  await missing.getByRole("button", { name: "Lançar Loja Mar" }).click();
  await expect(
    page.getByText("Todas as compras do arquivo batem com a fatura do Nico."),
  ).toBeVisible();
  await expect(page.getByTestId("invoice-total")).toHaveText(/112,50/);

  await nav.getByRole("button", { name: /Conferir/ }).click();
  await expect(page.getByRole("button", { name: /Padaria Sol/ })).toBeVisible();
  await expect(page.getByText(/parcelas 3 a 10/)).toBeVisible();
});
