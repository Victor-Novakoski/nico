# Visual do Nico

O tema padrão é o **Noturno**, um caderno de contas à noite: fundo escuro e quente, texto cor de creme, títulos e valores em Fraunces e o resto em Inter. As fontes saem do próprio app, sem serviço de fora. As cores exatas estão em [`web/src/index.css`](../web/src/index.css).

## Princípios

- **A frase mostra onde cada palavra foi parar.** Enquanto a pessoa escreve (só com as regras, sem IA) e depois de montar, a própria frase aparece com cada trecho sublinhado na cor do campo, com uma legenda curta. Ela confere num olhar o que virou valor, o quê, meio e parcelas.
- **Cada campo tem a sua cor.** Valor, o quê, meio, parcelas e entrada de dinheiro têm cores diferentes entre si, e dentro de um tema cada campo usa sempre a mesma (no Noturno: laranja, verde, lilás, azul e um verde-água). O que pede atenção usa a cor de aviso.
- **Um número grande por tela.** Cada tela de resumo tem um valor principal (a sua parte no mês, o total da fatura, o total à vista); o resto é apoio.
- **A bolinha marca.** Conta paga e entrada recebida são marcadas num círculo grande, fácil de tocar. A mesma bolinha, pequena, mostra a aba em que você está.
- **Sem gradiente, sem brilho, sem textura.** A personalidade vem da cor e da letra.
- **Dá para ler.** Texto e cores de campo têm contraste de pelo menos 4,5:1 sobre o fundo, conferido por teste.
- **Feito para o celular.** Uma coluna estreita, navegação embaixo, botões grandes.

## Estrutura das telas

Seguir a prancheta é seguir a estrutura, não só cor e fonte: compare a imagem da tela com o desenho antes de entregar.

- **Lançar:** a frase é a tela. Campo grande sem rótulo à vista, cartões curtos para o que foi entendido e um botão só para salvar; o formulário abre em "Ajustar" ou "Lançar na mão", sempre com jeito de fechar.
- **Mês:** mês grande com o ano ao lado, abas em texto que rolam de lado, um número grande com os centavos menores e listas sem caixa, separadas por um traço. As peças comuns estão em [`MonthParts.tsx`](../web/src/components/MonthParts.tsx).
- **Conferir:** um cartão por gasto, com "Ajustar" e "Está certo".
- **Menus de escolha:** o `select` nativo, vestido em `index.css` (`appearance: base-select`) com as cores do tema. Não use `appearance-none` nele: a lista volta a ser a do navegador. Sem suporte, a caixa fica no visual do app e a lista é a do aparelho.
- Cartão com fundo e borda só para o que pede ação ou atenção.

## Temas

São seis, escolhidos em **Mais › Aparência**. A estrutura das telas é a mesma em todos; só mudam cor e fonte.

| Tema | Ideia |
|---|---|
| Noturno (padrão) | caderno de contas à noite |
| Abissal | fundo do mar, bichos que brilham no escuro |
| Fliperama | fliperama dos anos 80, recibo de máquina |
| Floresta | mata fechada depois da chuva |
| Risografia | impressão de gibi: tinta rosa e amarela no papel escuro |
| Papel | o Noturno de dia, papel de caderno (o único claro, para usar no sol) |

A fonte de cada tema só baixa quando ele é escolhido e fica guardada para uso sem rede.

## Pranchetas

O desenho saiu das pranchetas "Noturno" e "Noturno · versão autoral", que ficam num canvas de design fora do repositório.
