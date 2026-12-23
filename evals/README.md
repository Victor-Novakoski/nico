# Evals da IA

Frases com o rascunho esperado, para medir a IA a cada troca de prompt ou modelo (decisões 002 e 005). Métricas, notas mínimas, base medida e o roteiro dos dados reais estão na decisão 014.

## Arquivos

- `examples/frases.jsonl`: 30 frases **inventadas** (pessoas, cartões e lojas fictícios), versionadas. A CI roda só estas.
- `real/`: frases reais, no mesmo formato. **Fica fora do git** (está no `.gitignore`, decisão 005): nada de `real/` entra em commit.
- O leitor do formato é `backend/src/nico/eval_cases.py`. O runner que chama os provedores e compara campo a campo é `backend/src/nico/evals.py`.

## Formato

JSONL: um caso por linha, linhas em branco são ignoradas, campos desconhecidos são recusados. Exemplo (quebrado em várias linhas aqui; no arquivo é uma linha só):

```json
{
  "id": "c01",
  "text": "120 no Mercado Bom Preço no Cartão Azul",
  "today": "2026-11-25",
  "methods": [{"id": "azul", "aliases": ["cartão azul", "azul"], "type": "credito"}],
  "people": [{"id": "fulana", "names": ["Fulana"]}],
  "expected": [
    {
      "description": "mercado",
      "amount_cents": 12000,
      "method_id": "azul",
      "purchase_date": "2026-11-25",
      "installments": 1,
      "person_id": null
    }
  ],
  "tags": ["basico"]
}
```

- `today`, `methods` e `people` viram o contexto enviado ao provedor (as listas fechadas).
- `expected` é o que `schema.validate` produz a partir de uma extração correta, não o que o modelo escreve: valor em centavos, data calculada em relação a `today` (sem data na frase vale `today`), `method_id` e `person_id` das listas ou `null`.
- Sem meio na frase, `method_id` é `null`: o meio principal é aplicado depois, pelo código (decisão 009). Sem valor, `amount_cents` é `null`. Sem pessoa citada, `person_id` é `null`.
- "Nx" num meio à vista (débito, Pix, dinheiro) fica com `installments: 1` (decisão 010).
- `description` é só uma dica curta; a comparação será aproximada.
- "Metade é do Beltrano" hoje vira um item só com `person_id` do Beltrano: o schema da IA ainda não tem divisão entre pessoas. Quando tiver, estes casos (tag `metade`) mudam.
- Valor por extenso ("cento e vinte") conta como valor: `parse_brl` e a conferência leem extenso (`nico/spelled.py`). Em frase ambígua ("cem e cinquenta", "doze cinquenta") nada é lido e `amount_cents` é `null`.
- `tags` dizem o que o caso testa (`virgula-decimal`, `milhar`, `parcelas`, `ontem`, `dia-n`, `dois-gastos`, `pessoa`, `sem-meio`, `sem-valor`...).

## Como rodar

A partir da raiz, com o venv do backend:

```
backend/.venv/bin/python -m nico.evals --set examples --provider rules
backend/.venv/bin/python -m nico.evals --set examples --provider ollama --limit 10
backend/.venv/bin/python -m nico.evals --set real --provider groq
```

- `--set examples` usa `examples/frases.jsonl`; `--set real` usa `real/frases.jsonl` (fora do git). `--provider` aceita `rules` (padrão), `ollama`, `groq`, `cloudflare` e `openrouter`; os de IA leem as variáveis de ambiente do próprio provedor. `--limit N` roda só os N primeiros casos.
- O relatório mostra acerto por campo e acerto exato (todos os campos menos a descrição), cada um com o IC 95%; casos com número de rascunhos errado; falhas, no total e por tipo de erro (`ProviderUnavailable`, `ValidationError`, `NotUnderstood`...); tempo por caso (média, p50 e p95); e a lista de casos com problema.
- O IC 95% vem de bootstrap de casos: 2.000 reamostras com `random.Random(42)`, então o mesmo conjunto dá sempre o mesmo intervalo. Com 30 casos o intervalo é largo (decisão 014).
- O p50 e o p95 usam posto mais próximo: o p95 de 20 tempos é o 19º menor; de 10 tempos, o maior.
- `--min-exact N` e `--min-field campo=N` (repetível) são notas mínimas em número de acertos: abaixo de alguma, o runner imprime qual e sai com código 1. A CI roda o `rules` com essas notas; quando um PR melhorar a base, sobe os números aqui e na tabela da decisão 014.
- A comparação casa esperados e previstos pelo algoritmo húngaro (`scipy.optimize.linear_sum_assignment`, custo = número de campos diferentes), então a ordem dos rascunhos não importa. Os campos contam só nos pares casados; esperado sem par erra todos; previsto a mais não muda os campos, mas o caso deixa de ser exato. O `scipy` é só do extra `dev`.
- A descrição é aproximada: vale se uma contém a outra, sem acento nem maiúscula.
- Com `--set real`, o relatório só mostra ids de casos e nomes de campos, nunca a frase nem a descrição. Falha de provedor aparece só pelo nome do tipo do erro.

## Validar

A partir da raiz do repositório:

```
backend/.venv/bin/pytest backend/tests/test_eval_cases.py -q
```

O teste confere que cada linha é JSON válido no formato, os ids são únicos, os meios e pessoas esperados existem nas listas do caso e os valores esperados aparecem na frase.
