# Financeiro

App pessoal para organizar as finanças. Ele roda direto no navegador, sem instalar nada e sem servidor.

## Como abrir

**Online:** https://danilohugo.github.io/financeiro/

**No iPhone, como app:** abra o link no **Safari**, toque em Compartilhar e depois em **Adicionar à Tela de Início**. O app abre em tela cheia e funciona sem internet.
No Android, abra no Chrome e toque em ⋮ e depois em **Instalar app**.

**Sem internet, no computador:** dê dois cliques em `index.html`.

> Cada aparelho guarda os próprios dados. Quem abre o link vê o app vazio: os seus números nunca saem do seu aparelho.
> Para levar os dados de um aparelho para outro, use **Saldo e renda → Salvar backup** em um e **Restaurar backup** no outro.

## O que ele faz

- **Painel:** saldo de hoje, o que ainda vai entrar e sair no mês, a sobra prevista, o total que você deve, alertas e qual cartão usar hoje.
- **Contas do mês:** tudo do mês em ordem de data, com o saldo previsto depois de cada pagamento. Mostra também a **ordem sugerida de pagamento** para quando o dinheiro não dá para tudo: primeiro o essencial, depois o cartão, depois as dívidas de juros mais altos. Aqui você cadastra contas como luz, água e aluguel.
- **Cartões:** limite comprometido (faturas e parcelas futuras), próximas faturas, compras parceladas, dia de fechamento e **melhor dia para comprar**.
- **Dívidas:** lista ordenada pelos juros (método avalanche) e dicas para quitar.
- **Planejar e guardar:** raio-x da renda, regra 50/30/20, sugestão de reserva de emergência e metas com o valor que precisa guardar por mês.
- **Saldo e renda:** contas e carteiras, salário e backup.

Ao marcar uma conta como **paga** ou o salário como **recebido**, o saldo da conta escolhida é atualizado sozinho.

## Onde ficam os dados

No `localStorage` do navegador, **só nesta máquina**. Nada é enviado para a internet e nada vai para o GitHub.
Use **Saldo e renda → Salvar backup** de vez em quando. Os arquivos `financeiro-backup-*.json` ficam fora do git (ver `.gitignore`).

> Os dados ficam presos ao navegador e ao caminho do arquivo. Se você mover a pasta ou trocar de navegador, restaure o backup.
