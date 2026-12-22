# 015. Login por e-mail

- **Data:** 2026-12-22
- **Status:** ativa (muda o login da 013 e resolve o achado #249 da revisão de segurança)

## Contexto

O login usa um `username` escolhido no cadastro, único no app inteiro (`app_user.username unique`), porque o login não sabe de qual casa a pessoa é. Na prática, cada um põe o próprio nome, e nomes repetem: o segundo "victor" a se cadastrar recebe "Este usuário já existe" e precisa inventar outro. Para um app de família, que pode ter várias casas, isso é estranho. A revisão de segurança (#249) também apontou que esse aviso revela quais nomes têm conta.

O app já separa as duas coisas: `person.name` é o nome que aparece nas telas e pode repetir à vontade; `app_user.username` é só a credencial.

## Decisão

O login passa a ser **e-mail + senha**. O e-mail substitui o `username` como credencial; o nome da pessoa continua livre e é o que aparece no app.

- **Banco:** `app_user.username` vira `app_user.email`, com índice único em `lower(email)`. Ainda não há usuários reais (o marco 4 não começou), então a migração só renomeia a coluna, sem converter dados.
- **Formato:** o código guarda o e-mail aparado e em minúsculas. A validação é simples, sem biblioteca: até 254 caracteres, sem espaço nem caractere de controle, um `@` só, com algo antes e um domínio com ponto depois. Não tenta adivinhar se o e-mail existe.
- **Sem e-mail enviado:** o app não manda e-mail (nada pago, decisão de custo da raiz), então não há confirmação de e-mail. O e-mail é só o identificador do login. "Esqueci a senha" pede um provedor de e-mail grátis e fica para uma decisão futura.
- **Login:** erro genérico ("E-mail ou senha incorretos"), hash de fachada e limite de tentativas como hoje, agora contados pelo e-mail normalizado.
- **Cadastro por convite:** pede e-mail, nome e senha. E-mail que já tem conta recebe 409 "Este e-mail já tem conta. Entre com ele e abra o convite de novo"; o fluxo de quem já está logado aceitar o convite já existe. Isso revela que um e-mail tem conta, como na maioria dos apps; continua exigindo convite válido e gastando o limite de erros por IP. O #249 fecha por esta decisão.
- **Criação à mão:** `python -m nico.create_user <email> <nome da pessoa>`.
- **Dado pessoal:** e-mail nunca vai para log, mensagem de erro da API, issue, commit ou doc. Testes e exemplos usam domínios reservados (`@example.com`).

## Alternativas descartadas

- **Usuário gerado pelo app** (`victor-4821`): acaba com o "já existe", mas ninguém lembra.
- **Usuário único só dentro da casa** (casa + usuário + senha no login): resolve os nomes repetidos, mas põe um passo a mais em todo login.
- **Esconder o "já existe" e manter o `username`:** não resolve os nomes repetidos.

## Consequência

- API: `POST /api/login` recebe `{email, password}`; `GET /api/me` devolve `email`; o aceite do convite recebe `email`. As telas de login e de convite pedem "E-mail".
- O e2e usa `E2E_EMAIL` no lugar de `E2E_USERNAME`.
- Quando houver envio de e-mail, a confirmação e o "esqueci a senha" entram numa decisão nova.
