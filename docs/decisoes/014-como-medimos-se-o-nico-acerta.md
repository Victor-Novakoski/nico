# 014. Como medimos se o Nico acerta

- **Data:** 2026-12-16
- **Status:** ativa (detalha a consequência "medida por evals" da 002 e completa a 005 e a 006)

## Contexto

A 002 diz que a precisão da IA é medida por evals, mas até aqui havia só 30 frases inventadas, um relatório sem intervalo, nenhuma nota mínima na CI e nenhuma conferência contra algo de fora do próprio código. Sem número de base não dá para saber se uma troca de prompt, de modelo ou de provedor melhorou ou piorou. E sem fonte externa (a fatura do banco, o gabarito de outra pessoa), o código só confere a si mesmo.

## Decisão

### Métricas

| Métrica | Como se calcula | De onde vêm os dados | Nota mínima |
|---|---|---|---|
| Acerto por campo (valor, meio, parcelas, pessoa, data) | acertos / rascunhos esperados, por campo, depois de `schema.validate` (centavos, ids e datas já calculados pelo código) | `evals/examples` na CI; `evals/real` na máquina | CI, provedor `rules`: nenhum campo abaixo da base de hoje (32/34; pessoa 28/34). Regras são determinísticas, então a trava é por contagem, sem margem |
| Acerto da lista | casa cada esperado com um previsto pelo algoritmo húngaro (`scipy.optimize.linear_sum_assignment`), custo = número de campos diferentes; o caso acerta se o número de rascunhos bate e todo par casado tem custo 0. Previsto a mais ou a menos erra o caso | os mesmos | CI, `rules`: acerto exato ≥ 24/30. IA, no conjunto real: ≥ 80% e o limite de baixo do IC 95% acima do `rules` |
| Resposta inválida e queda na cascata, por provedor | por provedor: tentativas que falharam / tentativas, separado em limite (429), servidor (5xx), tempo esgotado e fora do schema; queda = lançamentos em que o 1º da lista não respondeu / lançamentos | eval por provedor; no app, cada tentativa da cascata gravada só com provedor, modelo e tipo do erro (hoje só fica `purchase.ai_provider` de quem respondeu) | provedor entra na cascata com inválida ≤ 5% no conjunto real; queda no app > 20% numa semana pede olhar o provedor |
| Tempo de resposta p95 | percentil 95 do tempo por caso (`time.perf_counter` em volta de `extract`), mais média e p50 | eval por provedor, rodado sem outra carga na máquina | só para a IA: p95 ≤ 8 s no provedor principal. Na CI não trava (o runner varia demais) |
| Aceite sem edição na conferência | rascunhos salvos sem nenhum campo alterado / rascunhos propostos, por campo e por provedor | precisa gravar o rascunho proposto ao lado do salvo (só campos estruturados e quais mudaram, nunca a frase) | métrica do app, não da CI; abaixo de 70% num mês pede rever o prompt |
| WER da transcrição | `jiwer.wer(transcrição de referência, transcrição do provedor)`, depois de minúsculas, sem acento e sem pontuação; números escritos do mesmo jeito nos dois lados | só `evals/real` (áudio + transcrição feita à mão); o conjunto inventado não tem áudio | ≤ 15% no conjunto real; medido à parte da extração, que roda sobre a transcrição de referência para não somar os dois erros |

- O acerto da descrição continua aproximado (uma contém a outra) e não entra no acerto exato.
- As notas mínimas da IA são provisórias: valem como ponto de partida e mudam com uma decisão nova quando o conjunto real existir.

### Comparar dois provedores

Os dois rodam nos mesmos casos, então o teste é pareado: McNemar exato sobre o acerto do caso (só A acertou contra só B acertou; `scipy.stats.binomtest(b, b + c, 0.5)`). Os casos em que os dois acertam ou os dois erram não contam. A troca só vale se p < 0,05 e o provedor novo não piora nenhum campo em mais de 5 pontos.

### Por que 30 frases dão um intervalo largo

Com n = 30 e acerto perto de 63%, o erro padrão é √(0,63 · 0,37 / 30) ≈ 8,8 pontos: o IC 95% tem uns ±17 pontos (o bootstrap abaixo deu [46,7%, 80,0%]). Para ±5 pontos são precisos uns 360 casos; para ±10, uns 90. Uma mudança de 10 pontos entre dois provedores fica dentro do ruído com 30 casos. Por isso as travas da CI usam o `rules` (determinístico) e as decisões sobre IA esperam o conjunto real, com 100 frases ou mais.

### Base medida (16/12/2026, `evals/examples`, 30 casos, 34 rascunhos)

IC 95% por bootstrap de casos (10.000 reamostras, semente 42; script fora do repositório). Desde a #276 o `nico.evals` calcula o IC sozinho, com 2.000 reamostras: o exato bate, e os campos diferem em décimos.

| | `rules` | `ollama` (`qwen2.5:3b`, CPU) | `ollama` com o ajuste abaixo | `ollama` depois da #280 (22/12) | depois da #287 (22/12) |
|---|---|---|---|---|---|
| Acerto exato (posição) | 63,3% (19/30) [46,7%, 80,0%] | 3,3% (1/30) [0,0%, 10,0%] | 13,3% (4/30) [3,3%, 26,7%] | 56,7% (17/30) [40,0%, 73,3%] | 90,0% (27/30) [76,7%, 100%] |
| Acerto exato (húngaro) | 63,3% [46,7%, 80,0%] | 3,3% [0,0%, 10,0%] | 13,3% [3,3%, 26,7%] | 56,7% [40,0%, 73,3%] | 90,0% [80,0%, 100%] |
| Valor | 64,7% (22/34) [46,2%, 84,4%] | 47,1% (16/34) [29,4%, 65,6%] | 97,1% (33/34) [90,6%, 100%] | 94,1% (32/34) [84,8%, 100%] | 97,1% (33/34) [91,2%, 100%] |
| Meio | 64,7% (22/34) [45,9%, 84,4%] | 14,7% (5/34) [2,9%, 29,7%] | 97,1% (33/34) [90,6%, 100%] | 97,1% (33/34) [90,3%, 100%] | 97,1% (33/34) [90,3%, 100%] |
| Data | 64,7% (22/34) [46,2%, 83,9%] | 29,4% (10/34) [13,9%, 47,1%] | 38,2% (13/34) [20,6%, 55,6%] | 61,8% (21/34) [44,1%, 78,8%] | 100% (34/34) |
| Parcelas | 64,7% (22/34) [45,9%, 83,9%] | 55,9% (19/34) [37,1%, 74,3%] | 100% (34/34) | 97,1% (33/34) [90,6%, 100%] | 97,1% (33/34) [91,2%, 100%] |
| Pessoa | 55,9% (19/34) [37,1%, 75,0%] | 29,4% (10/34) [14,7%, 45,5%] | 44,1% (15/34) [28,1%, 60,6%] | 97,1% (33/34) [91,2%, 100%] | 97,1% (33/34) [91,2%, 100%] |
| Falha | 26,7% (8/30) [13,3%, 43,3%] | 40,0% (12/30) [23,3%, 56,7%] | 0% (0/30) | 0% (0/30) | 0% (0/30) |
| Tempo p95 | 0,2 ms | 60,1 s (p50 3,7 s) | 5,9 s (p50 3,3 s) | 4,4 s (p50 2,5 s) | 4,5 s (p50 2,7 s) |

- O acerto da lista pelo húngaro saiu igual ao por posição em todos os casos; no Ollama, o húngaro sobe meio e data em 1 rascunho cada (c22: o rascunho certo veio em segundo, atrás de um que não existia). O caso só conta como certo se a lista inteira bate, então o exato não muda.
- **Ajuste só para medir** (não está no código): todos os campos do item como `required` no JSON Schema enviado ao modelo e `num_predict: 512`. A coluna serve para dimensionar a #280, que corrige o provedor; não é a base.
- **Depois da #280** (no código desde 22/12/2026): o ajuste acima, mais `"null"` escrito como texto contado como vazio e meio e pessoa aceitos só quando a frase cita um apelido deles (`schema.validate` recebe a frase). Essa conferência levou a pessoa de 44% para 97% e o acerto exato de 13% para 57%. Valor e parcelas ficaram 1 rascunho abaixo do ajustado (c11 e c22: o modelo copia "15 de sorvete" inteiro em `amount_text`; c29: parcelas na frase falada com valor por extenso). Medido sem outra carga na máquina (load ≈ 2).
- **Depois da #287**: quando o `date_text` do modelo não lê, a data sai da frase ("10" com "dia 10" na frase vira dia 10; frase sem data fica hoje; frase com uma data e um item só usa essa data). Do `amount_text` vale o primeiro número ("15 de sorvete" vira 15), e valor que a frase não diz é recusado. O exemplo "15 de pão" saiu do prompt, porque o modelo passou a copiá-lo como valor numa frase sem valor (c20). Sobram 3 casos: c11 (meio "dinheiro" não veio), c12 (parcelas e o segundo valor) e c30 (o nome citado para um gasto foi posto também no outro).
- **Depois da #100 e da #298**: o campo `category` novo no schema fez o modelo deixar `installments` vazio e pôr `"10x"` em `date_text` (parcelas foram a 88%, exato a 80%). A #298 recupera no código: `date_text` com "Nx" vira as parcelas do item e, com um item só, vale o único "Nx" da frase. Ficou em exato 86,7% [73,3%, 96,7%], valor 100%, meio 97,1%, data 100%, parcelas 94,1%, pessoa 94,1%, falha 0, p95 4,7 s; McNemar contra o `rules`, 1 contra 8 (p = 0,04). As parcelas que sobram são casos de propósito sem palpite: c12 (dois gastos e um "3x" só) e c29 ("tres vezes", extenso, #51).
- McNemar no acerto exato: `rules` × `ollama`, só `rules` acerta 19 e só `ollama` 1 (p < 0,0001); `rules` × `ollama` ajustado, 17 contra 2 (p = 0,0007). Hoje o parser de regras acerta mais casos inteiros que o modelo local; o ajustado só ganha em 2 (c16, pessoa citada; c20, sem valor). `rules` × `ollama` depois da #280: 9 contra 7 (p = 0,80), empate; depois da #287, 1 contra 9 (p = 0,02): o modelo local passa a acertar mais casos inteiros que as regras; o modelo ganha em dois gastos (c13, c14), pessoa citada (c15, c16, c17), sem valor (c20) e valor por extenso (c28).
- Tempo medido numa máquina de 16 núcleos com outra carga rodando (load ≈ 12): serve para comparar as colunas, não como número de produção.

#### `rules` com valor por extenso (22/12/2026, #51)

O parser de regras passou a ler valor e parcelas por extenso, e c28 e c29 passaram a esperar `amount_cents` 12000 (antes `null`). As colunas do `ollama` acima são das datas delas, com o gabarito antigo nesses dois casos, e não foram medidas de novo; a coluna `rules` acima e os McNemar também.

| | `rules` |
|---|---|
| Acerto exato | 70,0% (21/30) [53,3%, 86,7%] |
| Valor, meio, data, parcelas | 70,6% (24/34) [51,4%, 90,3%] |
| Pessoa | 61,8% (21/34) [43,6%, 81,2%] |
| Falha | 20,0% (6/30) |

#### `rules` com vários gastos na frase (22/12/2026, #190)

O parser passou a separar gastos ligados por "e" ou vírgula, então c12, c13 e c14 saem certos. A base nova é a nota mínima da CI. Os McNemar acima não foram recalculados.

| | `rules` |
|---|---|
| Acerto exato | 80,0% (24/30) [66,7%, 93,3%] |
| Valor, meio, data, parcelas | 88,2% (30/34) [73,5%, 100%] |
| Pessoa | 79,4% (27/34) [62,9%, 93,8%] |
| Falha | 10,0% (3/30) |

#### `rules` com cada gasto no seu meio (23/12/2026, #418)

O parser passou a separar dois gastos quando cada um diz o seu meio e o seu valor, e c30 deixou de falhar (falta só a pessoa). A base nova é a nota mínima da CI.

| | `rules` |
|---|---|
| Acerto exato | 80,0% (24/30) [66,7%, 93,3%] |
| Valor, meio, data, parcelas | 94,1% (32/34) [85,3%, 100%] |
| Pessoa | 82,4% (28/34) [68,8%, 93,9%] |
| Falha | 6,7% (2/30) |

#### Catálogo dos erros

`rules` (6 casos, depois da #418):
- **Sem valor** (c20, c21): não entende. Valor por extenso (c28, c29) as regras já leem (#51).
- **Pessoa** (c15, c16, c17, c30): as regras nunca leem a pessoa; os outros campos saem certos.

`ollama`:
- **Tempo esgotado** (12 casos, 40%): sem limite de tokens, o modelo entra em repetição dentro de um campo de texto (`"person": "Fulana, Beltrano, null, null, null, ..."`) até os 60 s do cliente; a cascata trata como `ProviderUnavailable` e passa adiante. Com `num_predict`, zero.
- **Campo omitido** (meio 15%, descrição 0%): o schema não marca nenhum campo como obrigatório e, com a gramática do Ollama, o modelo pequeno pula `description` e `method`. Com `required`, o meio vai a 97%.
- **Pessoa inventada** (só no ajustado, 19 rascunhos): obrigado a preencher `person`, o modelo põe um nome da lista quando a frase não cita ninguém (13 vezes `fulana`, 6 `beltrano`). O código aceita, porque o id existe. Nem o prompt nem tirar `person` do `required` resolveram (medido: continuou em 41%); a #280 resolve no código, recusando nome que a frase não cita. Sobra 1 rascunho (c30, dois gastos: o nome citado para um foi posto também no outro).
- **Data ilegível** (19 rascunhos no ajustado): `date_text` vem preenchido com algo que `parse_date_pt` não lê; a data fica vazia e o campo é marcado para conferir (o destaque é a #39). Depois da #280 continua o erro mais comum (12 rascunhos), agora sem o `"null"` em texto: `"10"` para "dia 10" e um número tirado do valor. Em c12 ("... e 15 de pão no débito") o modelo usou o "15" do valor como data e os dois rascunhos foram para 15/12.
- **Um gasto virando dois** (c22, sem ajuste): a frase tem um gasto só e voltaram dois rascunhos.

### Invariantes do cálculo

| Invariante | Teste hoje | Falta |
|---|---|---|
| Soma das parcelas = total | `test_split_installments_always_sums_to_total` e, com Hypothesis, `test_billing_properties.py` (`split_installments` e `installment_schedule`, competências consecutivas; #275) | nada |
| Divisão entre pessoas não perde nem cria centavo | `test_split_by_shares_always_sums_to_amount` e, com Hypothesis, `split_by_shares` e `person_totals` (#275) | cada pessoa fica a **até** 1 centavo da parte exata, não a menos de 1: a sobra vai em ordem alfabética, não por maior resto (19 centavos com pesos 1, 6, 3, 9, 9, 10 dão 4 a quem tem parte exata 3). Trocar por maior resto é decisão à parte |
| Cada mês de fechamento tem uma competência só | `test_consecutive_invoices_never_repeat_the_competence` | nada |
| Fatura guarda as próprias datas (004) | `test_existing_invoice_keeps_stored_dates` (compra nova reaproveita a fatura gravada); ainda não há rota para mudar o dia do cartão | teste quando a rota existir |
| Fatura fechada nunca muda de total | **nenhum, e o código não garante**: `PATCH` e `DELETE` de compra e compra nova com data antiga mexem em fatura já fechada | decidir a regra e testar (#278) |

Pontuação de mutação (`mutmut` 3.10, só os testes do próprio módulo, sem banco):
- `billing.py`: 166 de 190 mortos (87,4%). Dos 24 que sobreviveram, 23 só trocam o texto do `ValueError` (os testes usam `pytest.raises` sem `match`; a mensagem chega ao 422 da API). O único de lógica: `Card` aceita `closing_day=True` se o `or` da checagem de `bool` virar `and` (nenhum teste passava `bool`; morto pela #275). Sem as mensagens, 166/167.
- `money.py`: 52 de 60 (86,7%). 7 sobreviventes são texto de mensagem; 1 é equivalente (`frac.ljust(2, "0") or "0"`: o `or` nunca é usado).

### Critério externo e roteiro dos dados reais

Tudo abaixo fica em `evals/real/` (fora do git, decisão 005) e só roda na máquina do dono. O relatório mostra taxas e ids, nunca conteúdo.

**O que juntar:**
- **Frases faladas:** 100 ou mais, ditas no dia a dia, cada uma com o áudio (`evals/real/audio/<id>.webm`, do jeito que o app grava), a transcrição feita à mão, palavra por palavra (`reference_text`), e o rascunho esperado no formato de `evals/README.md`. Uma linha por caso em `evals/real/frases.jsonl`, com o campo novo `audio` (caminho relativo) e `reference_text`.
- **Faturas reais:** 3 meses seguidos por cartão de crédito, em `evals/real/faturas/<cartão>-<AAAA-MM>.json`: `closing_date`, `due_date`, `total_cents` impresso, e as linhas (`date`, `description`, `amount_cents`, `installment` "n/N" quando houver). O PDF ou CSV original fica ao lado, também fora do git.
- **Edições na conferência:** quando o app gravar o rascunho proposto ao lado do salvo, exportar por mês só os campos que mudaram (`campo`, `provedor`, `mudou: sim/não`), sem frase nem valor.

**Total igual ao da fatura do banco, centavo a centavo.** Para cada fatura real: lançar no Nico (banco local descartável) as compras do período, rodar o cálculo e comparar `sum(installment.amount_cents)` da fatura calculada com o `total_cents` impresso. Passa só com diferença zero. Se não bater, o relatório diz em qual regra está a diferença: compra no dia do fechamento caiu na fatura errada, centavo da parcela na parcela errada (as duas suposições da 008, issue #47), compra faltando (casar linha a linha é a #49) ou encargo que o Nico não modela (IOF, anuidade, juros), listado à parte. O script é a #279.

**Gabarito de outra pessoa.** Uma segunda pessoa rotula as mesmas frases sem ver o gabarito do dono. Mede-se a concordância por campo: κ de Cohen para meio, pessoa e parcelas (categorias); acerto exato para valor e data. Onde κ < 0,8, o caso é discutido e o gabarito corrigido antes de medir a IA. A concordância entre as duas pessoas é o teto do que se pode exigir da IA.

## Consequência

- A CI falha se o `rules` piorar em qualquer campo (#277: `--min-exact` e `--min-field` no passo do backend).
- Trocar modelo, prompt ou ordem da cascata pede rodar o eval nos dois provedores e anotar o McNemar no PR.
- A 008 só vira regra confirmada quando o teste da fatura real passar em 3 meses de cada cartão.
- Dados reais nunca entram no repositório; o que entra são só as taxas.
