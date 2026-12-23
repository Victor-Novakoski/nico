# Backend (Python)

Núcleo de cálculo do Nico. `src/nico/billing.py` é lógica pura (só stdlib); `app.py` é o app FastAPI; `db.py` tem o pool (criado no `lifespan` se `DATABASE_URL` existir; sem ela o app sobe e `get_conn` responde 503) e a dependência `get_conn` e `config.py` lê variáveis de ambiente.

## Comandos

```
cd backend
python3 -m venv .venv && .venv/bin/pip install -e ".[dev]"
.venv/bin/pytest -q
.venv/bin/ruff check . && .venv/bin/ruff format --check .
.venv/bin/uvicorn nico.app:app --reload   # roda local; teste: curl localhost:8000/api/health
```

## Evals e conferência de fatura

- Evals (formato, como rodar, notas mínimas): `evals/README.md`.
- Conferir o cálculo contra faturas do banco (decisão 014): `backend/.venv/bin/python -m nico.invoice_check <pasta>`, com um `<cartão>-AAAA-MM.json` por fatura (formato no topo de `src/nico/invoice_check.py`). São dados reais: a pasta fica fora do repositório ou em `evals/real/`, e a saída nunca mostra descrição nem valor de linha.

## Banco de teste

Os testes de banco usam um Postgres descartável, lido de `NICO_TEST_DATABASE_URL`. Sem a variável, esses testes são pulados (o resto roda normal).

```
docker compose up -d          # na raiz; Postgres 17 na porta 5433, volume nico_pgdata
export NICO_TEST_DATABASE_URL=postgresql://nico@localhost:5433/nico   # só de teste local
backend/.venv/bin/pytest backend -q
docker compose down           # sem -v, para manter o volume
```

Na CI, o job do backend sobe o mesmo Postgres como `services` e define a variável.

## Migrações

SQL puro em `backend/migrations/NNN_nome.sql`, aplicado em ordem por `python -m nico.migrate` (lê `DATABASE_URL`; cada arquivo numa transação, registrado em `schema_migrations`; rodar de novo não faz nada). Sem ORM.

```
cd backend && DATABASE_URL=postgresql://nico@localhost:5433/nico .venv/bin/python -m nico.migrate
```

## Usuários

Cadastro pelo app é só por convite (decisão 013, `routes/invites.py`): o dono cria o convite (`POST /api/groups/{id}/invites`; devolve o token uma vez, no banco fica o hash SHA-256, validade 7 dias) e quem recebe usa `POST /api/invites/lookup` e `/accept` (abertas; token no corpo, nunca no endereço; sem login cria usuário e pessoa novos e já grava o cookie). A validação é feita dentro da rota para o 422 não devolver senha nem token. Convite com `person_id` (corpo opcional na criação) liga o login a um membro sem login: aceitar cria só o `app_user` dessa pessoa (índice único `app_user_person_id_key`), trava a pessoa e confere de novo que não tem login e está só neste grupo, senão 410; logado recebe 409 sem gastar o convite. Limite por IP (10 falhas e 5 cadastros em 15 min, em memória) usa `nico.client_ip`: IP direto da conexão, ou o `X-Forwarded-For` só na Vercel (`VERCEL=1`). Qualquer limite novo por IP usa essa função.

Para criar o primeiro usuário à mão (pede a senha duas vezes, mínimo 8 caracteres; nunca por argumento). A pessoa é criada se ainda não existir. A senha é guardada com scrypt (`nico.auth`, parâmetros dentro do hash).

```
cd backend && DATABASE_URL=postgresql://nico@localhost:5433/nico .venv/bin/python -m nico.create_user <email> <nome da pessoa>
```

`NICO_SECRET_KEY` precisa de pelo menos 32 caracteres (erro claro se for menor). `/docs`, `/redoc` e `/openapi.json` só existem com `NICO_API_DOCS=1` (desenvolvimento); sem ela dão 404.

Login: `POST /api/login` grava o cookie `nico_session` (HttpOnly, Secure, SameSite=Lax, 30 dias), um token assinado com HMAC-SHA256 por `NICO_SECRET_KEY` (sem padrão; gere como no `.env.example`). O token leva `session_version` do usuário e `current_user` recusa (401) se não bate com a do banco; o logout incrementa a versão (sai de todos os aparelhos). `current_user` confere cookie e usuário no banco; rotas novas entram com `app.include_router(x.router, dependencies=PROTECTED)` (`app.py`) e um teste garante 401 sem cookie em toda rota `/api` fora `/api/health`, `/api/login`, `/api/invites/lookup` e `/api/invites/accept`. O `person_id` do usuário logado é o autor dos lançamentos, nunca o corpo da requisição. O login é e-mail + senha (decisão 015): toda entrada de e-mail passa por `normalize_email` (`nico/emails.py`), o banco guarda em minúsculas com índice único em `lower(email)`, e o e-mail nunca vai para log nem para mensagem de erro. Limites de senha errada em 15 minutos, em memória, por instância, contados pelo e-mail normalizado e sempre barrando por IP (`nico.client_ip`; terceiro não tranca a dona): 5 do IP no mesmo e-mail e 20 do IP somando e-mails; com 30 erros no e-mail vindos de vários IPs (cada IP conta no máximo 5), cada IP passa a ter uma tentativa nele. Acerto zera só o par e-mail e IP. Em teste de rota use `TestClient(app, base_url="https://testserver")` (cookie Secure) e o fixture `logged_client`.

## IA (decisão 006)

`ai/schema.py` (o que a IA devolve e a conferência), `ai/cascade.py` (ordem e quando passar adiante), `ai/prompt.py` (contexto, prompt e schema iguais para todo provedor), `ai/http.py` (`call` traduz 429/5xx/tempo esgotado em `ProviderUnavailable` e 401/403/4xx em `ProviderConfigError`), `ai/registry.py` (nome em `AI_PROVIDERS` → `from_env()` do módulo, import tardio). Provedor novo: módulo `ai/<nome>.py` com uma classe e `from_env()`; testes com `httpx.MockTransport`, sem rede.

## Regras

- Dinheiro sempre em centavos `int`, nunca `float`. Data e parcela são calculadas aqui, nunca pelo modelo de IA (decisão 002).
- A competência da fatura é o mês do vencimento. A fatura guarda as próprias datas de fechamento e vencimento (decisão 004).
- Dia maior que o mês vira o último dia do mês. O mês do vencimento sai dos dias configurados (`due_day > closing_day` → mesmo mês; senão, mês seguinte), nunca das datas ajustadas: cada mês de fechamento tem uma competência só (decisão 008).
- Testes sem rede; nomes de pessoas e valores inventados.

## Armadilhas conhecidas

- Rota nova recebe a conexão como `conn: Conn` (de `nico.db`), nunca `Depends(get_conn)` solto: o `Conn` faz o commit antes de a resposta sair (um teste confere todas as rotas).
- Suposições a confirmar com faturas reais (decisão 004): compra no dia do fechamento entra na fatura seguinte; o centavo que sobra vai para a primeira parcela. Ao confirmar, ajuste o código, os testes e a decisão.
- Sobras da divisão por pessoa vão na ordem alfabética das chaves, não na de inserção.
- Comparar as datas já ajustadas para decidir o mês do vencimento repete competência (fecha 28 e vence 31: fevereiro e março viravam março). O teste `test_consecutive_invoices_never_repeat_the_competence` pega isso; não o afrouxe.
- Com `due_day > closing_day`, num mês curto fechamento e vencimento podem cair no mesmo dia (fecha 30 e vence 31 em fevereiro: os dois em 28/02).

- Frase de dinheiro que entrou: `income_words.income_kind` decide se é entrada, dúvida ou gasto, antes de tudo. Ela nunca vai para a IA, que só conhece gasto; sem leitura certa, abre o formulário de entrada (`fallback_kind`).
- Entrada e gasto na mesma frase (`rules.parse_mixed`): só quando `parse_income` da frase inteira falha. Valor sem verbo depois de uma entrada é dúvida (`None`), e a data só passa de um tipo para o outro se foi dita no começo da frase.
- A transcrição escreve "todo dia 10" como "todo dia, R$ 10": em `recurring.py`, o número logo depois de "dia" é o dia, não um valor.
- Migração já aplicada não se edita: crie a próxima, com o número seguinte. O arquivo é registrado pelo nome.
- Apelido de meio é único por dono (migração 004), não no banco todo: o insert em `payment_method_alias` precisa de `owner_person_id`, e a chave composta `(payment_method_id, owner_person_id)` garante que é o dono do meio.
- `invoice` só aceita meio de crédito por chave estrangeira composta `(payment_method_id, kind)`; `purchase`/`installment` não impõem isso no banco (quem grava parcelas só chama o cálculo para crédito).
- Fixture `db_url` (`tests/conftest.py`): recria o schema, migra e devolve a URL; use nos testes de banco. Pula sem a variável.
- O fixture de teste faz `drop schema public cascade`: use só o Postgres descartável, nunca um banco real.

## Ver também

- `docs/decisoes/002-ia-propoe-codigo-decide.md`
- `docs/decisoes/004-fatura-com-datas-gravadas.md`
- `docs/decisoes/007-modo-sem-ia-e-ordem-de-construcao.md`
- `docs/decisoes/008-regras-do-calculo-de-fatura.md`
- `docs/decisoes/013-pessoas-e-grupos.md`
- `docs/decisoes/015-login-por-email.md`
