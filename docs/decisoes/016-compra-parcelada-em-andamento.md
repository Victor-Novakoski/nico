# 016. Compra parcelada que já está em andamento

- **Data:** 2026-12-22
- **Status:** proposta, espera a escolha do dono (issue #62)

## Contexto

Quem começa a usar o Nico já tem compras parceladas correndo no cartão. "Parcela 3/10 de 50" não diz se 50 é a parcela ou o total, e lançar 10 parcelas a partir de hoje criaria fatura errada. Por isso as regras recusam a frase e abrem o formulário, que hoje também não resolve: só sabe começar da parcela 1.

Lançar com a data original funciona em parte, mas exige lembrar a data e o total, enche faturas antigas que já foram pagas e, em grupo, faz o saldo cobrar de novo as parcelas passadas, porque o saldo usa o valor total da compra (`routes/groups.py`).

## Opções

**A. Começar da parcela atual (recomendada).** A pessoa informa a parcela atual (3), o número de parcelas (10) e se o valor é o da parcela ou o total. O app cria só as parcelas 3 a 10.

**B. Usar a data original.** Nada muda no cálculo: a pessoa informa a data e o total da compra, e o app cria as 10 parcelas, inclusive nas faturas passadas. Sem código novo, mas com os problemas acima.

**C. Uma compra nova com o que falta.** "8x de 50" a partir de hoje. Também sem código novo, mas a fatura mostra "parcela 1/8" enquanto o banco mostra "3/10", e conferir uma contra a outra fica difícil.

## Proposta (opção A)

- **Formulário, só no crédito e com 2 parcelas ou mais:** uma caixa "Já está em andamento", desligada. Ligada, mostra "Parcela atual" (de 2 ao número de parcelas) e "O valor é" com "da parcela" (padrão, é o que a fatura do banco mostra) ou "total da compra".
- **Em qual fatura:** a parcela atual entra na fatura aberta na data do lançamento (regra da 008), e as outras seguem uma por mês. A data continua editável: para pôr a parcela em outra fatura, muda-se a data. Antes de salvar, a tela mostra o resultado: "Parcela 3 de 10 na fatura de janeiro; a última é a de agosto".
- **Valor gravado:** `purchase.total_cents` guarda só o que falta, ou seja, a soma das parcelas criadas. Assim "soma das parcelas = total" (decisão 014) e o saldo do grupo continuam certos sem mudar nenhuma consulta. Nada das parcelas já pagas entra no app.
  - Valor da parcela: `valor × (parcelas − atual + 1)`.
  - Total da compra: divide como na 008 e soma da parcela atual em diante. O centavo que sobra fica na parcela 1, que já passou.
- **Banco:** coluna nova `purchase.first_installment` (padrão 1, entre 1 e `installments`). `installments` continua sendo 10, e as linhas de `installment` levam os números 3 a 10; a fatura já mostra "parcela 3/10" sem mudança.
- **Conta no código**, no backend (decisão 002): a tela manda a parcela atual, o valor e o que ele é.
- **Frase "parcela 3/10":** continua abrindo o formulário. Preencher o formulário a partir dela fica para depois, se fizer falta.

## Consequência

- A data de uma compra em andamento é a do lançamento, não a da compra original.
- O valor total original não fica guardado; a tela mostra "faltam 400,00 em 8 parcelas".
- Na edição, o valor mostrado é o que falta. Mudar o valor ou a data refaz só as parcelas da atual em diante.
- Depois da escolha, vira 4 issues pequenas: cálculo, migração com gravação e API, formulário, edição em Conferir.
