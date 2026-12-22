# Visual do Nico: Noturno

A ideia é um caderno de contas à noite: fundo escuro e quente, texto cor de creme, títulos e valores em Fraunces e o resto em Inter. As fontes vão junto com o app, então funcionam sem internet. As cores exatas estão em [`web/src/index.css`](../web/src/index.css).

## Princípios

- **A frase mostra onde cada palavra foi parar.** Depois de ler o que a pessoa escreveu, o app devolve a própria frase com cada trecho sublinhado na cor do campo, com uma legenda curta. Ela confere num olhar o que virou valor, o quê, meio e parcelas.
- **Cada campo tem a sua cor, sempre a mesma.** Valor é laranja, o quê é verde, meio é lilás, parcelas é azul. Entrada de dinheiro tem um verde próprio, para não se confundir com gasto. O que pede atenção usa a cor de aviso.
- **Um número grande por tela.** Cada tela de resumo tem um valor principal (a sua parte no mês, o total da fatura, o total à vista); o resto é apoio.
- **A bolinha marca.** Conta paga e entrada recebida são marcadas num círculo grande, fácil de tocar. A mesma bolinha, pequena, mostra a aba em que você está.
- **Sem gradiente, sem brilho, sem textura.** A personalidade vem da cor e da letra.
- **Dá para ler.** Texto e cores de campo têm contraste de pelo menos 4,5:1 sobre o fundo, conferido por teste.
- **Feito para o celular.** Uma coluna estreita, navegação embaixo, botões grandes.

## Temas

Hoje existe um só, o **Noturno**. A escolha de tema e outros temas no mesmo espírito (inclusive um claro, para usar no sol) estão planejados nas issues [#143](https://github.com/Victor-Novakoski/nico/issues/143) e [#144](https://github.com/Victor-Novakoski/nico/issues/144). Em todos, a estrutura das telas é a mesma; só mudam cor e fonte.

## Pranchetas

O desenho saiu das pranchetas "Noturno" e "Noturno · versão autoral", que ficam num canvas de design fora do repositório.
