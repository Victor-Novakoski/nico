# Web (PWA)

React + Vite + TypeScript, Tailwind v4 e componentes shadcn (`src/components/ui/`). Toda chamada à API passa por `src/api.ts`; `src/App.tsx` faz a navegação por estado, sem roteador.

## Comandos

Node 22, a partir da raiz:

```
npm --prefix web ci
npm --prefix web run dev      # proxy de /api para localhost:8000 (suba o backend antes)
npm --prefix web run lint && npm --prefix web run format:check
npm --prefix web test && npm --prefix web run build
```

## Regras

- Dinheiro é centavo inteiro: mostre com `formatCents` (`lib/money.ts`) e leia o que a pessoa digitou com `parseAmountCents` (`components/DraftCard.tsx`).
- Chamada nova entra em `api.ts`, com `apiFetch`: ele manda o cookie, trata o 401 e só mostra mensagem do servidor em português.
- O token de convite chega no `#convite=`, sai do endereço na hora e fica só em memória.
- Cor e fonte só pelas variáveis do tema (`index.css`), nunca hex solto na tela. O visual está em `docs/DESIGN.md`.
- Tema novo mexe em três lugares: variáveis em `index.css` (os mesmos nomes do Noturno, em `#rrggbb`), a lista de `theme.ts` e a lista de cores do script do `index.html` (roda antes do React, para não piscar). `barColor` é o `--bg` do tema.
- `themes.test.ts` só lê `index.css` nesse formato; exige contraste de 4,5:1, cores de campo e de entrada diferentes e a quantidade de temas (hoje 6). `theme.test.ts` confere o script do `index.html`.
- Fonte de tema fica em `fonts/theme-<id>.css`, carregada por `loadFont`. O prefixo `theme-` a tira do precache e a põe no cache em tempo de uso (`vite.config.ts`).
- Todo tema é tratado como escuro, menos o `papel`: tema claro novo entra no `@custom-variant dark` do `index.css`.
- Entrada nova pelo cartão da frase ou por "Lançar na mão" passa por `lib/useIncomeSaver.ts`, que valida e mantém os ids entre tentativas.
- Teto de parcelas: `lib/limits.ts` é cópia de `backend/src/nico/limits.py`; mudou num, mude no outro.

## Armadilhas conhecidas

- O teclado do Android manda "12.50" com ponto. `parseAmountCents` trata ponto com 1 ou 2 dígitos no fim como decimal e, fora disso, como milhar; não troque por um `replace` de pontos.
- "Hoje" é a data do aparelho (`getFullYear`/`getMonth`/`getDate`); `toISOString()` devolve UTC e à noite já é o dia seguinte no Brasil.
- Teste que depende da data usa `vi.useFakeTimers({ toFake: ["Date"] })`, para não travar os outros temporizadores.
- Proxy de `/api`: o `vite dev` aponta fixo para a porta 8000; só o `vite preview` (usado no E2E) lê `E2E_API_PORT`. Os dois proxies ficam em `vite.config.ts`, e o app sempre usa caminho relativo.
- PWA: o service worker (`autoUpdate`) só existe no build, não no `npm run dev`. Ele não guarda resposta da API (só o app e, no primeiro uso, as fontes de tema).
- `queue.ts` (fila offline em IndexedDB): só compras, uma fila por `person_id` (`queueFor`). Gasto novo, de qualquer tela, sai por `lib/savePurchase.ts`, que usa `submit`: guarda antes de enviar e devolve a compra gravada ou `"stored"`; o reenvio confere `me()` antes de cada item, e id repetido responde 200. Entradas de dinheiro não são guardadas, e o app ainda não abre sem rede.
- Acesso pelo celular por IP em HTTP não serve para testar login nem microfone: o cookie é `Secure` e o navegador só grava em página segura.

## Ver também

- `docs/DESIGN.md`
- `docs/decisoes/001-pwa-e-um-backend-python.md`
- `docs/decisoes/009-meio-principal-e-de-quem-e.md`
