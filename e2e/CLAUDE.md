# Testes de ponta a ponta (Playwright)

Sobem a API e o app de verdade (build + `vite preview`) e usam o Chromium como um celular (Pixel 7).

## Como rodar

Preparar uma vez, a partir da raiz (o venv do backend está em `backend/CLAUDE.md`):

```
npm --prefix web ci
npm --prefix e2e ci
(cd e2e && npx playwright install chromium)
```

Rodar. A senha é qualquer uma, inventada na hora:

```
export DATABASE_URL=<Postgres local só de teste>
export E2E_PASSWORD="$(openssl rand -hex 16)"
export E2E_PYTHON=../backend/.venv/bin/python   # relativo à pasta e2e
npm --prefix e2e test
```

`NICO_SECRET_KEY` é opcional: sem ela, o config gera uma chave aleatória a cada execução (se definir, use 32 caracteres ou mais).

O usuário de teste é criado com `E2E_EMAIL` (padrão `e2e@example.com`; use sempre um domínio reservado). Portas: `E2E_API_PORT` (padrão 8000) e `E2E_WEB_PORT` (padrão 4173). A CI faz o mesmo no job `e2e` de `.github/workflows/ci.yml`.

## Regras

- **O banco é apagado a cada execução** (`prepare_db.py` faz `drop schema public cascade`). Use um banco criado só para isso.
- Os testes dividem o mesmo banco: cada um cria os próprios grupo e cartão, com nome só seu, e o arquivo roda em `mode: "serial"`.
- Nomes e valores inventados.

## Armadilhas conhecidas

- `npx --prefix e2e playwright test`, da raiz, não acha o `playwright.config.ts`: use `npm --prefix e2e test`.
- A trava do `prepare_db.py` só recusa host que não seja local; ela não distingue um banco local com dados de verdade.
- As portas precisam estar livres (`reuseExistingServer: false`): feche o `uvicorn` e o `vite preview` abertos.
- Numa worktree com o venv da pasta principal, o `nico` importado é o da pasta principal: defina `PYTHONPATH=<worktree>/backend/src`, ou o teste roda o app novo contra a API velha.
- `E2E_PYTHON` sem valor usa o `python` do sistema, que em geral não tem o pacote `nico`.

## Ver também

- `backend/CLAUDE.md` (banco, migrações, usuários)
- `web/CLAUDE.md` (proxy e PWA)
