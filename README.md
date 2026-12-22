# Nico

Fale os gastos do jeito que vierem. O Nico monta os lançamentos, você confere, e ele mostra a fatura de cada cartão e quanto cada pessoa da casa deve.

> Em construção, ainda não está no ar. Projeto pessoal e de estudo de IA aplicada (saída estruturada e evals).

## O problema

Apps de finanças são ótimos para quem tem paciência de lançar cada gasto à mão: valor, descrição, cartão, parcelas. Quem não tem tempo deixa para depois e, quando o cartão vence, passa uma hora juntando tudo, separando o que é seu nos cartões dos outros e tentando lembrar o que era aquela compra com nome de maquininha.

## Como funciona

```mermaid
flowchart LR
    A["Você fala ou escreve<br/>“120 mercado roxinho 3x”"] --> B{"As regras<br/>entenderam?"}
    B -- sim --> D["Conferência"]
    B -- "não, e a IA está ligada" --> C["IA propõe a lista"]
    B -- "não, e a IA está desligada" --> F["Formulário"]
    C --> D
    C -- "todos falharam" --> F
    F --> D
    D --> E["Fatura por cartão<br/>e divisão por pessoa"]
```

- **Lançar em segundos:** por texto ou voz, vários gastos de uma vez. Sem IA, frases curtas (um gasto por linha ou separados por ";"), o ditado do teclado e um formulário rápido. Com IA, a frase do jeito que vier.
- **A IA só propõe.** Valores, datas, parcelas e totais são sempre calculados por código, e nada é salvo sem passar por você: o lançamento entra como pendente ou conferido.
- **Fatura de verdade:** cada cartão com dia de fechamento e vencimento, parcelas nos meses certos e o total de cada pessoa, para comparar com o app do banco. Débito, Pix e dinheiro entram no total do mês.
- **Quem comprou fica com a compra,** mesmo no cartão de outra pessoa. Se a frase não diz o meio de pagamento, entra o principal de quem lançou, sempre avisado.

## O que já tem

- Cartões, faturas e parcelas; lançamentos pendentes e conferidos.
- Grupos, com convite, divisão, saldo e acerto. Cada pessoa escolhe o que o grupo vê.
- Contas fixas, entradas e a sobra do mês.
- Resumo do mês por categoria.
- Login por e-mail, PWA com 6 temas (5 escuros e 1 claro) e evals com frases inventadas rodando na CI.

## O que vem

- Pôr no ar em planos grátis (a configuração da Vercel já está pronta, falta o primeiro deploy).
- Mais frases entendidas sem IA.
- Importar a fatura do banco e casar com o que foi lançado.

O andamento está nas [issues](https://github.com/Victor-Novakoski/nico/issues).

## Stack

PWA em React + Vite + TypeScript · FastAPI e Pydantic (Python) · IA em cascata de provedores grátis (Groq, Cloudflare Workers AI, OpenRouter), com Ollama local para desenvolver · PostgreSQL (Neon no ar) · hospedagem na Vercel · tudo em planos grátis.

## Rodar e testar

Comandos em [`backend/CLAUDE.md`](backend/CLAUDE.md), [`web/CLAUDE.md`](web/CLAUDE.md) e [`e2e/CLAUDE.md`](e2e/CLAUDE.md).

## Docs

- O visual: [`docs/DESIGN.md`](docs/DESIGN.md).
- Como publicar: [`docs/DEPLOY.md`](docs/DEPLOY.md).
- Como projetos parecidos fizeram e onde erraram: [`docs/PESQUISA.md`](docs/PESQUISA.md).
- Por que cada escolha: [`docs/decisoes/`](docs/decisoes/).
