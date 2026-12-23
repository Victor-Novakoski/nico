# 017. Conferir com o arquivo da fatura do banco

- **Data:** 2026-12-22
- **Status:** ativa (issue #49; escolhida pela sessão com a autonomia dada pelo dono, a confirmar com arquivos reais)

## Contexto

A tela de fatura mostra o total calculado, e a pessoa compara com o app do banco. Quando não bate, precisa achar a linha que falta olhando uma por uma. Os bancos deixam baixar a fatura em CSV ou OFX, e isso o código consegue ler e casar com o que foi lançado, sem IA.

## Decisão

- **Só confere, nunca lança sozinho.** O arquivo entra na tela da fatura, o app mostra o que bate, o que só está no banco e o que só está no Nico. Cada linha que falta tem um botão "Lançar", que cria a compra como **pendente**. Um toque por compra, nunca em lote.
- **Nada do arquivo é guardado** nem vai para log: ele é lido na memória e descartado. Erro de leitura nunca repete trecho do arquivo. Nada vai para a IA.
- **Formatos:** CSV com cabeçalho (data, descrição e valor, com os nomes de coluna mais comuns) e OFX. PDF fica fora: cada banco desenha o seu, e ler errado é pior que não ler.
- **Limites:** 1 MB e 2.000 linhas; só o dono do cartão, como na fatura.
- **Sinal do valor:** os bancos divergem. O sinal da maioria das linhas é o de compra; as linhas do outro sinal (pagamento, estorno) aparecem à parte e não casam.
- **Casar:** cada linha com no máximo uma parcela da fatura.
  - Compra de uma vez: valor igual e data a até 3 dias. No empate, a data mais perto e depois a descrição mais parecida.
  - Parcelada ("3/10" na descrição ou em coluna própria): mesmo número e total de parcelas, sem olhar a data, porque o banco mostra a data original. O valor pode diferir em poucos centavos (menos que o número de parcelas); aí casa, mas marcado como "valor diferente".
- **Lançar uma linha à vista** usa a data dela. Se o banco pôs nesta fatura uma compra que pelo cálculo cairia em outra (por exemplo, no dia do fechamento), a data vai para o dia mais perto que cai nesta. Sem isso ela continuaria em "falta" e poderia ser lançada duas vezes.
- **Arquivo de outro mês:** se a maioria das compras à vista está a mais de 7 dias da fatura escolhida, o app recusa com aviso.
- **Lançar uma linha parcelada** usa a decisão 016: começa da parcela da linha, com o valor da parcela, e a data é a véspera do fechamento, para cair nesta fatura.

## Contrato

`POST /api/payment-methods/{id}/invoices/{year}/{month}/check`, `multipart/form-data` com `file`. Resposta 200:

```
{
  "statement_total_cents": 12345,   // compras menos estornos; pagamento de fatura não entra
  "invoice_total_cents": 12000,     // total calculado pelo Nico
  "matched": [{"line": Linha, "purchase_id": "…", "description": "…", "amount_cents": 5000, "exact": true}],
  "missing": [Linha],               // só no banco
  "extra": [{"purchase_id": "…", "description": "…", "purchase_date": "2026-12-01",
             "amount_cents": 700, "installment_number": 1, "installments": 1}],  // só no Nico
  "credits": [Linha]
}
```

`Linha`: `date`, `description` (sem prefixo de maquininha), `amount_cents` (sempre positivo), `installment_number` e `installments` (1 e 1 se não é parcelada) e `purchase_date` (a data para usar em "Lançar").

Erros, sempre com `detail` em português: 404 cartão de outra pessoa; 413 arquivo grande; 422 formato não reconhecido, sem linhas, linhas demais ou de outro mês.

## Consequência

- Os formatos vêm da documentação e de exemplos inventados. Até testar com arquivos reais, um banco pode usar um nome de coluna que o app não conhece; ele recusa com aviso, não adivinha.
- A soma do arquivo pode não ser o total impresso, se houver saldo anterior ou encargo. A conferência de regra de cálculo com dados reais continua na #279.
