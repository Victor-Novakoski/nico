# 016. Compra parcelada que já está em andamento

- **Data:** 2026-12-22
- **Status:** ativa (issue #62; opção A, seguida pela recomendação com a autonomia dada pelo dono)

## Contexto

Quem começa a usar o Nico já tem compras parceladas correndo no cartão. "Parcela 3/10 de 50" não diz se 50 é a parcela ou o total, e lançar 10 parcelas a partir de hoje criaria fatura errada. Por isso as regras recusam a frase e abrem o formulário, que hoje também não resolve: só sabe começar da parcela 1.

Lançar com a data original funciona em parte, mas exige lembrar a data e o total, enche faturas antigas que já foram pagas e, em grupo, faz o saldo cobrar de novo as parcelas passadas, porque o saldo usa o valor total da compra (`routes/groups.py`).

## Opções

**A. Começar da parcela atual (escolhida).** A pessoa informa a parcela atual (3), o número de parcelas (10) e se o valor é o da parcela ou o total. O app cria só as parcelas 3 a 10.

**B. Usar a data original.** Nada muda no cálculo: a pessoa informa a data e o total da compra, e o app cria as 10 parcelas, inclusive nas faturas passadas. Sem código novo, mas com os problemas acima.

**C. Uma compra nova com o que falta.** "8x de 50" a partir de hoje. Também sem código novo, mas a fatura mostra "parcela 1/8" enquanto o banco mostra "3/10", e conferir uma contra a outra fica difícil.

## Decisão (opção A)

- **Formulário, só no crédito e com 2 parcelas ou mais:** uma caixa "Já está em andamento", desligada. Ligada, mostra "Parcela atual" (de 2 ao número de parcelas) e "O valor é" com "da parcela" (padrão, é o que a fatura do banco mostra) ou "total da compra".
- **Em qual fatura:** a parcela atual entra na fatura aberta na data do lançamento (regra da 008), e as outras seguem uma por mês. A data continua editável: para pôr a parcela em outra fatura, muda-se a data. Antes de salvar, o formulário mostra quais parcelas vai lançar ("parcelas 3 a 10, em 8 faturas"); o mês de cada fatura quem calcula é o backend, e aparece em Conferir.
- **Valor gravado:** `purchase.total_cents` guarda só o que falta, ou seja, a soma das parcelas criadas. Assim "soma das parcelas = total" (decisão 014) e o saldo do grupo continuam certos sem mudar nenhuma consulta. Nada das parcelas já pagas entra no app.
  - Valor da parcela: `valor × (parcelas − atual + 1)`.
  - Total da compra: divide como na 008 e soma da parcela atual em diante. O centavo que sobra fica na parcela 1, que já passou.
- **Banco:** coluna nova `purchase.first_installment` (padrão 1, entre 1 e `installments`). `installments` continua sendo 10, e as linhas de `installment` levam os números 3 a 10; a fatura já mostra "parcela 3/10" sem mudança.
- **Conta no código**, no backend (decisão 002). `POST /api/purchases` ganha dois campos opcionais:
  - `first_installment`: a parcela atual, padrão 1;
  - `amount_is`: `"total"` (padrão, como hoje) ou `"parcela"`, dizendo o que é o `total_cents` enviado.

  A resposta traz em `total_cents` o que falta. No `PATCH`, `total_cents` é sempre o que falta, e `first_installment` pode mudar.
- **Frase (#420, 23/12/2026):** "tênis 450, 3 de 10", "parcela 3 de 10" e "parcela 3/10" viram um rascunho em andamento, e o valor dito entra como o da parcela; a pessoa troca para o total antes de salvar.
  - "3/10" sozinho é data. "3 de 10" sem valor e sem a palavra "parcela" não é lido.
  - "389 de 10" (a transcrição grudou "380, 9 de 10") entra sem o valor e sem a parcela atual, para preencher.
  - Sem cartão na frase, o meio principal só entra se for de crédito.
  - Quem lê é só o código (`ongoing.py`); a IA não conhece parcela em andamento.

## Consequência

- A data de uma compra em andamento é a do lançamento, não a da compra original.
- O valor total original não fica guardado; Conferir mostra "Valor que falta" e "parcelas 3 a 10".
- Na edição, o valor mostrado é o que falta. Mudar o valor ou a data refaz só as parcelas da atual em diante.
