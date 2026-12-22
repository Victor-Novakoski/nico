# Publicar na Vercel (plano Hobby)

Um projeto só, com dois serviços descritos no `vercel.json`: `web` (build do Vite, estático) e `api` (FastAPI, por `backend/index.py`). `/api/...` vai para a API com o caminho inteiro; o resto vai para o site. O app não tem rotas no navegador (o convite vai no `#`), então não precisa de regra para o `index.html`.

Conferido na documentação em 22/12/2026, **sem nenhum deploy de teste**: [Services](https://vercel.com/docs/services) (está em beta), [Python](https://vercel.com/docs/functions/runtimes/python), [cabeçalhos](https://vercel.com/docs/headers/request-headers), [regiões](https://vercel.com/docs/regions). A documentação não mostra um exemplo de site Vite como serviço: confira no primeiro deploy.

## 1. Banco no Neon

1. Criar o projeto no plano grátis, na região AWS São Paulo (`sa-east-1`), a mesma da função (`gru1` no `vercel.json`). Se usar outra região, troque o `regions`.
2. O Neon dá dois endereços: o **com pool** (host com `-pooler`) vai na Vercel; o **direto** é para migrar e criar usuário.

## 2. Migrações e primeiro usuário

Da sua máquina, na raiz do repositório. O endereço é digitado sem aparecer, para não ficar no histórico do terminal:

```bash
python3 -m venv backend/.venv && backend/.venv/bin/pip install -e backend
read -rsp "Endereço direto do Neon: " DATABASE_URL && export DATABASE_URL
backend/.venv/bin/python -m nico.migrate
backend/.venv/bin/python -m nico.create_user <usuario> "<Nome da pessoa>"
unset DATABASE_URL
```

Migração nova: rode `nico.migrate` de novo **antes** de o código que precisa dela ir ao ar.

## 3. Projeto na Vercel

1. Importar o repositório do GitHub no plano Hobby. **Root Directory:** a raiz (onde está o `vercel.json`). Não preencher comandos de build nem de instalação.
2. Em *Settings → Environment Variables*, deixar marcado **Enable access to System Environment Variables**. Sem isso não existe `VERCEL=1`, a API ignora o IP do cliente e todo mundo divide o mesmo limite de tentativas.
3. Cadastrar as variáveis abaixo só em *Production*. Preview com o banco de verdade deixaria código ainda não revisado mexer nos dados.
4. Versão do Node do projeto: 22.x, a mesma do desenvolvimento. O Python é o 3.12, padrão da plataforma.
5. A *Production Branch* é a `main`: o app só atualiza quando a `develop` for levada para a `main`.

### Variáveis de ambiente (só os nomes; o que cada uma é está no `.env.example`)

| Variável | Quando |
|---|---|
| `DATABASE_URL` | obrigatória (endereço com pool) |
| `NICO_SECRET_KEY` | obrigatória, 32 caracteres ou mais, marcada como *Sensitive* |
| `AI_PROVIDERS` | se for usar IA; no ar, sem `ollama` |
| `GROQ_API_KEY`, `GROQ_MODEL`, `GROQ_WHISPER_MODEL` | se `groq` estiver na lista |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_MODEL`, `CLOUDFLARE_WHISPER_MODEL` | se `cloudflare` estiver na lista |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | se `openrouter` estiver na lista |

Não definir no ar: `NICO_API_DOCS`, `NICO_TEST_DATABASE_URL`, nem `VERCEL` à mão.

Antes de ligar a IA, veja `docs/LIMITES.md` (no Groq, ligar *Zero Data Retention*).

## 4. Conferir depois do deploy

- `https://<endereço>/api/health` responde `{"ok":true}` e `/` abre o app.
- `/docs` e `/api/me` sem login não mostram nada (404 e 401).
- Login, um lançamento, sair.
- Limite do login por IP (só depois da #240): errar a senha até bloquear e, em outra rede (dados do celular), entrar normalmente. Repetir mandando um `X-Forwarded-For` inventado: o bloqueio tem que continuar.
- Primeiro acesso depois de um tempo parado: se der erro 500 uma vez, é conexão velha no pool (o Neon dorme); abrir uma issue.
