# Revisão de segurança antes de pôr no ar (16/12/2026)

Issue #161. Equipe de segurança em modo completo: especialista (OWASP), atacante e QA leram o código em paralelo, sem ver o parecer um do outro; a sessão principal conferiu na fonte cada achado médio ou alto antes de aceitar. Só leitura de código e testes locais com dados inventados; nada foi testado contra sistema real.

**Resumo:** não há vazamento entre pessoas ou grupos; o único achado alto (login sem limite de tamanho e com contador de erros sem teto) foi corrigido no #251. O resto é médio ou baixo e virou issue.

**Situação em 22/12/2026:** dos achados com issue própria, só a #243 segue sem solução. O login passou a ser por e-mail (decisão 015).

## O que se sustenta
- **Isolamento:** toda rota de dados exige login (`app.py`, `PROTECTED`, com teste). Grupo responde 404 a quem não é membro; compras usam o escopo de `scope.py`; meios, faturas e renda filtram pelo dono; IDs de outro grupo em `payment_method_id`, `group_id`, `shares` e acerto são recusados.
- **SQL:** sem montagem com texto da pessoa; os poucos f-strings usam só nomes fixos de coluna.
- **Senha e sessão:** scrypt com sal, comparação em tempo constante, login com hash de fachada (não revela usuário pelo tempo), cookie `HttpOnly`, `Secure`, `SameSite=Lax`.
- **Convite:** token de 256 bits, só o hash no banco, uso único com trava de linha, validade de 7 dias, token só no corpo (nunca no endereço nem em log), limite por IP.
- **Renda:** o total de outra pessoa só aparece se ela compartilha; o total do grupo só se todos com login compartilham; a lista de entradas nunca sai. O resumo do mês usa a mesma função.
- **IA:** recebe nomes dos membros (só se a pessoa ligou a IA); o ID devolvido passa por lista fechada.

## Achados e decisão

| Achado | Severidade | Decisão |
|---|---|---|
| Login aceita campos de qualquer tamanho e guarda todo usuário errado em memória, sem teto | alta | corrigido no #251 (#239) |
| Limite do login só por usuário: um terceiro bloqueia a dona da conta; sem limite por IP | média | corrigido no #240: bloqueio por IP e por e-mail+IP; sob ataque de muitos IPs, uma tentativa por IP (riscos que sobram abaixo) |
| Sessão sem revogação (logout só apaga o cookie; vale 30 dias) | média | #241 |
| Parcelas, pesos e valores sem teto (trabalho sem limite ou erro 500) | média | #242 |
| Compra de grupo entra no saldo sem quem deve concordar; devedor registra acerto sem o recebedor confirmar | média | #243, decisão de produto do victor |
| NUL ou surrogate em texto dá 500 fora do convite | baixa | #244 |
| Documentação da API aberta e chave de sessão sem tamanho mínimo | baixa | #245 |
| Corrida entre gravar compra de grupo e sair do grupo | baixa | #246 |
| Dono aceita o próprio convite ligado a membro sem login | baixa | #247 |
| Conta fixa de grupo fica sem quem a encerre quando o criador sai | baixa | #248 |
| Cadastro por convite revela que um usuário existe (exige token válido) | baixa | #249, resolvido pela decisão 015 (aceito para e-mail) |
| Casos de teste que faltam (isolamento de renda e contas, privacidade em dois grupos, convite vencido logado) | — | #250 |
| Limite do convite por IP vira global atrás de proxy | média | corrigido no #42 (`nico.client_ip`); conferir no primeiro deploy |

**Riscos que sobram no login (#240):** os contadores são por instância e zeram quando ela reinicia; muitos pedidos ao mesmo tempo passam alguns além do limite; quem tem 6 IPs ou mais consegue pôr um e-mail no modo de uma tentativa por IP, e aí a dona que errar a senha uma vez espera 15 minutos naquele IP; quem tem muitos IPs ainda ganha um chute por IP a cada 15 minutos; quem divide o IP com o atacante (mesma rede ou CGNAT) é bloqueado junto.

**Contra a maioria:** os três pareceres deram média ao login; a líder subiu para alta porque, sem login nenhum, um usuário de 1 MB por requisição enche a memória da instância em poucas centenas de chamadas, e a correção é pequena. Já "dívida sem consentimento" ficou média e não alta: o grupo é uma casa que se convida, e a regra é de produto (decisão 013), não falha de código.

## Plano
1. #239 (feito). 2. #242 e #244, que evitam 500 e trabalho sem limite. 3. #240 junto com a configuração do proxy na hospedagem. 4. #241, #243 e o resto.

## O que ficou sem verificar
- Comportamento atrás do proxy da hospedagem (IP real, flags do cookie em produção, logs do servidor).
- O front (só o backend foi lido).
- Concorrência só por leitura; nenhum teste com duas conexões.

## Perguntas ao victor
- Saldo e acerto precisam de consentimento (#243)?
