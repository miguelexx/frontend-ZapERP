# Convenções e invariantes do frontend

> 2026-08-23. Violar isto no caminho de atendimento quase sempre gera bug de duplicata, vazamento de tenant ou lista “fantasma”.

## Tenant e identidade

- `company_id` no `user` do JWT/localStorage. Socket: `join_empresa` e `shouldIgnoreByCompany` em **todo** handler.
- Identidade de conversa inclui `whatsapp_instance_id`. Dedupe de row: `chatRowStableKey`.
- Não inventar row a partir de socket de outro setor (`updateChat` não cria; `addChatIfAuthorized`). Se o cliente escolhe/transfere setor e o viewer não pertence, `shouldRemoveChatFromViewerList` tira o card na hora. Admin vê tudo.
- Perfil `atendente` não vê conversa individual assumida por outro atendente (lista, socket e GET `/chats/:id` 403). Supervisor/admin, grupos, encerradas, participante ativo e quem transferiu ficam de fora deste corte.

## Mensagens

- Dedupe: `whatsapp_id` → `id` → `tempId`. Merge temp↔server no outbound.
- Direção: normalizar `fromMe`/`from_me`/`isFromMe` → `direcao` in/out. Unread e notify só inbound.
- Nome/foto sticky só para a **mesma** pessoa (`cliente_id` ou telefone da mesma identidade WhatsApp). Celular com/sem 9º dígito é a mesma pessoa; fixo não herda o celular do 9 inserido. Se o cliente ou o telefone mudam, o card não reaproveita nome, foto nem `cliente` aninhado. Vazio, “Conversa” e `chatName` de mensagem outbound/grupo não substituem o contato. Foto http da mesma pessoa **pode** ser substituída por outra URL http.
- Envio: bolha otimista imediata; reconciliar; outbox só texto; watchdog 45s/180s.
- Drop mensagem se `conversa_id` ≠ conversa aberta.
- **Não** recarregar a SPA sozinha (`location.reload` / `location.replace` em timer ou falha de chunk). O rascunho do composer fica em memória a cada tecla e vai para `sessionStorage` com debounce de 250ms (na hora ao trocar de conversa, `pagehide` e flush). No modo **nota interna** o rascunho persistido é o texto para o CLIENTE (`getPersistText` em `useComposerDraft`) — nunca a nota. Recarregar só no clique do usuário (ErrorBoundary).

## UX de atendimento

- Fechar thread (`closeSelectedConversation`) **não** encerra o atendimento.
- `carregarConversa` tem abort + generation; `leave_conversa` no clear.
- Um dono de scroll por painel; `min-height: 0` no flex do layout.
- Moldura de mídia na bolha vem de `--wa-media-ar` (proporção real + cache por mensagem, ver
  08). No mobile sobrescreva `--wa-media-max-w/-h`, nunca a `width` da `<img>`; e `.wa-linkPrev`
  precisa de `contain: inline-size` — sem isso a miniatura estoura a bolha `fit-content`.
- Mídia que muda de altura ao decodificar só não desloca a thread por causa de DUAS defesas
  (doc 08, 16/11/2026): a compensação por `item.start < scrollTop` no virtualizer e a exceção
  de folga > 24px no `snapIfStickBottom` durante a abertura. Mexeu na moldura? Rode
  `e2e/audit-local-mock.spec.js -g "historico com muitas midias"` nos dois projetos.
- **Não chame `virtualizer.scrollToIndex` e depois sobrescreva o `scrollTop`** (16/11/2026).
  Desde a v3.14 o TanStack abre um laço de reconcile (rAF, até 5 s) que reaplica o alvo
  dele a cada remedição — com o nosso `scrollTop` diferente, a thread "subia e descia
  sozinha" (medido: 149 px sem input após carregar histórico). `scrollToEnd` e
  `restoreAfterPrepend` em `ConversaMessageVirtualList` escrevem o `scrollTop` direto (lendo
  `measurementsCache`) e chamam `stopVirtualReconcile`; wheel/touch/pointer chamam
  `cancelProgrammaticScroll`. Referencial: as linhas são pintadas em `translate(start)` dentro
  da raiz em `offsetTop = scrollMargin`, logo posição real = `start + margin`.
  "Ir para recentes" usa `smoothScrollThreadToBottom` (useAutoScroll); enquanto anima,
  `snapIfStickBottom` não age. Regressão: `e2e/thread-scroll-stability.spec.js`.
- **Abertura de conversa sem pulo** (16/11/2026, regressão `e2e/thread-open-stability.spec.js`,
  filma frame a frame):
  - A máscara `threadOpening` é **derivada** (`openingThreadKey !== openSnapDoneKey`). Nunca
    volte a `setState` no render guardado por ref mutado no render: quando o React descarta
    o render (troca pelo cache), o state perde-se, o ref fica, e a máscara não entra.
  - `ConversaMessageVirtualList` chama `onVirtualContentResize` num layout effect quando
    `getTotalSize()` muda — o RO da raiz chega 1 frame atrasado (é mais raso que as linhas).
  - O snap de abertura (`useAutoScroll`) só libera a máscara quando as `<img>` visíveis
    decodificaram e a altura ficou parada 2 frames (teto `OPEN_MEDIA_WAIT_MAX_MS` = 650ms).
  - O fallback de 1,1s da máscara conta a partir de `!loading`, não do clique.
- **[SUBSTITUÍDO em 19/11 — ver "Abertura quase instantânea" abaixo]** **Abertura pelo cache espera a lista do servidor** (17/11/2026, regressão
  `e2e/thread-open-premium.spec.js`). Antes a máscara caía sobre a lista do CACHE e o GET de
  abertura trocava-a já à vista: 36px (1 msg nova), 149px (lote maior) no desktop, 166px no
  celular. Agora `conversaStore.openRefreshPendingId` marca "abriu pelo cache, GET pendente";
  o `ConversaView` mantém `threadOpening` enquanto ele vale (prazo `OPEN_FRESH_WAIT_MAX_MS` =
  850ms), `setThreadOpening(false)` é ignorado nessa fase, e o `useAutoScroll` (prop
  `awaitingFresh`) refaz a abertura inteira quando ele cai. Limpe o campo no MESMO `set` da lista
  nova e no `finally` — se ficar preso, só o prazo solta a conversa.
- **Lista estática ↔ virtual no celular tem histerese por conversa** (`ConversaThread`): decide
  na 1.ª pintura com itens (> 24 = virtual); estática só vira virtual acima de 60
  (`MOBILE_STATIC_KEEP_MAX`); virtual nunca volta. Trocar de componente remonta todas as bolhas.
- **Véu da abertura** (`components/ThreadOpeningVeil.jsx`): bolhas-fantasma ancoradas no fundo
  durante a máscara, fade cruzado com a thread. É irmão ABSOLUTO do `.wa-messages` (copia a caixa
  dele); dentro do scroller entraria no gap do flex, no `offsetTop` da lista e no `scrollHeight`.
  Com o véu ativo o `ConversaThread` não desenha o `SkeletonMessages` (`suppressLoadingSkeleton`).
- **Sonda de salto lê depois da pintura** (rAF → `MessageChannel`). Ler dentro do rAF força o
  layout antes do ResizeObserver reancorar e acusa saltos que nunca foram pintados (101px falso
  medido no celular).
- **`.is-scrolling` não pode perder para o `transition` da bolha** (18/11/2026): o
  `conversa.polish.css` (desktop) dá à `.wa-bubble` `transition: box-shadow … !important`, que
  vencia o `transition: none` do `.is-scrolling` — no início e no fim de cada rolagem todas as
  bolhas animavam a sombra por 160ms (recálculo de estilo por frame). Há um override com
  `.is-scrolling` na mesma especificidade+1. Com a máscara de abertura ativa a classe nem é posta
  (o scroll é só dos snaps). Custo medido da abertura (CPU 4×, build de produção): o grosso é
  recálculo de ESTILO (~200ms), não layout (~30ms) nem seletor (`:has()` soma ~50ms no total).
- **`dist/` é versionado** neste repo: `npm run build` sobrescreve os assets commitados. Para
  medir, gere em outra pasta (`vite build --outDir <tmp>`).
- Safe-area inferior com conversa aberta é do `.wa-footer`, não do `main-content` (doc 11).
  Reservar nos dois volta a deixar a faixa morta debaixo do composer.
- Mobile 640px: lista XOR chat; `popstate` só fecha UI.

## Smart Status (01/12/2026)

- Tudo em `src/disponibilidade/` (CSS `.dsp-*`/`.dspa-*`); ponte no `MainLayout`, botão no `ChatListHeaderBar`,
  aba no `IaShell`. Invisível enquanto `GET /api/disponibilidade/resumo` não devolver `ativo: true` (inclui 404).
- **Quem decide "a vez é de quem?" pela última mensagem usa `direcaoEfetiva(msg)`** (`utils/respostaAusencia.js`), nunca
  `msg.direcao` cru: a resposta automática de ausência é saída, mas o cliente continua esperando.
- O horário na pílula do botão só aparece se couber **sem cortar a logo** (medido em `useCabeHora`).
- Prévia da mensagem espelha o backend; `scripts/test-smart-status.mjs` compara os dois.
- A aba do gestor rola com a página (`.ia-content--disp`): não devolver a rolagem interna, ela escondia a barra de salvar.
- `PainelAusencia` é um só para o atendente e para o gestor; mostra ANTES de confirmar o que o cliente recebe
  (`avisoDaAusencia`, com o que está SALVO, não com a edição em andamento).
- Formulários usam `useFormAtendente` (rebase campo a campo): nunca trocar o formulário inteiro num reload nem mantê-lo
  inteiro — o primeiro perde a digitação, o segundo reverte o gestor ao salvar.

## Permissões e rotas

- Menu e rota devem usar o **mesmo** predicado (`can` / helper / `company_id === 1`).
- Não criar `if (role === "admin")` em página nova.
- HelpDesk não é permissão de catálogo.
- `/campanhas`, `/mensagens`, `/atalhos` são redirects; não ressuscitar UI morta.

## Realtime

- Listeners de domínio em `socket.js` ou bridges globais — nunca em Row/Bubble/`useEffect` de item de lista.
- HTTP reconstrói estado após F5; socket é delta. Não assumir Redis no servidor.
- Eventos `zapi_*` no fio = legado UltraMSG.

## Performance

- Lazy de rota e de ChatList/ConversaView/modais pesados.
- Memo + compare functions existentes; não “simplificar” tirando virtualização.
- SearchBox isolado da lista; debounce de resync.

## Camadas

- HTTP só em `api/*` ou `*Service.js` de domínio. UI não monta URL na unha.
- Zustand por domínio; não Context de auth/chats.
- CSS por tokens (`theme.css`); não segundo design system.

## Segurança na UI

- Token só em `zap_erp_auth` + Bearer. Não logar JWT.
- 401 com Bearer → logout (exceto login / `skipAuthLogout`).
- Isolamento real é no backend; FE só filtra para não pintar dado errado.

## WhatsApp

- Provider principal: UltraMSG. Whapi é **segundo provider opcional** por instância (`provider='whapi'`), conectado pela aba Configurações → Whapi. O browser **não** chama `gate.whapi.cloud` nem `manager.whapi.cloud`; só o backend. Channel ID/token do canal **não** são preenchidos pelo usuário no fluxo SaaS (`provision-whapi`). Não implementar cliente Z-API.
- Mídia: upload pelo backend; blob URL só otimista e com revoke.

## Modo simples (pele WhatsApp)

- `data-zap-simple="1"` no `<html>` espelha `user.atendimento_modo_simples`; a pele é `chats/chatList.whatsapp.css`.
- Linha de altura **fixa** (`CHAT_LIST_SIMPLE_ROW_SIZE`) e `gap: 0`. Nada pode crescer além disso — título em 1 linha, sem sublinhas, sem faixas de tags. Detalhes e porquês em [07-LISTA-DE-CONVERSAS.md](07-LISTA-DE-CONVERSAS.md).

## Horários (fuso da empresa)

- **Nunca** passe `timeZone: "America/Sao_Paulo"` (nem qualquer zona fixa) para `Intl`/`toLocale*` em tela de atendimento. Use `src/utils/companyTimezone.js`: `formatHoraEmpresa`, `formatDiaEmpresa`, `formatDiaCurtoEmpresa`, `companyDayKey`, `isSameCompanyDay`. SP cravado fazia uma empresa de Mato Grosso ver toda mensagem uma hora adiantada.
- A fonte é `empresa.timezone` (de `GET /config/empresa`, escolhido em Configurações → Geral → Estado). O `empresaStore` é o **único** ponto que chama `setCompanyTimezone`; o valor fica em `localStorage` para já estar certo na primeira pintura.
- Separador de data e rótulo de data têm de usar o **mesmo** dia civil: compare com `isSameCompanyDay`, nunca com `getFullYear/getMonth/getDate`.
- Componente memoizado que mostra hora precisa de `useCompanyTimezoneVersion()` (prop `tzVersion` nas linhas da lista, dependência no memo dos separadores da thread) — senão a tela fica no fuso antigo depois que o admin troca o estado.
- Fora do escopo de propósito: Dashboard e Dashboard IA (recorte analítico agregado em SP no backend) e Disparo (tem `fuso_horario` próprio por empresa na tabela de limites).

## Documentação

- Código > estes arquivos. Se mudar invariante, atualize este doc no mesmo PR/tarefa.
- Marque `PENDENTE DE VALIDAÇÃO` o que não rodou no browser.

## Selos e cor por contacto (2026-11-03)

- Estado de conversa veste **uma cápsula e cinco tintas** (`--zs-st-*` em
  `styles/zap-simples.css`), com uma marca redonda em `currentColor`. Estado novo = dois
  tokens nos dois temas. Nem monospace, nem glifo unicode, nem painel sólido, nem
  `animation: infinite`. Detalhe e tabela: [07-LISTA-DE-CONVERSAS.md](07-LISTA-DE-CONVERSAS.md).
- A cápsula tem **20px**, que é o que `estimateChatListRowSize` reserva. Altura de selo é
  parte do contrato de altura da lista virtual.
- Cor por contacto é **OKLCH**, nunca HSL: em HSL o contraste do branco ia de 2.36:1 a
  10.38:1 conforme o nome. Medido, não estimado.

## Tique de envio (2026-11-03)

- A regra do tique é **uma só**, em `utils/messageTicks.js` (`resolveTickState`). A bolha e
  o card só traduzem o estado para a sua marcação. Pôr regra de status em
  `bubbleStatus.js` ou em `ChatListRow.jsx` volta a fazer as duas telas discordarem — foi
  assim que a mesma mensagem ficou com ✓✓ na conversa e ✓ no card.
- Campo novo que o tique passe a ler entra **também** em `tickSignature`, senão a linha da
  lista não repinta em tempo real.
- `normalizeMensagemStatusKey` é das guardas de status (conversaStore, socket), não do
  tique. Não trocar um pelo outro.

## Menus retráteis (2026-11-03)

- **O rail lateral do desktop é FIXO** (revertido em 05/11/2026). Só a barra inferior do
  telemóvel é retrátil, e só no modo simples — gesto em `layouts/useNavReveal.js`.
- Menu escondido leva `visibility: hidden`, senão o `Tab` entra em links fora do ecrã.

## `!important`: porque existe, e o que é mentira (05/11/2026)

O `chatList.flat.css` e o `conversa.polish.css` são peles que se sobrepõem a CSS mais
antigo. Chegaram a ter 494 `!important`, e a explicação que andava escrita — «preciso disto
para vencer o `studio.css`, o `conversations-studio.css` e o `premium-interactions.css`» —
**está errada**. Medido declaração a declaração: o `studio.css` e o
`conversations-studio.css` obrigam a **um** `!important` entre os dois; o
`premium-interactions.css` obriga a ~32. O resto é disputa com `chatList.css`,
`conversa.css`, `app.css` e, sobretudo, **com os próprios dois ficheiros**.

Foram removidos 133 (494 → 361). Os que ficaram são precisos. Dois motivos, por ordem de
frequência:

**1. Estilo inline posto no JSX.** `style={{ minWidth: 14 }}` vence qualquer regra CSS sem
`!important`, por mais específica que seja. É o caso do `.chat-list-icon` do cabeçalho: o
`<span>` leva `style` inline com 14px, e a regra de 18px só ganha com `!important`. Ao
mexer aqui, **procure `style={{ … }}` no componente antes de concluir que um `!important`
é decorativo** — eu tirei esse e a lista quebrou (18px → 14px) até a sonda apanhar.

**2. Outro `!important` do outro lado.** Quando os dois lados têm `!important`, quem ganha
é a especificidade. Tirar de um só inverte o resultado; tirar dos dois ao mesmo tempo não
muda nada. Foi assim que os 133 saíram: em bloco, e só onde todos os concorrentes caíam
juntos ou já perdiam/ganhavam de qualquer forma.

### Como validar uma limpeza destas

Análise estática sozinha **não serve** — a minha deu 135 candidatos e dois estavam errados.
A prova foi empírica: fotografar `getComputedStyle` de cada propriedade tocada, em cada
elemento que casa, nas quatro combinações (desktop/estreito × claro/escuro) e nos dois
perfis do Playwright, antes e depois, e exigir diferença zero. Deu 3718 amostras em
`chromium-desktop` e 1524 em `chromium-mobile` (onde o toque emulado muda os blocos
`@media (hover: hover)`), zero diferenças nas duas.

Cuidado com a sonda no perfil `chromium-mobile`: chamar `setViewportSize` por cima da
emulação de dispositivo **fecha a página**. Nesse perfil use o tamanho do próprio perfil.

## Atalhos de teclado (13/11/2026)

- Atalho de **uma** tecla passa por `alvoEditavel(e.target)` em `useGlobalHotkeys`, senão
  escrever esse caractere numa mensagem acciona a ação. Com Ctrl/Cmd pode (e deve) disparar
  com o cursor no composer.
- Atalho novo entra **também** na lista do `ShortcutsOverlay` (tecla `?`). O que não está lá
  não existe para o atendente.
- Painel de ajuda trata o Escape em **captura** no `window`; não entra em
  `conversationEscapeOrder.js` (ordem com teste dedicado).

## Nome acessível e anel de foco (13/11/2026)

- Botão **só de ícone** leva `aria-label`. Espelhar o `title` quando já existe (mesma string:
  o nome efetivo não muda, mas deixa de depender do `title`, que no toque não aparece e em
  leitor de ecrã é configurável).
- Botão que **já tem texto visível** (inclusive vindo de expressão, `{progressLabel}`) **não**
  leva `aria-label`: sobrescreveria o rótulo visível e dessincroniza o nome do que se lê na
  tela. Foi por isso que o `wa-catalogPicker-sendBtn` e os dois CTA de sincronização antiga do
  `ConversaThread` ficaram de fora.
- Anel de foco: só `:focus-visible` com `outline: 2px solid var(--ds-focus-ring)` e
  `outline-offset: 2px`, no bloco ACESSIBILIDADE do `conversa.css`. `outline` não entra no
  fluxo, por isso não desloca nada; e `:focus-visible` não pinta no clique de rato.

### Testes e2e com falha ANTERIOR a estas mudanças (não são regressão)

**Resolvido (28–29/11/2026).** `e2e/search-keyboard-media.spec.js`: os 2 testes antigos
(`minha_fila` vindo `null` e o selector `input[accept^=".pdf,.doc,.docx,image"]`, que não casava
com o `accept` real de `AttachmentInputs.jsx`) foram atualizados. A spec importa módulos de
`/src` na página, então só roda contra o **dev server** (`vite`, com
`VITE_API_URL=http://localhost:5000`), nunca contra `vite preview` ("Failed to resolve module
specifier"). Num dev server frio o 1.º `page.goto` pode estourar 90s — rode de novo com ele
aquecido.

`audit-local-mock.spec.js › composer mantém teclado…` (chromium-desktop) **não é mais flake
(27/11/2026)**: a causa-raiz era o aviso "WhatsApp desconectado" chegando depois da lista e
empurrando tudo 49px (o hover da linha se perdia); o aviso foi para o rodapé da coluna — ver
"Experiência premium do atendimento" abaixo.


## Auditoria de UX do atendimento (16/11/2026)

Medido com Playwright + perfil do Chrome num build de produção. Não reintroduzir:

- **Nada de `will-change` fixo em elemento repetido.** `.wa-audioBar` tinha `will-change:
  transform`: 26 camadas por áudio, 78 com 3 áudios na tela, recompostas a cada frame (inclusive
  ao digitar). Camadas 125 → 40; Layerize por frame 10,5 → 4,5ms. `will-change` só no elemento
  que anima, e só enquanto anima.
- **Linhas virtualizadas usam `translateY`, não `translate3d`** (thread e lista): o 3D promove
  cada linha a camada própria.
- **Auto-grow do campo** (`syncTextareaHeight`): só volta a `height:auto` quando o texto
  ENCOLHE. Antes eram 2 reflows síncronos da coluna inteira por tecla (layouts 212 → 72 em 70
  teclas).
- **`messageRowVisualSignature` inclui `tickSignature`** — sem isso o tique âmbar "envio
  demorado" (watchdog 45s) nunca aparecia na thread. `tzVersion` também é prop do `ThreadRow`.
- **Chaves de mídia começam pelo `tempId`** (`msgKey` do áudio, `mediaRatioKey`): `id` e
  `whatsapp_id` chegam em patches separados após o envio; com eles à frente o player voltava a
  "0:00" e a foto voltava ao quadrado. Vídeo só reseta quando o `src` muda.
- **Animação de entrada da bolha é estado React** (`entering`), encerrado em `animationend` E
  `animationcancel`. Mensagem que chega longe do fim é marcada como vista na hora.
- **Seletor de reação do desktop é absoluto** acima da bolha (antes crescia a bolha ~36px).
  Reação do cliente (`item.__reaction`) vai com `reactionFromPeer`: não é "Sua reação" nem
  removível; "Reação" sem emoji = remoção (antes virava badge "ão").
- **`sending` global não trava controles do composer** (emoji, +, câmera, X da resposta) —
  só a edição trava enquanto salva (`controlsBusy`).
- **Maiúscula inicial** respeita o botão "Correção/A" e não age em texto colado/arrastado.
- **Ações do cabeçalho:** erro sem resposta (timeout/rede) tem texto em português e dispara
  `refresh({silent:true})` em vez de confiar no revert otimista. Transferir fecha após o POST
  (GET em 2.º plano); Puxar usa refresh silencioso quando o histórico já estava visível.
- **Overlays fixed dentro da área do chat vão por portal** (`ShortcutsOverlay`, `ChatToast`):
  `.atendimento-chat-area` tem `isolation: isolate`.
- **641–768px (iPad retrato):** a barra de navegação só some com conversa aberta até 640px.
- **Composer informa a altura do BLOCO** (`.wa-composerStack`) em `onTextMetrics`: a barra de
  resposta/edição também reancora a thread no fim.

### Pendências conhecidas

- **Barras no topo da thread — RESOLVIDO (16/11/2026, 2.ª rodada).** Fixar/desafixar, "marcar
  como lida", banner de encerrado (inclusive por socket) e "Sem conexão" deslocavam a thread
  ~45px. A correção fica FORA do virtualizer: um `useLayoutEffect` sem deps no `ConversaView`
  (`topBarsStateRef`) regista a cada commit quais barras existem e o `offsetTop` da raiz da
  lista; só quando o conjunto de barras muda compensa o `scrollTop` pela diferença (entrou:
  `+delta`, também no fim; saiu: `-delta`, exceto no fim, onde o clamp do browser já basta).
  Ignora troca de conversa, abertura (máscara) e mudança de `selectMode` (tem âncora própria).
  NÃO mexer na margem do virtualizer para isto: o `start` do TanStack já inclui
  `scrollMargin` (tentativa via MutationObserver + margem foi revertida — derivava o histórico
  com `.wa-loadOlder*`). Regressão: `e2e/thread-top-bars.spec.js` (A/B: 45px → 0,2px).
- **Reabrir pelo envio — RESOLVIDO (16/11/2026, 2.ª rodada).** `handleEnviar` pinta a bolha na
  hora e `garantirConversaAbertaParaEnvio()` é o 1.º passo do `runSend`, DENTRO da fila
  serializada `enviarTextoQueueRef` — a ordem é a do Enter. Conversa encerrada não grava a
  intenção na outbox antes de o reabrir confirmar. Reabrir falhou → bolha removida
  (`removerMensagemTemp`), status revertido, texto devolvido ao campo (acrescentado numa linha
  nova se já houver texto). Regressão: `e2e/reabrir-envio-ordem.spec.js` (antes: servidor
  recebia a msg2 antes da msg1 e a bolha levava ~950ms). Mídia (`useConversationOutboundMedia`)
  ainda chama `garantirConversaAbertaParaEnvio` antes da bolha — mesmo padrão, não alterado.
- Grupos: `BubbleTypedContent` remonta quando `__showRemetente` alterna; onda do áudio mede
  34 barras e depois N (fazer `update()` síncrono); "apagar para todos" tira o `tempId` e remonta
  a bolha. (Cartão de link compacto passou a ir ao cache em 25/11/2026 — ver abaixo.)
- **Painéis com `top` cravado — RESOLVIDO (18/11/2026).** Busca abria em 66px com o cabeçalho
  em 114px (desktop, 2 linhas) e 88px (celular): cobria a linha "Setor · Definir setor".
  `hooks/useHeaderHeightVar.js` publica a altura real em `--wa-header-h` no `.wa-shell`
  (ResizeObserver); busca/tags/setor/timeline usam `calc(var(--wa-header-h, <antigo>) + …)`.
  Medido depois: busca 124px, setor 118px.
- **Avatar do cabeçalho no escuro — RESOLVIDO (18/11/2026).** `.wa-avatar` tinha fundo claro
  cravado e iniciais em `--wa-text` (quase branco no escuro): ~1.1:1. Override
  `[data-theme="dark"] .wa-avatar` com fundo neutro escuro via `color-mix` dos tokens.
- **Histórico de movimentações derrubava a tela — RESOLVIDO (18/11/2026).** `listarAtendimentos`
  devolvia `data || []`; um 200 que não fosse lista (HTML de proxy/SW, formato embrulhado) chegava
  ao `ConversaTimelinePanel` e o `list.map` levava o atendimento inteiro ao "Algo deu errado".
  Serviço e painel agora aceitam só array (`data.atendimentos` também).
- **"Mais opções" do cabeçalho no celular — RESOLVIDO (18/11/2026).** O gatilho
  (`.wa-atendToolbar-overflowTrigger`) está dentro de `.wa-actions`, cujo
  `button { padding: 0 13px }` vencia o `padding: 0` do `.wa-header-btn`: em 32px o ícone media
  4×15px (três pontos viravam um risco). Regra mobile do gatilho leva `padding: 0 !important`.
  Botão só-ícone novo dentro de `.wa-actions` precisa do mesmo cuidado.
- **Nome espremido na lista por selo largo — RESOLVIDO (18/11/2026).** A grelha da linha
  (`chatList.flat.css`) era `nome|hora / prévia|selo` em 2 colunas: a coluna da direita tomava a
  largura do selo da 2.ª faixa e o nome ficava com 75px ("Maria A…"). Agora são 3 colunas
  (`minmax(0,1fr) auto auto`): nome em `1/3` + hora em `3`; prévia em `1` + selo em `2/4`; o
  respiro de 8px é `margin-left` da hora e do selo (não `column-gap`). Linhas sem selo largo
  ficam com as larguras de antes; alturas não mudam (estimador intocado). Elemento novo na
  faixa 1 ou 2 precisa de `grid-column` explícito, senão o auto-placement cai na coluna 2.
- **Tags coloridas invisíveis na lista — RESOLVIDO (18/11/2026).** `.chat-list-tag-mini--colored`
  tinha `background: transparent !important; color: #fff !important`, que vence o `style`
  inline do `TagMini`: texto branco sem fundo. A cor agora vai por variáveis (`--tag-cor`,
  `--tag-texto`) lidas pela regra; `tagTextColor` escolhe texto escuro em cor clara.
- **Aviso "WhatsApp desconectado" (claro) com 2.8:1 — RESOLVIDO.** Texto do mesmo âmbar,
  escurecido via `color-mix` (~6.5:1); borda/ícone e o tema escuro ficam como estavam.
- **Triagem automática resumida na thread (18/11/2026, só visual).** `utils/botTriageDisplay.js`
  decide como DESENHAR; bot, backend e store intocados. Menu de setores e confirmação do bot
  (saída, texto, SEM autor/`usuario_nome`/`enviado_por_usuario`/tempId + padrão de menu ou de
  confirmação) viram pílula central (`BotTriageRow` no `ThreadRow`, `__botCompact` na linha) que
  expande a bolha original; no modo seleção a bolha aparece inteira. A movimentação `transferiu`
  sem `de_usuario_id` (sistema) não é desenhada (`isSystemTransferMovement`, filtrada no
  `buildMensagensComSeparadores`); a feita por atendente continua. O bot não marca as próprias
  mensagens — se um dia marcar, troque a heurística pela marca.
- **Foto que chega depois da abertura (rede lenta) — 19/11/2026.** Com latência de produção
  (API 1,3s, fotos 1,5–2s) a moldura trocava de quadrada para a forma real num frame já com a
  conversa à vista: 80px (desktop) / 101px (celular). Três peças:
  1. `mediaAspectRatio` persiste o cache (`localStorage` `zap_media_ar_v1`, só chaves `m:<id>` —
     chave `u:<url>` pode levar token) e o `prefetchThreadImages` grava a forma ao decodificar.
     Reabertura depois do F5: 0px.
  2. (A elegibilidade por JANELA de 3,5s foi substituída em 25/11/2026 por `data-frame-glide` +
     `data-ar-glide` — ver "4.ª rodada" abaixo.) Moldura de foto usa `--wa-media-ar-anim`
     (registrada com `@property`, separada da
     `--wa-media-ar` para não matar os fallbacks de vídeo/cartão de link) e só TRANSICIONA
     (400ms ease-in-out) dentro da janela `data-media-glide` do `.wa-messages`: 3,5s depois da
     revelação, sem histórico a carregar, até o atendente rolar para cima. Sob a máscara, no
     histórico e fora da janela a troca continua instantânea (a âncora do virtualizer compensa
     salto instantâneo, não 400ms de remedições). Foto FORA da tela também troca na hora
     (`data-ar-instant`, posto em `applyAspectRatioVar`). Resultado: ≤18–20px por frame em vez
     de um salto; fundo termina colado (vão 0).
  3. `snapIfStickBottom` só reancora remedição < 4px enquanto houver moldura a deslizar
     (`mediaGlideTargetsRef` — conjunto de elementos desde 25/11/2026, eventos `transitionrun/end`),
     com acerto final no `transitionend`.
  As sondas de abertura (`thread-open-*.spec.js`) só contam a partir da máscara da NOVA conversa:
  antes disso a tela ainda é a conversa anterior.
- **Supervisor não vê o card "Movimentação interna" (19/11/2026, só visual).** O backend ainda
  envia a movimentação para `admin`/`supervisor` (`MOVIMENTACAO_INTERNA_PERFIS`); o
  `ConversaView` passa `ocultarMovimentacoesInternas: userRole === "supervisor"` ao
  `buildMensagensComSeparadores`, que pula essas linhas (notas internas continuam). A detecção
  saiu do `ThreadRow` para `utils/internalMovement.js` (mesma regra). Admin continua vendo.
- **Abertura quase instantânea (19/11/2026).** "Demora 1s para entrar" era quase tudo espera
  nossa (medido: ~650ms de espera por foto + até 850ms pela lista do servidor). Agora:
  `OPEN_MEDIA_WAIT_MAX_MS` 120 (era 650), `SETTLE_FRAMES` 2 (era 6), `OPEN_FRESH_WAIT_MAX_MS` 0
  (desligado; `awaitingFresh` só vale se > 0) e fade da thread 130ms (era 220). Medido: reabrir
  ~0,3s (era 0,84–1,16s); 1.ª abertura ≈ latência da API + ~0,18s (era + ~0,75s).
  Contrato novo: movimento SUAVE depois da revelação é permitido, SALTO não.
  - Mensagem nova no fim dentro da janela `data-media-glide` (lista do servidor depois do cache,
    ou tempo real nos primeiros segundos) entra com `glideThreadToBottom` (useAutoScroll): sem
    salto inicial, no máximo 18px por frame mesmo com frame lento. NÃO use o
    `smoothScrollThreadToBottom` aqui: ele salta para 1 ecrã do fim e anda ~43% num frame lento
    (+339px medidos). Envio próprio continua instantâneo.
  - Enquanto um deslize programático corre (`smoothScrollCancelRef`, passado ao useAutoScroll como
    `programmaticScrollRef`), nenhum snap seco o corta; e mensagem de outra pessoa dentro da janela
    não faz snap no useAutoScroll (quem leva até ela é o deslize).
  - A janela de deslize abre UMA vez por revelação (`mediaGlideOpenedForKeyRef`); terminar de
    carregar histórico não a reabre (reabria: fotos do lote antigo deslizavam, 364px de deriva).
  - Moldura de foto desliza em 560ms (era 400): o passo normal fica ~12px/frame.
  - Cadeia de abertura interrompida ANTES do 1.º frame (duplo efeito do StrictMode em dev) volta
    a ficar pendente (`rearmIfInterrupted`); interrompida depois, não (re-armar sempre fazia um snap
    extra no histórico). Sem isso a máscara do celular só caía no fallback de 1,1s.
  - Sondas `thread-open-*.spec.js`: salto = > 24px por frame, normalizado pelos frames que passaram
    (`passoPorFrame`). Deslizes medem 3–21px/frame; os saltos antigos eram 36–342px num frame.
  - Prefetch no `pointerdown` foi descartado: o `GET /chats/:id` completo MARCA COMO LIDA e
    dispara sync de contato — apertar sem clicar marcaria a conversa como lida.
- **Grupos: remontagem do conteúdo da bolha — NÃO alterado de propósito.** Quando
  `__showRemetente` alterna (lote antigo carregado acima, nome que chega depois), o
  `BubbleTypedContent` troca de pai (`.wa-bubble-remetente` ↔ `.wa-bubble-body`) e remonta (foto
  recarrega, áudio a tocar para). Corrigir exige um nó estável em TODAS as bolhas (wrapper com
  `display: contents`) — muda `:first-child`/`>` de regras que hoje casam o conteúdo direto do
  `.wa-bubble-body` (ex.: `conversa.css` `.wa-bubble:has(> .wa-bubble-body > .wa-linkPrev:first-child)`).
  Custo/risco alto para um caso estreito; se for feito, auditar seletores estruturais antes.
- **Estimador da lista vs. linha real — não reproduz (18/11/2026).** Sonda pós-pintura relativa
  ao scroller, 90 conversas com tags/selos/nomes longos, desktop e celular, modo normal e simples:
  0 deslocamentos. O "salto" de 49px que aparece medindo pela viewport no celular é o recolher
  intencional da barra de filtros ao rolar.
- **Abertura/leitura sem salto, 4.ª rodada (25/11/2026).** Auditoria com mídia REAL (PNG/WebM de
  verdade, proxy lento, pedido que nunca responde, API 0/400/1300ms, 1807×925 e Pixel 5) achou o
  que os mocks antigos (só SVG dentro dos 3,5s) escondiam. Regras novas:
  1. **Scroller da lista virtual** — `resolveThreadScroller` (ConversaMessageVirtualList): o ref do
     pai OU o `parentElement` da raiz da lista (o ConversaThread devolve fragmento). No celular o
     ConversaView remonta a cada toque e o ref do pai liga DEPOIS dos layout effects do filho: o
     TanStack ligava-se tarde e fazia `scrollTo(0)` por cima do snap (topo da conversa, rastejar,
     salto 64–149px) e a `scrollMargin` ficava 0 até a contagem mudar (1.ª mensagem derrubava a
     thread 137px). A 1.ª medição de margem de cada montagem é síncrona (o debounce de 48ms do
     celular vale só para mudanças posteriores). Não trocar a raiz por um wrapper sem ajustar isto.
  2. **Chave do conteúdo revelado** — `threadContentKey` é gravada ao revelar (layout effect em
     `threadOpening=false` e no ramo mascarado do `snapIfStickBottom`). Sem isto a 1.ª remedição
     pós-revelação parecia "mensagem nova" e ia para o deslize (thread descia 40–101px).
  3. **Deslize da MOLDURA ≠ janela de mensagem.** `data-media-glide` (3,5s) continua só para
     mensagem nova. A moldura de foto/vídeo/miniatura de link desliza se `markGlideEligibility`
     (mediaAspectRatio) marcar `data-ar-glide`: visível + `data-frame-glide` no scroller (posto em
     layout effect enquanto revelada, fora de loading/paginação) + folga ≤160px OU dentro da janela.
     Senão `data-ar-instant`. Fila: a próxima moldura começa em 72% da anterior
     (`--wa-ar-glide-delay`); duração `--wa-ar-glide-dur` = trecho mais íngreme da altura (amostrado
     com `transition: none !important` e restaurado) × 5,07ms/px, entre 560 e 1400ms — pico ≈9px/frame.
     A altura NÃO acompanha a proporção em linha reta (retrato satura no max-h; deitada é 3× mais
     íngreme no início). Vídeo e `.wa-linkPrev-img` declaram `--wa-media-ar-anim` no próprio elemento
     (registrada com `inherits:false`); `--wa-media-ar` segue NÃO registrada.
  4. **Reduzir movimento** (Windows sem efeitos de animação / "melhor desempenho"): os resets
     globais `!important` (zap-animations.css, app.css) matavam o deslize e a moldura saltava
     80–332px. Override `!important` só para `[data-ar-glide]`. Os helpers `glideThreadToBottom` /
     `smoothScrollThreadToBottom` devolvem `null` quando terminam na própria chamada — uma função
     vazia guardada em `smoothScrollCancelRef` deixava a âncora do fim morta até trocar de conversa.
  5. **Lista estática (celular):** moldura ACIMA da tela que muda de forma compensa o `scrollTop`
     com alvo ABSOLUTO (`scrollTop_antes + delta`; somar ao valor já preso pelo clamp moveu 166px),
     só com a conversa no fim/janela (no meio do momentum do iOS não escreve).
  6. **Deslize de mensagem nova:** passo cai para 8px enquanto houver moldura em transição (somavam
     26–34px/frame); passado `maxMs` continua com 22px até 2×`maxMs` antes do snap seco; só desliza
     até `max(1200, 2×clientHeight)`; o `transitionend` da moldura não faz snap seco por cima dele;
     no useAutoScroll, dentro da janela, só o ENVIO PRÓPRIO pendente faz snap (mensagem "out" antiga
     que chega com a lista do servidor dava ~100px).
  7. **Cabeçalho que muda de altura com a conversa à vista (desktop):** RO no scroller compensa o
     `scrollTop` pela borda de cima (etiquetas do WhatsApp 34px, "digitando…" 21px); borda de baixo
     encolheu com a conversa colada → volta ao fundo. Fora: abertura, modo seleção, deslize em curso
     e celular (cabeçalho fixo + teclado — não usar `rect.top` lá). As etiquetas nascem do espelho
     persistido (`useWhatsappLabelsStore`) enquanto o Whapi responde.
  8. **Outros:** figurinha com caixa fixa 160/120px na moldura; vídeo sem metadados visível conta
     no `countPendingVisibleMedia`; teto da espera de abertura conta do 1.º frame (mínimo 2 frames
     no celular); conversa com histórico a paginar já nasce virtual no celular (`hasMore && cursor`
     — a troca estática→virtual no 1.º "carregar mais" dava frame em branco e 80–240px);
     `.wa-historyLoading` absoluto (em fluxo empurrava a leitura ~20px); máscara também durante o
     loading se a lista já tem linhas; `handleRecordingStateChange` ignora estado repetido (o
     composer avisa `false` ao montar e 3 snaps secos cortavam o deslize); dica do rodapé não pisca
     para co-atendente enquanto os participantes carregam (`podeEnviarPendente`, também no
     `composerPropsAreEqual`); foto pendente tem anel de carregamento (600ms) e vigia de 15s
     (troca de fonte ou "Demorando — tentar de novo", sem matar o download); `ImageMessage` mantém a
     proporção anterior quando a chave muda; cartão de link guarda compacto/proporção em
     `m:lp:<id>` (compacto = sentinela 9); reação local procurada por `messageKey` e por `item.id`;
     assinatura da linha inclui metas compactos de contato/cartão/pedido/Pix/triagem.
  9. **Correções da revisão independente (mesmo dia):** `measureFrameHeightSlope` repõe o
     `scrollTop` do scroller depois das amostras (cada layout forçado com a moldura mais baixa
     prendia o scroll ao novo máximo: quique de até ~150px na lista estática); `applyAspectRatioVar`
     com a MESMA proporção já aplicada não faz nada (repassar cancelava o deslize em curso) e,
     com deslize em curso para outro alvo, não mede nem reentra na fila; "tentar de novo" da foto
     acrescenta `_r=<n>` (URL igual juntava-se ao pedido pendurado; não vale para URL assinada) e
     passa para a próxima fonte; `podeEnviarPendente` só com `participante_ativo === true`;
     `handleComposerTextMetrics` não faz snap seco com deslize em curso; envio próprio corta o
     deslize de "mensagem nova"; molduras em transição viram conjunto de elementos
     (`isMediaGlideActive` descarta desconectados); o RO de bordas não ignora mais o 1.º evento
     depois de entrar/sair do modo seleção.
  Medido (build de produção + mocks): desktop 1807×925 vídeo retrato 206px→deslize, figurinha
  64→0, foto aos 4,5s 149px→deslize, álbum 27–49px/frame→sem salto, cartão de link por URL
  149px→deslize; celular: reabertura pelo cache 119–137px→0, `thread-open-premium/stability`
  passam nos dois projetos (antes falhavam os 4 do celular). **PENDENTE DE VALIDAÇÃO:** aparelho
  real (iOS/Android, teclado); cartão de link COMPACTO por URL ainda muda na 1.ª vez (produção
  manda miniatura `data:`, decide sob a máscara); com "reduzir movimento" no desktop pode haver 1
  frame de correção de ~80px ao revelar (moldura acima da tela + atraso de medição do virtualizer;
  os snaps de segurança corrigem); no celular, cenário pesado (lista do servidor com várias fotos
  após cache) ~1 em 36 aberturas com passo de 25–30px. Causa-raiz que resolveria tudo isto:
  largura/altura da mídia na mensagem (backend), ainda não feito.
- **Abertura sem salto, 5.ª rodada — causa-raiz: largura × altura na mensagem (08/12/2026).**
  Miguel ainda via "pulos" ao entrar. Os specs passavam pelo contrato de 19/11 (≤24px/frame), mas a
  sonda mostrava as bolhas ANDANDO por ~4s depois de a conversa aparecer (fotos que decodificam
  depois mudam a moldura; no celular 31–39 frames com movimento). Correção na origem:
  1. **Backend grava `reply_meta.media_dims` `{ w, h }`** — Whapi manda `width`/`height` na mídia
     (image/video/gif/short/sticker); foto/figurinha enviada pelo sistema tem o cabeçalho do arquivo
     lido (PNG/JPEG c/ EXIF/GIF/WebP). Fotos ANTIGAS em `/uploads` ganham as medidas na hora do
     `GET /chats/:id` (leitura do cabeçalho, só leitura, cache em memória) — ver backend
     `helpers/mediaDims.js` e `services/chat/presentation/mediaDimsEnrichment.js`.
  2. **`aspectRatioFromMessage` / `recallMessageAspectRatio`** (`mediaAspectRatio.js`):
     `ImageMessage`/`VideoMessage` nascem com `recallAspectRatio(chave) || media_dims`. A proporção
     já decodificada neste aparelho vence; a da mensagem cobre a 1.ª vez. No `onLoad` a mesma
     proporção é no-op (`applyAspectRatioVar`) — nenhum deslize, nenhuma remedição.
  3. `media_dims` NÃO é citação: `hasReply`/`messageHasReplyMeta` olham `name`/`snippet`/`thumb`.
- **6.ª rodada — conversa pesada: travada, R2/vídeo sem medidas (11/12/2026).**
  1. **Travada ao entrar = aquecimento de glifos de emoji** (`aquecerGlifosEmoji`,
     `StickerEmojiPicker.jsx`). O `ComposerFooter` monta junto com a conversa e pedia o aquecimento
     num rIC com `timeout: 5000`; a 1.ª fatia rodava sempre, mesmo em timeout, e cada fatia forçava
     layout. Perfil com CPU 4×: 2,9s de CPU NA abertura, tarefa de 701ms, 36 tarefas longas (sem
     ele: 5). Agora: começa 6s depois do mount, só em desktop (`pointer: coarse` aquece só no
     toque/foco do botão), rIC SEM timeout, 1 fatia de 3 emojis por janela ociosa, pausa com véu de
     abertura ativo, aba oculta ou entrada do usuário (tecla/toque/rolagem) nos últimos 1,5s; bloco
     com `contain: strict`. **Não voltar a aquecer "logo que o composer monta".**
  2. Medidas para foto no **R2** (`/media/r2/…`, empresa 1) e para **vídeo** (MP4 `tkhd`) vêm do
     backend (ver backend doc 25); antes só `/uploads` + foto tinham.
  3. Reabrir pelo cache com mensagens novas no servidor: as novas entram deslizando ≤18px/frame
     (`glideThreadToBottom`) — medido, sem salto. Atenção ao montar mock: o "servidor" precisa
     devolver o MESMO conteúdo para o mesmo id; texto diferente muda a estimativa das linhas acima
     da tela e produz um salto de ~260px que não existe em produção.
     `attachReplyMeta` (citação local do localStorage) mantém o `media_dims` do servidor.
  Regressão: `e2e/thread-open-media-dims.spec.js` (1.ª abertura sem cache, fotos a 1,3–2s): com
  medidas 0 frames de movimento após revelar (6/6, desktop e celular); sem medidas (referência)
  8–39 frames até ~4,5s. Continua pelo caminho antigo (deslize): vídeo antigo, foto antiga fora de
  `/uploads` (R2 da empresa 1 após purga, link externo) e UltraMSG sem arquivo local.
- **Testes e2e: a 5173 pode estar ocupada por um dev server apontado para a API de PRODUÇÃO**
  (`reuseExistingServer: true` reaproveita-o; os mocks só interceptam `localhost:5000` e o token
  falso toma 401 → loop em `/login`). Rode com um servidor próprio noutra porta e
  `VITE_API_URL=http://localhost:5000`.
- Lista: estimador de altura usa entradas diferentes da linha (responsável/selo no modo
  simples); negrito de não lida chega ~1s depois do card subir.

## Experiência premium do atendimento (26/11/2026)

Auditoria das rotinas mais usadas (abrir conversa, digitar/enviar, mídia, responder, selecionar,
menus) com ~84 achados; o que mudou e as regras novas que NÃO podem ser desfeitas:

- **Voltar do celular fecha a camada, não a conversa.** `src/atendimento/useMobileOverlayBack.js`
  (`useMobileOverlayBack(open, onClose, key)`, só ≤640px): cada camada aberta (folha do menu da
  bolha, modo seleção, prévia de mídia, visualizador, anexos, emoji, ConfirmDialog, Tags, Dados da
  mensagem, Transferir, Aguardar, menus ⋯, setor, Histórico, busca, painel do contato, encaminhar,
  "Como encerrar?") tem EXATAMENTE uma entrada no histórico, copiando o `state` atual (a marca da
  conversa continua lá) mais o token `waOverlay`. Regras (27/11): fechar pela UI consome a
  entrada com um back ADIADO (fim do commit); camada que fecha e outra que abre no mesmo commit
  ("Selecionar"/"Encaminhar" na folha, "Encaminhar" no visualizador, "Apagar" que abre a
  confirmação) passa a entrada com `replaceState` (o Chrome descartava o push feito logo depois
  de um `back()`); várias fechando juntas = um `history.go(-k)`; abertura com back nosso em voo
  espera o popstate (rede de segurança 1s). `voltarAlemDasCamadas()` é o que a seta "Voltar para
  lista" usa para sair da conversa num toque mesmo com camadas abertas. Camada nova no celular →
  chame o hook DENTRO do próprio componente; nunca escreva outro `pushState`, e não registre o
  mesmo painel duas vezes (ex.: `SidebarCliente` já registra o seu).
- **Toast "snack" para confirmações rápidas.** `useConversationToast` aceita
  `variant: "snack"` (1,8s; os outros 3,5s; `seq` novo a cada chamada para reanimar a mesma
  frase). `SnackToast` (em `conversaViewIcons.jsx`) é portado para o `body` e posicionado no
  centro da área da conversa (`.atendimento-chat-area` tem `isolation: isolate`). Usado em
  "Mensagem copiada", "Fixada/Favoritada para você", cópia/exclusão em lote. Erros continuam no
  toast normal.
- **Confirmação destrutiva = `askConfirm` (promessa) + `ConfirmDialog`.** Em `ConversaView`,
  `askConfirm({ title, confirmLabel, preview, body })` resolve `true/false`; trocar de conversa
  resolve `false` (nunca apaga na conversa errada). Apagar para mim / para todos / em lote passam
  por aqui, com prévia da mensagem. Nada de `window.confirm`.
- **Exclusão em lote:** lotes de 3 com `Promise.allSettled`; cada sucesso sai da thread na hora
  (`removerMensagem`), as que falharam continuam selecionadas (`deselectIds(okIds)`) e o toast
  diz quantas. Botão da lixeira fica `disabled`/`aria-busy` durante (`deleteSelectedBusy`).
- **Copiar em lote** formata `[dd/mm hh:mm] Autor: texto` (fuso da empresa) com o texto INTEIRO
  (`textoDaMensagemParaCopia`; sem corte em 80 caracteres, sem reescrever parênteses); mídia vira
  a legenda ou `[foto]`/`[vídeo]`/`[figurinha]`/`[áudio]`/`[arquivo: nome]`.
- **Copiar nunca copia URL de mídia** (o texto copiável sai só do texto classificado da bolha) e
  só tira `access_token` de URLs do NOSSO `/media/proxy` (`semTokenDoProxyDeMidia`). Links do
  cliente (pagamento, redefinição de senha) são copiados byte a byte — não remover `token=` de
  qualquer URL. "Copiar" só aparece no menu se `canCopy`.
- **Falha de mídia local fala o motivo e tem "tentar de novo".** `localMediaNotice.js`:
  `shouldShowLocalMediaNotice` só para `status_indefinido`/`aguardando_conexao`;
  `localMediaFailureText(msg)`. Com o botão visível a bolha mostra UMA linha ("Não foi possível
  enviar: motivo"). `bubbleRetry.js` `retryLocalMedia`: mídia sem id do servidor com blob
  otimista → `reenviarMensagemFalha` remonta o `File` do `_optimisticBlobUrl` (mantendo
  `file_last_modified`) e chama `handleEnviarArquivo(file, { reuseTempId, … })` na mesma bolha.
  A legenda vem de `_legendaEnvio` (gravada no otimista) via `legendaParaReenvioLocal()` —
  NUNCA do `texto`, que guarda o rótulo de prévia "(imagem)"/"(vídeo)"/"(figurinha)" (ia como
  legenda ao cliente). Figurinha reenvia com `forceStickerType` + `waitSocketOnly` e sem legenda.
  Trava por bolha `local:<tempId>` contra duplo clique. Vídeo recusado mostra play, não spinner.
- **Envio com HTTP incerto:** o toast diz "Estamos confirmando com o WhatsApp. Não reenvie…";
  `manualTextRetryRef` é armado em qualquer falha que não seja 403; o texto devolvido ao campo
  volta com o cursor no fim (`focusMessageInput({ force, caretEnd })`) SÓ quando foi mesmo
  devolvido — se o atendente já digita outro rascunho, nem o cursor nem a citação antiga mexem.
- **Erro de nota interna** nunca mostra `_debug` nem texto de Postgres (regex
  `/^\d{5}\b|duplicate key|violates|syntax error/i` → mensagem genérica). Enquanto salva:
  `wa-composerStack--noteSaving` + `aria-busy`.
- **Composer:** altura calculada em border-box (`borderY` em `textareaBoundsRef`); colar arquivo
  que não é imagem vai para `onPasteFiles` (mesmo caminho do arrastar); `podeEnviarPendente`
  (atendente ainda carregando + conversa de outro atendente ativo) esconde o rodapé de bloqueio
  em vez de piscá-lo; `closePanels` fecha também o seletor de modo. Cancelar resposta, itens do
  seletor de modo e o "+" não roubam o foco do campo (`onMouseDown` preventDefault, botão 0).
- **Painel de emoji/figurinha ancorado ao botão no desktop** (`useAnchoredPanelPosition` →
  `--wa-mp-left`/`--wa-mp-bottom`; ≤520px volta ao layout de folha).
- **Menu de anexos acessível por teclado:** aberto por Enter/Espaço (`event.detail === 0`) foca
  o 1.º item, setas/Home/End navegam, fechar devolve o foco ao "+". Corretor = ícone
  `IconTextSpellcheck` (não o glifo "✓"). Documento aceita áudio (`audio/*`, mp3, m4a, ogg…).
- **Menu da bolha:** setas navegam; no celular a folha mostra prévia (autor, hora, trecho) da
  mensagem; seletor de reação fecha com clique fora/Esc (Esc não fecha a conversa); botão de
  reação some no modo seleção.
- **Fixada/favorita** com ícones lucide (`Pin`/`Star`) também dentro do meta inline do texto
  (`InlineMarks`). `ConversaThread` usa `idKey` (id primeiro) para seleção/fixada/favorita.
- **Arrastar para responder** (só com `headerCompact`): ícone de resposta aparece com
  opacidade/escala pelo deslocamento e vibra 10ms uma vez ao cruzar o limiar.
- **Véu de abertura só quando agrega:** `veilDecision` é decidido UMA vez por
  `openingThreadKey` durante o render (com lista já em memória não há véu);
  `ThreadOpeningVeil` lê tudo antes e escreve só o que mudou (sem layout thrash).
- **Abrir conversa marca como lida na hora:** `carregarConversa` emite `marcar_conversa_lida` e
  `clearUnread` logo após o 1.º `set` (fora do modo simples), em vez de esperar o GET.
- **Prévia de mídia com resposta aberta** [SUBSTITUÍDO em 29/11 — ver "Responder (citar) com
  mídia"]: avisava que a citação não ia com a mídia; agora ela vai.
- **Textos sem UltraMSG:** "Buscando histórico…", "Início do histórico salvo".

Não feito de propósito: placeholder centralizado (decisão do Miguel, 192d2beae); trocar
microfone/enviar no desktop; grade de álbum; medidor de nível na gravação (zona do microfone);
fixar/favoritar persistidos no servidor (hoje são
"para você").
- **Progresso de upload e cancelar.** O progresso vive em `src/conversa/uploadProgressStore.js`
  (por `tempId`, assinatura por `tempId`, só avança, publica no máx. a cada 100ms; lote = um job
  com o mesmo valor e o mesmo `AbortController`), NUNCA no `conversaStore` (re-renderizaria a
  thread a cada byte). `UploadProgressRing` + `useUploadProgress(msg)` desenham o anel sobre a
  moldura em posição absoluta (altura da bolha não muda). Cancelar é recusado quando o corpo já
  subiu todo (o servidor pode estar enviando ao WhatsApp). Em `useConversationOutboundMedia`, o
  cancelamento é detectado ANTES de `classifyOutboundAxiosError` (que trata cancel como
  "incerto" e mandaria para a outbox): remove a bolha, snack "Envio cancelado", sem outbox e sem
  erro. Nota de voz e figurinha não criam job (config do pedido inalterada).
- **`.webm` decidido pelo MIME.** `isAudioFile`/`isVideoFile`: `video/*` nunca é áudio e
  `audio/*` nunca é vídeo; a extensão só vale com MIME vazio ou `application/octet-stream`.
  `uploadEmSegundoPlano = isVideoSend || /\.webm$/i` é o que mantém o caminho da nota de voz
  igual. Teste: `scripts/test-upload-progress.mjs` (na suíte).
- **Documento:** abrir/salvar têm estado próprio (`busyAction`), só o botão acionado mostra
  "Abrindo…"/"Salvando…".
- **Visualizador de mídia = galeria da conversa.** `hooks/mediaViewerGallery.js` monta UMA vez
  ao abrir (fotos e vídeos da thread com URL, sem `apagada_para_todos`, na ordem da thread;
  figurinha abre sozinha). `mediaViewer` continua sendo o item na tela (encaminhar, Esc, salvar,
  imprimir intactos); a galeria e a navegação viajam em `mediaViewer.gallery`. ←/→ e arrastar
  (só com zoom 1) navegam; clique dá zoom 2x no ponto; `role="dialog"` com foco preso e devolvido
  ao abridor; voltar do Android fecha só o visualizador. Fecha ao trocar de conversa. A classe
  raiz `wa-mediaViewerOverlay` NÃO pode mudar (o clique-fora do `SidebarCliente` depende dela).
  Clique só conta como "fundo" se o toque COMEÇOU dentro do visualizador (o clique do toque que
  abriu caía no fundo recém-montado e fechava na hora). `openMediaViewer` aceita também objeto
  `{src|url, name}` (foto do grupo abria com URL = objeto).
- **Busca de mensagens vira coluna no desktop.** O próprio painel decide (layout effect): com
  janela ≥1024px E pelo menos 440px de mensagens ao lado, ganha `--dock` (32% da coluna,
  320–400px) e o CSS dá `margin-right` a `.wa-messages`/`.wa-composerStack` via
  `.wa-shell:has(> .wa-msgSearchPanel--dock)`. Ancorado, escolher um resultado NÃO fecha o
  painel (`onSelectResult(msg, { docked })`). Medido: abrir/fechar no meio do histórico mantém
  a 1.ª mensagem visível (0px) — não precisa de código de âncora. Sem dock, é sobreposição que
  termina acima do composer (altura medida por RO), fecha ao escolher e lembra o termo.
  Refinar mantém os resultados anteriores esmaecidos (nunca esvazia); erro nunca mostra a
  mensagem crua do axios. ↑/↓ andam com o foco no campo, Enter abre (ou dispara a busca já).
- **Lista:** × no campo de busca; Esc com texto limpa SEM fechar a conversa, Esc vazio só tira o
  foco. Não lida = SÓ a hora azul (30/11: ponto e negrito saíram a pedido do Miguel; sem pílula —
  0c2dd6d37). Linha aberta tem `aria-current="true"`; nome acessível inclui "N mensagens
  não lidas". Desktop: no hover/foco do chevron a hora some e o chevron ocupa o lugar dela.
  `formatPhoneForDisplay` entende DDI 55; nome que é só telefone aparece formatado; grupo sem
  nome = "Grupo"; iniciais só com letras (ícone de pessoa no lugar de "#"/"(1").
- **Cabeçalho, modais e painéis** (`components/conversaHeaderPremium.css`, importado pelo
  `ConversaHeader`, carrega depois de conversa/polish/whatsapp.css; regras de cor atrás de
  `:not([data-zap-simple])` para não tocar o modo simples). Selo de estado com as MESMAS tintas da
  lista (tokens, ≥4.5:1 nos dois temas); avatar na cor do contato (`src/utils/avatarColor.js`,
  mesmo algoritmo/semente da lista, OKLCH `52% 0.12`); setor como chip na linha do selo no
  desktop (cabeçalho de uma linha, altura estável entre conversas); barra de ações com uma
  linguagem de cor (primária/neutra/vermelho só destrutivo) e ícones lucide em todas; no celular
  a identidade usa a largura toda e os botões não abreviam ("Transf."/"Encerr." acabaram).
- **Modais Transferir / Aguardar cliente / Aguardar pagamento:** `useDialogFocus` (foco inicial,
  Tab preso, foco devolvido a quem abriu; campo de texto só ganha foco com ponteiro fino) e Esc
  tratado em CAPTURA com preventDefault (Esc limpa a busca, depois fecha SÓ o modal — antes o
  Esc global fechava a conversa junto). `TransferirAtendimentoModal.jsx` (novo): esqueleto →
  lista | erro com "Tentar de novo" (acabou o "Nenhum atendente" durante o carregamento), lista
  em cache por empresa (5 min), responsável atual marcado e desabilitado, ↑/↓/Home/End/Enter,
  spinner só na linha clicada. Contrato igual: `onTransfer(id)` faz o POST e fecha.
- **Menus "Mais opções"** usam `useMenuKeyboard`: `menuitem` de verdade, foco no 1.º item uma vez
  por abertura, ↑/↓/Home/End, Esc e Tab fecham e devolvem o foco ao gatilho.
- **Avisos das ações** (assumir, encerrar, reabrir, transferir, puxar, aguardar, retomar): erro
  com `type: "error"` (antes saía azul de "info"), sucesso com `type: "success"`/snack. O cartão
  de aviso da conversa (`ChatCardToast`, classe `ds-toast--chat`) fica logo abaixo do cabeçalho e
  centrado na área da conversa — não cobre mais o nome/estado que anuncia; o `.ds-toast` global
  das outras páginas não mudou. Erro fica 6s.
- **Histórico (timeline):** dia + hora no fuso da empresa e rótulos certos (não mais
  "Sistema" + "Nota interna" para tudo). **Tags:** a etiqueta escolhida continua marcada sob o
  cursor, só a etiqueta em voo trava (pulso discreto), clique rápido na 2.ª não se perde.
  **Setor:** check no setor atual e confirmação de sucesso sem esperar o GET inteiro.
  **Conversa encerrada:** um só "Reabrir atendimento" e texto sem "encerrado por outro usuário".
- **Painel do contato:** observação em fonte normal (era monospace), barra de salvar colada ao
  fundo, excluir no fim; telefone formatado; nome só com número aparece vazio com "Adicionar
  nome" e salvar outros campos NÃO apaga o nome gravado (`nomeGravadoSemLetrasRef`); iniciais só
  de letras (sem letra → ícone de pessoa na cor do contato).
- **Aviso "WhatsApp desconectado" no RODAPÉ da coluna da lista (27/11/2026).** O status é lido
  depois da 1.ª pintura (400ms; 3,2s no celular); no topo o aviso chegava depois da lista e
  empurrava TODAS as conversas 49px para baixo, debaixo do cursor (clique na conversa errada).
  No rodapé só a área de rolagem encolhe. Era também a causa-raiz do "flake" documentado de
  `audit-local-mock › composer mantém teclado…` no desktop (o hover da linha se perdia com o
  salto e o chevron não recebia o clique) — agora passa de forma estável. Ícone lucide
  `TriangleAlert` no lugar do emoji ⚠️.
- **e2e atualizados (seletores velhos, não regressão):** `conversation-whatsapp-labels` usa
  `getByRole("menuitem", …)` (o "Mais opções" virou menu de verdade); `audit-local-mock` procura o
  diálogo `/^(Emojis|Figurinhas)$/` (o nome segue a aba desde 18/11) e "Criar figurinha" com
  `exact: true`.

### Revisão profunda + correções (27/11/2026)

Revisão adversarial de 20 agentes sobre o diff premium (92 achados confirmados, 1 refutado),
corrigidos em grupos de arquivos disjuntos e revisados de novo. Regras novas:

- **Foco:** `MessageMenu` lembra quem abriu (teclado → volta ao chevron; mouse → composer;
  toque → nada). `ConfirmDialog`, Tags, Dados da mensagem e Setor usam `useDialogFocus` (Tab
  preso, foco devolvido; `getReturnFocus`/`returnFocusRef` como alternativa; `campoDoComposer()`
  ignora o composer escondido pelo modo seleção). Diálogos empilhados: só o do TOPO prende o Tab.
  Menu de anexos aberto por teclado não devolve o foco ao "+" quando o item abriu um modal.
  Prévia de imagem: armadilha relê a raiz a cada uso e `.wa-composerStack` fica `inert`.
  Visualizador: atalhos globais (Ctrl/Meta + tecla, "?") param em captura (com preventDefault).
- **Toque:** fundo da folha da bolha, do ConfirmDialog e do menu de anexos fecha no `click` (não
  no pointerdown) — senão o clique caía no que estava por baixo (ex.: seta de voltar). Emoji no
  toque não foca o campo (não sobe o teclado); a posição do cursor é lembrada.
- **Emoji:** grade monta 64 e depois 32 por fatia ociosa; chunk pré-carregado no ocioso/hover;
  botões de emoji/figurinha são `button` (sem `role=listitem`).
- **Busca na conversa:** Esc passa pela cadeia `ESCAPE_PANEL_ORDER` (sem listener próprio na
  janela); a escolha mais recente vence (`selectSeqRef`); ↑/↓ não andam sobre resultados do termo
  anterior; dock exige `CSS.supports('selector(:has(*))')`; Histórico abre à esquerda do dock;
  datas "Hoje/Ontem/dia da semana"; recebidas assinadas com o nome do contato.
- **Cabeçalho:** identidade/meta com `overflow: clip` — o chip do setor NUNCA cobre a barra de
  ações (encolhe até ícone; em larguras estreitas some e o setor fica em ⋯ → Transferir setor);
  painel de setor ancorado ao chip; ConversaView passa `showToast` ao cabeçalho (sucesso vira
  snack); erro de Transferir/Aguardar aparece DENTRO do modal (o toast global ficava sob o blur);
  voltar durante o POST fecha o modal; data mínima de Aguardar no fuso da empresa
  (`src/atendimento/prazoDataMinima.js`, nunca UTC); modal Transferir ancorado no topo (não pula
  ao filtrar); seta do Encerrar e do Enviar com alvo ≥32–36px no toque.
- **Thread (visual):** hora/tiques flutuam no fim da última linha (float dentro de flow-root);
  foto/vídeo ≤640px limitados à largura da trilha (nada cortado à direita); cartões de
  documento/contato/localização/produto ≥4,5:1 no escuro; selo de hora sobre foto sem legenda
  `rgba(0,0,0,.55)`; snack do desktop ancorado ao topo real do composer (`anchor()` dentro de
  `@supports`); fallbacks de movimento reduzido com `!important`; Abrir/Salvar como ≥40px no
  toque; chips de velocidade do áudio em linha própria até 899px (só CSS — AudioWavePlayer
  intocado); iniciais SÓ com letras via `avatarInitials` (`src/utils/avatarColor.js`, '' → ícone
  de pessoa); nomes de remetente em grupo coloridos por pessoa (`color-mix(in oklch, …)`), sem
  dois-pontos.
- **Envio:** aviso `beforeunload` só enquanto algum upload ainda tem bytes a subir
  (`hasPendingUploadBytes()` em `uploadProgressStore`); Pix mostra "Chave Pix enviada" e ignora
  novo toque por 4s na mesma conversa; lote de documentos diz "Cancelar todos (N)".
- **Lista:** `listLoadFailed` mostra "Não foi possível carregar as conversas" + "Tentar novamente"
  (nunca "Nenhuma conversa encontrada"/carregando eterno); erros via
  `src/utils/friendlyApiError.js` (nunca `e.message` cru); bloquear/desbloquear com ConfirmDialog
  e só UMA das duas ações (`knownBlockState` local até o backend mandar `bloqueado`); "Limpar
  mensagens" em vermelho; ícones lucide no menu e nos indicadores da linha; número internacional
  salvo como nome não vira número BR; limpar a busca e redigitar o mesmo termo busca de novo;
  "Abrindo…" não some no hover de "Sem conversa"; filtro de atendente vira ícone ≤440px.
- **e2e:** `audit-local-mock` procura o emoji como `button`.

### Responder (citar) com mídia (29/11/2026)

Foto, vídeo, documento, áudio e figurinha levam a resposta aberta (`reply_meta` em JSON no
multipart de `POST /chats/:id/arquivo`). Regras:

- A citação vem de `useMediaReplyQuote` (refs), nunca do `replyTo` do closure: o áudio chega ao
  envio por callbacks criados quando a gravação começou. `lerCitacao()` no clique, antes de
  qualquer `await`; `consumirCitacao()` só quando a bolha nasce (recusa antes disso mantém a
  resposta aberta) e só fecha se a resposta ainda for a mesma.
- Áudio: quem consome é a **bolha antecipada** (`handleComposerAudioPlaceholder`); o envio recebe
  `opts.replyMeta` explícito. Placeholder descartado devolve a citação, se o campo está vazio e a
  conversa da tela ainda é a da citação: ela carrega `conversaId`, porque o descarte pode chegar
  segundos depois, já com os callbacks da conversa seguinte (seria citar outro cliente, 30/11).
- "Tentar novamente" usa a citação da bolha que falhou (`reuseTempId`), NUNCA a resposta aberta
  agora. A `mediaOutbox` guarda `replyMeta`: a bolha volta citando após F5 e o flush reenvia com ela.
- Lote: só o 1.º arquivo cita (bolha, POST, fila); o backend aplica a mesma regra.
- `preserveLocalReplyMeta` (merge de mídia): `reply_meta` vazio do servidor não apaga a citação, e
  a miniatura cortada em 500 caracteres pelo backend não substitui a local inteira.
- A prévia mostra `MediaReplyNote` ("Respondendo a …"): a barra de resposta fica atrás dela.
  `citacao_enviada: false` na resposta → aviso "Enviado sem a citação", sem erro na bolha.
- Regressão: `scripts/test-citacao-midia.mjs` e `e2e/responder-com-midia.spec.js` (A/B: 7 de 9
  falham no código anterior). **Deploy: backend antes do front** — front novo com backend antigo
  mostra a citação na bolha, mas ela não chega ao cliente.

### Restos cruzados — 2.ª rodada (28–29/11/2026)

- **Seta do cabeçalho:** `closeSelectedConversation({ preferHistoryBack })` chama
  `voltarAlemDasCamadas()` — sai da conversa num toque com qualquer camada registrada aberta
  (um só `history.go(-k)`); sem camada, `back()` simples. O Voltar do Android continua fechando
  só a camada.
- **Camadas com Voltar próprio:** o modal Encaminhar (`'forward'`), o menu "Como encerrar?"
  (`'encerrar'`) e o Enviar contato (`'shareContact'`) registram o seu `useMobileOverlayBack`.
  Escolher uma opção ou enviar consome a entrada (o Voltar seguinte sai da conversa, sem toque
  morto).
- **Foco que cai no `<body>` quando uma camada fecha:** `src/atendimento/devolverFocoSeSolto.js`
  (`devolverFocoSeSolto(() => [destinos…])`) — num rAF, SÓ com ponteiro fino e SÓ se o foco
  estiver solto; destinos resolvidos dentro do frame (o composer que reaparece no mesmo commit
  conta). Usado por busca (Esc/X), seleção (X/Esc/apagar), Encaminhar, Enviar contato e barra
  de ações (Encerrar/Reabrir → composer, nunca o botão novo). No toque não faz nada (subiria o
  teclado).
- **Menu com fundo transparente:** o handler de `touchstart`/`mousedown` do documento NÃO fecha o
  menu quando o alvo está dentro do próprio fundo — quem fecha é o `click` do fundo. Senão o fundo
  desmonta antes do clique e o toque cai no que está embaixo (a seta de voltar fechava a
  conversa; uma foto abria o visualizador). Vale para `.wa-attachBackdrop` e
  `.wa-atendToolbar-backdrop` (⋯ da barra de ações). O ⋯ do cabeçalho já estava protegido (o
  fundo fica dentro do `moreMenuWrapRef`).
- **Esc no Encaminhar aberto sobre a seleção** fecha só o modal (`closeForward`), como o X e o
  Voltar do celular; o foco volta ao botão que o abriu e o Esc seguinte sai da seleção.
  `buildEscapeEntries` usa `actions.closeForward` quando `forwardOpen` (sem ele, comportamento
  antigo). Regressão: `scripts/test-conversa-escape-order.mjs` cenário 7.
- **Erros nunca crus, também nos avisos globais:** `src/api/http.js` usa `apiServerMessage(err)`
  nos toasts de 403/5xx (texto de banco, stack ou HTML cai no texto padrão);
  `AtendimentoActions` usa `friendlyErrorMessage`/`apiServerMessage`/`isApiTimeoutError`/
  `isApiNetworkError` (sem helpers próprios; "a tela está sendo atualizada" só quando o refresh
  rodou de fato); `useGroupWhatsapp`, `conversaStore` (abrir), `useConversationThreadActions`,
  `SidebarCliente` e `formatForwardHttpError` idem. `friendlyApiError.textoLegivel`: 240
  caracteres para corpo cru, 600 para os campos `error`/`message` do JSON (mensagem real longa do
  backend passa), e stack trace (`\n\s+at\s`) é recusado.
- **Abrir conversa que falha no DESKTOP** mostra o cartão "Não foi possível abrir a conversa" +
  "Tentar novamente": o gate de `ConversaView` mostra o cartão quando `loadError && !loading` e
  não há mensagens (o store guarda a casca da conversa, então o ramo `!conversa` do corpo nunca
  disparava e aparecia "Sem mensagens salvas ainda"). Com mensagens em cache a thread segue
  legível.
- **ConfirmDialog em "Excluir contato" e "Sair do grupo"** (acabou `window.confirm` no
  atendimento). "Recarregar página" pergunta antes quando há upload com bytes a subir
  (`ChatListHeaderBar`; usa um patch temporário de `BeforeUnloadEvent.prototype` para não
  disparar o aviso nativo — TODO: one-shot `permitirProximaSaidaSemAviso()` no
  `uploadProgressStore`).
- **Textos do Encaminhar:** plurais de verdade ("1 de 10 selecionado", "Encaminhar para 1
  destino", "Encaminhado para 2 conversas"); destino que falhou é NOMEADO (nome salvo, senão
  telefone por `formatPhoneForDisplay` — nunca a máscara de digitação BR em número estrangeiro —,
  senão "contato sem nome"/"grupo sem nome"; `lid:` nunca conta como nome; nunca `#id`).
  `SidebarGrupo`: "1 participante".
- **Falha de envio de mídia = UMA linha acima do botão em TODOS os tipos**, inclusive áudio:
  `ConversaBubbleShell` calcula `audioRetryHint` (só com player) → `BubbleTypedContent` →
  `AudioMessage` (`retryHint`) → `MessageRetry variant="audio" hint`. Mensagem aceita pelo
  provedor continua com "Enviada — o WhatsApp não confirmou a entrega".
- **Separador de dia relativo:** `DaySeparator` usa `rotuloDiaRelativo` (Hoje / Ontem / dia da
  semana / dd/mm/aaaa, fuso da empresa); um timer compartilhado só roda com separador montado e
  vira o rótulo à meia-noite. A busca da conversa recebe `contactName` do cabeçalho (some em
  grupo).
- **Avatar sem letras = ícone de pessoa** também no visualizador de mídia e no mini-avatar do
  cartão de contato da lista (nunca "?").
- **Snack no desktop sem `anchor()`:** fallback em JS (só >640px) com a mesma conta do CSS
  (`bottom = altura da janela − topo do composer + 14px`); com suporte nativo nenhum estilo
  inline.
- **Hora no canto da bolha (A1-07):** a faixa vazia de 36px à direita acabou; no hover o chevron
  cobre o canto (o caret nunca encosta na hora/texto). Rótulo do atendente (pílula) no topo
  guarda 28px à direita só com mouse; cartão de link tem padding simétrico (inclusive em tela de
  toque 641–739px). **A2-02:** foto/vídeo entre 641–880px cabem na bolha
  (`container-type: inline-size` só ≥641px, onde a thread é sempre virtualizada).
- **Excluir contato no celular não deixa mais um Voltar morto (29/11/2026).** A exclusão limpava a
  conversa com `setSelectedId(null)` e a entrada que ela empilhou ao abrir sobrava no histórico.
  `consumirEntradaDaConversaFechada()` (`closeSelectedConversation.js`) a consome DEPOIS que as
  camadas (diálogo + painel) se assentam (`voltarQuandoAsCamadasAssentarem`) e só se não houver
  conversa aberta e a entrada atual ainda tiver a marca. Regras:
  - É chamada EXPLÍCITA, não um efeito que reage a `selectedId == null`: numa limpeza de sessão, um
    `history.back()` automático pode cancelar o redirecionamento para `/login`.
  - Abrir outra conversa com esse back ainda a caminho: `Atendimento.jsx` espera o popstate
    (`haVoltarEmVoo`/`depoisDoVoltarEmVoo`) para empilhar a entrada; o popstate do back nosso não
    fecha a conversa recém-aberta.
  - No `window` os ouvintes de `popstate` rodam na ORDEM DE REGISTRO, mesmo os de captura (medido no
    Chromium). O do hook só nasce com a 1.ª camada, depois do de `Atendimento`: nunca confie só em
    `e.__waOverlayIgnorado` ali; cheque também `haVoltarEmVoo()`.
  - O back da SETA do cabeçalho não conta em `ignorarPops` (o popstate dele tem de fechar a conversa);
    `setaEmVoo` diz que ele está a caminho, e a exclusão que responde nesse meio não dispara um segundo
    back (dois juntos passavam da lista e saíam do Atendimento).
- **Ordem dos efeitos em `Atendimento.jsx` é contrato (30/11/2026):** os pedidos de abertura
  (`openConversaId` e `?conversa=`) rodam ANTES do efeito que empilha a entrada da conversa. Ao
  contrário, com outra conversa já selecionada ao montar, o pedido ficava na entrada de BAIXO e voltar
  para ela reabria a conversa; numa recém-excluída, com tela de erro e a linha de volta na lista.
- **`voltar()` do hook recusa sem sessão (30/11/2026).** No 401 e no Sair, `zap_erp_auth` some antes
  do `location.href = "/login"`; um `history.back()` nosso nessa janela CANCELA a navegação e o
  atendente ficava no Atendimento vazio, deslogado. Acontecia com qualquer camada aberta no celular.
- **Excluir contato só limpa a tela se a excluída AINDA for a aberta (29/11/2026).** A exclusão
  demora; quem voltava à lista e abria outra conversa nesse tempo a via fechar sozinha (celular e
  computador). Vale para qualquer ação assíncrona que termine em `setSelectedId(null)`: compare o id.
- Regressão: `e2e/excluir-contato-voltar.spec.js`.
- **Conhecido, não corrigido:** depois de confirmar a exclusão, se ela falhar, o foco cai no
  `<body>` (o botão que o receberia está desabilitado). Sobra UM Voltar morto, com ou sem exclusão,
  quando uma notificação abre outra conversa por cima de uma já aberta (`MainLayout` faz `navigate`
  sem `replace`) ou depois de F5 com o painel do contato aberto (a entrada da camada fica sem dono).

## Follow-up Inteligente (01/12/2026)

- Tudo em `src/integracoes/followup/` (classes `fup-*`/`fupa-*`). A aba é lazy; fora dela só existe a `FollowupGlobalBridge`, e só para quem tem o módulo de orçamento.
- Horários sempre no fuso da **empresa** (`useCompanyTimezone`), inclusive o que se digita ao reprogramar (`deInputs`).
- A prévia da mensagem vem do servidor (`POST /followup/previa`): não existe segundo renderizador para divergir.
- Estado/motivo novo no backend precisa de texto em `followupFormat.js`; `scripts/test-followup.mjs` falha se faltar.
- Lista, thread, composer e scroll não participam. Backend: `docs/ai-handoff/45-FOLLOWUP-INTELIGENTE.md`.
