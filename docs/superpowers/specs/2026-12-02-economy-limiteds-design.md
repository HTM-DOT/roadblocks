# Design: Atualização de Economia — Moeda Única, Limited, Limited-U, Revenda e Trocas

**Data:** 2026-12-02  
**Status:** Aprovado (com contador de 24h para `Domino Crown` e `Valkyrie Helm` virarem Limited)  
**Escopo:** Projeto (catálogo, persistência, API de economia/mercado/trocas, UI de catálogo/trocas/perfil e testes)

---

## 1. Intenção e Porquê

Hoje a economia do Roadblocks tem dois problemas que tiram o senso de valor dos itens:
1. **Dupla precificação no mesmo item:** 7 itens aceitam `Tix` **ou** `R$` ao mesmo tempo, tornando as duas moedas redundantes (ainda mais com o câmbio unilateral `10 Tix -> 1 R$` já ativo).
2. **Ausência de escassez e mercado secundário:** todos os itens oficiais são infinitos, sem número de série, sem revenda e sem troca entre jogadores.

O objetivo desta atualização é **dar senso real de valor aos itens** separando o papel das duas moedas e introduzindo itens **Limited** e **Limited-U**, com **revenda taxada** e **trocas diretas entre jogadores**.

---

## 2. Objetivos, Não-Objetivos e Anti-Objetivos

### Objetivos
- **Moeda única por item:** todo item do catálogo (hat, face, t-shirt, bundle, community t-shirt) é **Grátis**, **somente Tix** ou **somente R$**. Nunca os dois.
- **Limited:** itens comuns promovidos a limitados (saem da loja oficial; cópias existentes tornam-se instâncias negociáveis, sem número de série).
- **Limited-U:** itens nascidos limitados com estoque fixo e número de série (`#1 / N`); ao esgotar o estoque, só podem ser obtidos via revenda ou troca.
- **Revenda (Resale) em R$:** donos de instâncias Limited/Limited-U podem anunciar cópias por um preço em `R$`; na venda, a plataforma retém **30% de taxa** (ralo de moeda) e repassa 70% ao vendedor.
- **RAP (Recent Average Price):** média móvel simples das últimas vendas de revenda de cada item Limited/Limited-U, exibida no catálogo e na página do item para ancorar valor.
- **Trocas (Trades) entre jogadores:** propostas de até **4 instâncias por lado + complemento em R$** (com taxa de 30% sobre o R$ transferido), com fluxo `pending -> accepted | declined | cancelled | expired` *(decisão de escopo v1: sem contra-proposta `countered`; basta recusar e enviar nova proposta)*.
- **Promoção em runtime (headless):** endpoint `POST /api/admin/catalog/promote` protegido por `ROADBLOCKS_ADMIN_KEY`, mão única (`normal -> limited`), desativado se a variável de ambiente não estiver definida. *(Limited-U nasce limitado no catálogo, conforme definição do produto, então promoção em runtime é apenas para `limited`.)*

### Não-Objetivos
- Sem painel/UI de administração ou sistema de cargos (`roles`).
- Sem revenda ou troca no **Offline Sandbox** (localStorage).
- Sem revenda/troca de itens comuns (não-Limited) ou de T-Shirts da comunidade.
- Sem criação de novas geometrias 3D de chapéus nesta atualização (foco na economia e nos itens existentes).
- Sem alteração na taxa do câmbio `Tix -> R$` (continua `10 Tix = 1 R$`, unilateral).

### Anti-Objetivos (o que seria falha mesmo funcionando tecnicamente)
- Permitir duplicação de instância ou saldo negativo por corrida/double-click em compra de Limited-U, revenda ou aceite de troca.
- Quebrar posse de contas existentes em produção (quem já tem um item promovido a Limited precisa receber sua instância sem perder o item nem duplicar).
- Item R$-only aparecer como "Free" em qualquer tela (avatar editor, busca global, catálogo, perfil oficial ou servidor) por causa de checagens legadas `costTix === 0`.
- Jogador continuar vestindo um item Limited depois de vender ou trocar sua última cópia.

---

## 3. Restrições do Projeto

- **Persistência atual:** `server/db.ts` salva um único `DbStateSnapshot` (`data/roadblocks.json` localmente ou tabela `roadblocks_state` JSONB no Postgres/Neon).
- **Sem dependências novas:** usar apenas a stack já instalada (Node, Express, TypeScript, Tailwind).
- **Consistência online/offline:** `OfflineSandboxStore` (`src/platform/store.ts`) continua funcionando com os preços de moeda única, mas oculta/bloqueia ações de revenda e troca.
- **Compatibilidade com `ownedHats` / `ownedFaces` / `ownedTShirts`:** o motor 3D e o editor de avatar leem `avatar.hat/face/tshirt` e verificam posse. Itens comuns continuam nos arrays simples; itens Limited/Limited-U têm fonte de verdade em `limitedInstances`, mantendo os arrays `owned*` sincronizados (adiciona ao ganhar a 1ª cópia, remove ao perder a última cópia e desequipa do `avatar` e de `savedOutfits` se necessário).

---

## 4. Abordagens Consideradas

### Abordagem 1 (Escolhida) — Estado de Economia no `DbStateSnapshot` + Lock Sequencial + `flushNow`
Adiciona `limitedMeta`, `limitedInstances` e `trades` diretamente ao `DbStateSnapshot` existente em `server/db.ts`. Operações críticas de economia (compra de Limited-U, compra de revenda, aceite de troca, promoção) executam sob um lock sequencial em memória no servidor com `reloadFromBackend()` antes (quando Postgres) e `flushNow()` imediato depois.
- **Prós:** zero reescrita da camada de persistência, funciona identicamente no JSON local e no Neon, diff mínimo e testes simples.
- **Trade-off:** se o Neon Functions escalar para 2+ containers simultâneos no mesmo milissegundo, o snapshot JSONB único não tem lock de linha SQL. Esse limite será documentado com `shortcut: single-snapshot JSONB lock; migrate limitedInstances/trades to SQL rows if multi-instance Neon concurrency causes conflicts`.

### Abordagem 2 (Descartada) — Tabelas SQL Transacionais Dedicadas + Espelho JSON Local
Criaria tabelas `limited_instances` e `trades` no Postgres com `SELECT ... FOR UPDATE`, mantendo lógica espelho no `LocalFileBackend`.
- **Motivo do descarte:** dobra a superfície de persistência, exige migrations SQL e manutenção de dois backends divergentes para o volume atual do Roadblocks.

---

## 5. Decisões de Produto e Regras de Negócio

### 5.1 Moeda Única no Catálogo (`src/engine/avatar.ts`)
Substituir o par ambíguo `costTix` + `costBux` + `buxOnly` por um contrato claro em `HatDef`, `FaceDef`, `TShirtDef` e `BundleDef` (com helpers compartilhados `isItemFree`, `getItemPrice`, `formatItemPrice`):
- `currency: 'free' | 'tix' | 'bux'` e `price: number` (`0` quando `'free'`).
- **Remapeamento dos 7 itens que hoje têm moeda dupla:**
  - **Viram exclusivo `R$`:**
    - `Starry Eyes` (face 8): `4 R$`
    - `Domino Crown` (hat 7): `15 R$` *(estreia como Limited)*
    - `Valkyrie Helm` (hat 9): `12 R$` *(estreia como Limited)*
    - `Neon Visor` (hat 14): `8 R$`
    - `Domino Champion Bundle`: `18 R$` *(nota: deixa de incluir item Limited ou passa a ser off-sale — ver nota abaixo)*
    - `Cyber Runner Bundle`: `10 R$`
  - **Vira exclusivo `Tix` (ou badge):**
    - `Golden Crown` (hat 6): `60 Tix` (ou grátis com badge `sfoth_champion`), sem `R$`.
  - **Já exclusivo `R$`:**
    - `Ice Crown` (hat 15): `1000 R$` *(estreia como Limited-U, estoque fixo inicial de 25 unidades — ajustável na definição)*.

> **Regra de Bundles com itens Limited:** se um item componente de um Bundle for promovido a Limited (como `Domino Crown` no `Domino Champion Bundle`), o Bundle sai de venda automaticamente (não pode ser comprado na loja oficial para burlar a escassez do Limited).

### 5.2 Estreia de Limited e Limited-U
- **Limited agendado (contador de 24h na estreia):** `Domino Crown` (`hat:7`, `15 R$`) e `Valkyrie Helm` (`hat:9`, `12 R$`) iniciam com um **contador regressivo de 24 horas** (`scheduledLimitedAt = initTime + 24h`, persistido em `limitedMeta` na primeira inicialização). Durante as 24h, continuam à venda na loja oficial em `R$` com badge de contagem regressiva (`GOING LIMITED IN HH:MM:SS`). Ao zerar o contador, qualquer leitura/compra/operação no servidor finaliza automaticamente a promoção para **Limited**: saem da loja oficial (junto com qualquer bundle que os contenha, como `Domino Champion Bundle`), e cada conta real (`!isOfficial`) que os possui recebe 1 instância negociável (`serial: null`).
- **Limited-U (estreia):** `Ice Crown` (`hat:15`, `stock: 25`, `price: 1000 R$`). Enquanto `minted < stock`, compra direta na loja oficial em `R$` gera instância com `serial = minted + 1` (ex.: `#1 / 25`). Quando `minted === stock`, esgota e passa a aceitar somente revenda/troca. Contas que já tinham `Ice Crown` antes da atualização recebem seriais iniciais na migração antes de novas compras.
- **Múltiplas cópias:** jogadores podem comprar mais de uma unidade de um Limited-U enquanto houver estoque (e comprar/receber múltiplas cópias em revenda ou troca).

### 5.3 Revenda (Resale) e RAP
- Apenas instâncias de itens Limited/Limited-U podem ser listadas para revenda, sempre em **R$** (inteiro >= `1`, máximo `1_000_000`).
- **Taxa de revenda:** **30%** retida pela plataforma; vendedor recebe `Math.max(1, Math.floor(priceBux * 0.7))` (para preço `1 R$`, vendedor recebe `1 R$` ou preço mínimo `2 R$` — definido pelo builder; preferência: preço mínimo `2 R$` para que a taxa sempre queime >= 1 R$).
- Uma instância listada para revenda **não pode** ser usada em troca ativa (ou colocar em troca cancela/exige retirar da revenda primeiro; mais simples: bloquear troca de instância listada, exigindo tirar da venda antes).
- **RAP:** média arredondada das últimas `10` vendas de revenda daquele `itemKey` (guardadas em `limitedMeta[itemKey].recentSales`). Se não houver revendas ainda, exibe `—` (sem RAP).
- **Ordenação de vendedores:** na página do item, listar revendas do menor preço para o maior (`Best Price` em destaque no card do catálogo e no topo da página).
- **Desequipar ao perder última cópia:** se o vendedor/remetente ficar com 0 cópias do item, o servidor remove o ID de `ownedHats`/`ownedFaces`/`ownedTShirts` e reseta o slot correspondente no `avatar` (para `0`) se estiver equipado.

### 5.4 Trocas (Trades)
- **Limites:** até **4 instâncias por lado** (`offerInstanceIds`, `requestInstanceIds`), sendo obrigatório haver pelo menos 1 instância em pelo menos um dos lados (não é transferência pura de R$).
- **Complemento em R$:** qualquer lado pode incluir `offerBux` ou `requestBux` (>= 0), mas não precisa ambos; na conclusão da troca, quem recebe R$ recebe `Math.floor(bux * 0.7)` (**taxa de 30%**), e quem envia paga o valor cheio (`bux`).
- **Ciclo de vida:**
  - `pending` -> `accepted` (somente destinatário), `declined` (somente destinatário), `cancelled` (somente remetente), ou `expired` (7 dias, checado sob demanda).
  - Ao aceitar: o servidor revalida em bloco atômico que **todas** as instâncias ainda pertencem aos respectivos donos, nenhuma está listada para revenda, e quem envia R$ ainda tem saldo. Se qualquer checagem falhar, a troca é rejeitada/invalidada sem alteração parcial.
  - Ao concluir uma troca, qualquer outra troca `pending` que referencie alguma das instâncias transferidas é marcada como `cancelled` automaticamente (evita ofertas zumbis).
- **Notificações:** reutilizar o sistema existente `repo.addNotification` + `hub.notifyUser` para notificar venda realizada, nova proposta de troca e troca aceita/recusada.

### 5.5 Promoção em Runtime (`POST /api/admin/catalog/promote`)
- Requer header `Authorization: Bearer <ROADBLOCKS_ADMIN_KEY>` comparado via `crypto.timingSafeEqual`. Se `process.env.ROADBLOCKS_ADMIN_KEY` não estiver definido, retorna `404` (endpoint inexistente).
- Payload: `{ itemKey: string }` (somente promoção `normal -> limited`, já que **Limited-U** nasce limitado na definição do catálogo).
- Regras:
  - Só aceita itens oficiais (`hat:*`, `face:*`, `tshirt:*`) que não sejam gratuitos (`price > 0`) e ainda não sejam Limited/Limited-U.
  - Congela vendas oficiais do item (e de qualquer bundle que o contenha) e cria 1 instância negociável (`serial: null`) para cada usuário real (`!u.isOfficial`) que já possui o item.
  - Nunca reverte Limited/Limited-U para normal.

### 5.6 Contas Oficiais do Sistema *(decisão de engenharia)*
- As 3 contas de sistema não-logáveis (`Roadblocks`, `Klautthe`, `Jemni`, com `isOfficial: true` em `server/db.ts`) são **excluídas** da geração de instâncias Limited/Limited-U (migração e promoção em runtime) e bloqueadas como alvo de trocas. Elas continuam podendo exibir seus avatares oficiais normalmente sem consumir seriais (`#1–#3`) nem inflar contagem de donos.

### 5.7 Superfície de UI
- **Catálogo (`src/ui/catalogViews.ts`):**
  - Badges visuais claros nos cards e na página do item: `LIMITED` (verde/dourado) e `LIMITED U` (com estoque restante `X / N` ou `SOLD OUT`).
  - Preço único (sem "or X R$"). Para Limited/Limited-U esgotado com anúncios, mostrar `Best Price: X R$` e `RAP: Y R$`.
  - Filtro de categoria/aba ou filtro no dropdown para `Limiteds`.
  - Na página do item Limited/Limited-U: seção **Resellers** (lista de anúncios ordenados por preço com botão `Buy`, serial `#N` quando Limited-U, e controles para o dono listar/cancelar sua própria cópia).
- **Trades (`src/ui/portalApp.ts` + view dedicada):**
  - Nova aba/página **Trades** acessível no menu (online only) com sub-abas `Inbound`, `Outbound`, `Completed`, além de botão **Trade** no perfil de outros jogadores (`socialViews.ts`) quando ambos tiverem itens Limited.
  - Modal/tela de composição de troca: seleciona até 4 instâncias suas, até 4 do outro jogador, campo opcional de R$ (mostrando a taxa de 30% e valor líquido) e resumo de RAP de cada lado.
- **Inventário / Perfil (`socialViews.ts` / `portalApp.ts`):**
  - Exibir contagem de cópias e badge `Limited` / `#serial` nas instâncias do jogador.

---

## 6. O que Fica a Cargo do Implementador (Builder)

- Nomes exatos das rotas REST (ex.: `/api/catalog/resale`, `/api/trades`, `/api/trades/:id/accept`) e shapes JSON internos.
- Estilo visual exato (classes Tailwind/CSS seguindo o tema clássico existente `.rbx-panel`, `.rbx-btn-*`).
- Estrutura do arquivo de UI de trocas (novo módulo `src/ui/tradeViews.ts` ou dentro de `socialViews.ts`).
- Detalhes da migração idempotente no `RoadblocksRepository.init()` para garantir que donos existentes recebam instâncias uma única vez (ex.: flag `migratedKeys` ou checagem por `limitedMeta[itemKey]`).
- Cobertura de testes unitários (cálculo de taxa 30%, RAP, moeda única, compra Limited-U até esgotar, revenda, troca atômica e cancelamento de trocas concorrentes, desequipar última cópia, promoção em runtime).
