# Thread, mensagens e composer

> 2026-08-23 · `src/conversa/`. Segundo caminho quente. Duplicar mensagem, perder áudio ou quebrar scroll quase sempre nasce aqui.

## Store `conversaStore.js` (CONFIRMADO)

Estado: `selectedId`, `conversa`, `mensagens`, `tags`, loading/erro, `lockedBy`, cursores de histórico, atendimentos, typing, fila de append no composer, flag de preservar scroll.

Cache in-memory de mensagens: Map TTL ~20 min, teto ~48 conversas.

`carregarConversa`: abort + generation → shell da lista → `GET` chat (`limit` 16 no mobile / 100 no desktop) → `mapDedupeKey` → merge com otimistas → `hydrateOutboxBubblesForConversa` → `join_conversa` + `marcar_conversa_lida` → `clearUnread`. Sem `refresh()` extra após um GET de abertura bem-sucedido.

**Header (2026-09-03):** nome e foto vêm da row da lista (`fromChat` / `getDisplayName`) para não piscar quando o GET chega. Fallback para a conversa da API se a row não estiver no array atual.

**Refresh concorrente (corrigido em 2026-09-02):** `refresh` captura a geração da abertura e possui seu próprio AbortController. Um novo refresh cancela o anterior; trocar/fechar a seleção ou limpar a store cancela ambos os tipos de GET. Uma resposta ou erro antigo não pode alterar mensagens, metadados, cursores nem loading da geração atual. Refresh solicitado durante a abertura aguarda sua conclusão, e apenas o mais recente segue. Teste `scripts/test-conversa-refresh-races.mjs`: 11 cenários, incluindo A→B→A, fechamento/reabertura da UI, erros atrasados, reset, concorrência e preservação de bolha otimista.

Outras actions: `anexarMensagem` / `Imediata`, `reconciliarMensagem`, `patchMensagem`, remover, marcar temp erro / envio incerto / aguardando conexão, `applyPendingOutgoingWatchdog`, assumir/transferir/encerrar/reabrir/aguardar, `patchConversa` / `patchLock`.

**Envio por admin em conversa de outro (2026-09-09):** `podeEnviar` libera **apenas** `perfil/role === admin` quando há outro `atendente_id`. O admin não assume a conversa no otimista (`shouldAutoAssumirOnOutgoingSend` já ignora dono alheio). Backend: `assertPodeEnviarMensagem` reason `admin_envio_sem_assumir`. Supervisor/atendente continuam bloqueados.

**Auto-assumir no envio (CONFIRMADO 2026-09-02):** `applyOutgoingStatusOptimistic` em `ConversaView.jsx` assume na hora se a conversa está **Aberta** (sem outro dono). Falha do POST reverte. Detalhe da lista: `07-LISTA-DE-CONVERSAS.md`.

## UI

| Arquivo | Papel |
|---------|--------|
| `ConversaView.jsx` | shell: header, thread, composer, sidebar, send, watchdog, outbox, viewer |
| `ConversaThread.jsx` | day separators; escolhe virtual vs estático |
| `ConversaMessageVirtualList.jsx` | `@tanstack/react-virtual`, overscan ~12, `estimateSize` por tipo |
| `ThreadRow.jsx` | memo + `threadRowPropsAreEqual`; escolhe Bubble / nota interna / movimentação |
| `ConversaBubble.jsx` | fachada compatível; reexporta `bubble/ConversaBubbleShell.jsx` |
| `bubble/ConversaBubbleShell.jsx` | orquestra tipos, menu, gestos, retry e classes da bolha |
| `bubble/components/*` | texto, imagem, vídeo, sticker, documento, contato, localização, **enquete/poll**, áudio, status, menu, reações |
| `bubble/hooks/*` | menu, long press/swipe de mídia, retry de envio e playback de áudio |
| `bubble/utils/*` | classify, status, retry, location, sessão/duração de áudio |
| `ConversaComposer.jsx` | fachada compatível; reexporta `composer/ConversaComposerShell.jsx` |
| `composer/ConversaComposerShell.jsx` | coordena texto, modo nota, painéis e a interface pública do Composer |
| `composer/components/*` | footer, anexos/câmera, emojis, stickers, respostas salvas, reply bar e gravador |
| `composer/hooks/*` | draft, typing, respostas, anexos/câmera, autocorreção, pickers e gravação |
| `composer/utils/*` | funções puras de teclado, mídia gravada, chaves/contexto e comparação de props |
| `components/ConversaHeader.jsx` | clique em avatar+nome abre o perfil (`onOpenClienteSide`); foto ampliada só no painel |
| `SidebarCliente.jsx` | lazy; perfil estilo WhatsApp; **Ligar** abre `tel:` para conversar no telefone e, no Whapi, também dispara `POST /chats/:id/ligacao` (toque de atenção); UltraMSG só `tel:`; **Excluir contato** (admin) → `DELETE /chats/:id?apagar_cliente=1` remove conversa+mensagens+cliente; observação, vínculo, rename; clique fora fecha; clique na foto abre o lightbox |
| `composerDraftStore.js` | rascunho por conversa |

Virtualização: desktop sempre; mobile se `> 24` rows (`MOBILE_VIRTUALIZE_THRESHOLD`); senão lista estática. Medir mídia **durante** scroll de histórico não pode soltar a âncora do fundo.

**Texto longo sem espaço (CONFIRMADO 2026-09-02):** token/hash/URL esticava a bolha (`overflow-wrap: break-word` não reduz min-content). Bolha/texto/legenda usam `overflow-wrap: anywhere`. Texto + hora inline vai em `.wa-bubble-textBody`.

**Reação na foto (2026-09-16):** o chip `.wa-bubble-reaction` fica `bottom: -13px` na bolha. `overflow: hidden` em `.image-message` / vídeo+legenda cortava o emoji. O recorte da mídia ficou em `.wa-bubble-body` / `.wa-bubble-imgLink`; a bolha e a linha (`.wa-row--hasReaction` com `padding-bottom`) deixam o chip inteiro visível.

**Seta de opções na foto (2026-09-16):** em `.image-message` o caret `.wa-msgMenuBtn-caret` é 24×24 (texto continua 15×15) e o botão 56×38, com `z-index: 5` para ficar acima do horário overlay no canto. Mobile UX (`.wa-bubble--mobileUx`) segue sem setinha fixa (long press).

**Encaminhar mídia no mobile (CONFIRMADO no código, 2026-10-06):** no celular não há setinha. O long-press em foto/vídeo era cancelado pelo menu nativo (`pointercancel` / `contextmenu` de "salvar imagem"), e o toque abria o viewer sem ação de encaminhar. Agora o mesmo gesto abre o sheet (Encaminhar) e não o viewer; o viewer em tela cheia tem o botão Encaminhar, que entra no modo seleção já usado no desktop (`handleForwardAction`). A foto de perfil não leva mensagem de origem, então não mostra esse botão.

**Seleção de texto na bolha (CONFIRMADO 2026-09-14):** no desktop (`hover: hover` + `pointer: fine`, sem `.wa-bubble--mobileUx` e fora do `selectMode`) o texto/legenda/link da mensagem pode ser destacado com o mouse (arrastar, duplo clique, Ctrl+C), como no WhatsApp Web. O `selectstart` da bolha só chama `preventDefault` em `selectMode` ou `mobileMessageChrome` — no toque a seleção nativa continua bloqueada para o long-press do menu não abrir o highlight azul do iOS. Horário/ticks (`.wa-inlineMeta`) não entram na seleção.

**Selecionar uma mensagem com o mouse (CONFIRMADO 2026-09-14):** o círculo ao lado da bolha no hover é **reação**, não seleção. Para marcar aquela mensagem: (1) checkbox vazio `.wa-selectChk--hover` ao lado da bolha no desktop; (2) **Ctrl+clique** (Cmd no Mac) na linha; (3) menu ▾ → **Selecionar**. Isso chama `startSelect` e abre a barra `.wa-selectBar`. No modo seleção, clicar a linha/bolha alterna o checkbox. Mobile: long-press → Selecionar. O hover-checkbox não aparece em `pointer: coarse`.

**Cores da nota interna e do modal de atendentes (CONFIRMADO 2026-09-02):** a nota usava texto âmbar claro (`prefers-color-scheme: dark` sem guard de `data-theme`) em card beige — contraste baixo. Card/composer agora têm tokens `--note-*` opacos no próprio card; dark só com `[data-theme=dark]` ou `html:not([data-theme=light])`. Modal `AtendentesModal` (`atendentes.css`): avatares/busca/botão Adicionar no verde `--ds-accent` (sumiu o roxo `#7c3aed`); cargo/empty usam `--ds-text-secondary` / `#cbd5e1` no dark. CSS em `conversa.css` (`.wa-internalNote-*`, `.wa-footer--nota`, `.wa-notaBadge`) e `atendimento/atendentes.css`.

## Composer modularizado (CONFIRMADO 2026-08-27)

`ConversaComposer.jsx` permanece no mesmo path e export default, mas agora tem 1 linha e funciona apenas como fachada. A implementação saiu de um arquivo de 2.551 linhas, 24 `useState`, 27 `useEffect` e 36 `useRef` para módulos de domínio. `ConversaComposerShell.jsx` tem 730 linhas, 2 estados locais, 6 efeitos passivos e 2 layout effects; os demais estados/efeitos ficam nos hooks que possuem o respectivo ciclo de vida. A interface de 44 props com `ConversaView.jsx` e os métodos do ref (`focusInput`, `setText`, `appendText`, `getInputElement`, `isRecording`, `cancelRecording`, `closePanels`, `getText`) foram preservados.

Divisão atual:

- `useComposerDraft`: restaura e persiste o rascunho por `conversaId` **na hora** (sem debounce). Também grava em `pagehide`/`beforeunload` e no evento `zaperp:flush-composer-draft` (ErrorBoundary / falha de chunk), para o texto não sumir se a aba recarregar;
- `useTypingEmitter`: concentra o timer de 400 ms, deduplica `typing_start`/`typing_stop` por conversa e limpa timer/sessão no blur, troca e unmount;
- `useSavedReplies`: chama `GET /dashboard/respostas-salvas` apenas ao abrir o painel, com `contexto: "atendimento"`, cache por departamento e generation guard para resposta antiga;
- `useAttachmentPicker`: concentra refs/portal do menu e câmera; stream obtido depois de troca/fechamento é descartado e suas tracks são encerradas;
- `useEmojiPicker` e `useStickerPicker`: estado, fechamento externo, busca e recents; envio/formatos continuam delegados aos callbacks existentes. **Emoji picker (2026-09-16):** renderizado *dentro* de `.wa-composerStack` (mesmo padrão de `.wa-savedRepliesPanel`: `position:absolute; bottom:100%`). Não usa portal em `document.body` — o `position:fixed; left:16px` antigo desenhava o painel sobre a lista de conversas. Figurinhas ainda portalam para `body` (fora deste ajuste);
- `useComposerAutocorrect`: preferência, rastreamento e aplicação da autocorreção sem mudar as regras de texto;
- `useVoiceRecording`: `MediaRecorder`, chunks, duração, metadados, cancelamento e cleanup de stream/track. O envio FIFO e a bolha otimista continuam em `ConversaView.jsx` e não foram movidos;
- `ComposerFooter` e componentes visuais mantêm as classes existentes. Câmera, emojis, stickers e painel de respostas são lazy chunks carregados somente ao abrir. `conversa.css` não foi alterado nesta sessão.

Na abertura, o Composer não faz requisição HTTP direta. Respostas salvas continuam lazy e só carregam quando o usuário abre esse recurso. Anexos, stickers e áudio continuam entregando os mesmos `File`/metadados aos callbacks do `ConversaView`; portanto, `FormData`, endpoints, `client_temp_id`, ordem FIFO e payloads permanecem sob o código já existente da View.

Validação da sessão:

- `npm.cmd run test:composer`: passou (helpers, drafts separados, Enter/Shift+Enter, typing deduplicado, contratos de anexos e metadados de áudio);
- `npm.cmd run test:frontend:baseline`: 24/24 scripts Node; Playwright do atendimento 11 passaram e 1 cenário desktop-only foi ignorado no projeto mobile; reprodução de áudio 8/8;
- E2E específico do Composer: 6/6 cenários desktop/mobile para teclado/pickers/anexos, envio consecutivo e áudio. O áudio produziu duas bolhas, dois uploads, dois temp IDs únicos e concorrência máxima 1;
- `tsc --noEmit`: passou;
- build: passou, 8.577 módulos em 43,68 s; `ConversaView-DcEFtHeB.js` = 316,58 kB bruto / 92,94 kB gzip. Antes: 312,95 kB / 91,02 kB. O caminho inicial cresceu 3,63 kB bruto / 1,92 kB gzip por causa dos controladores e proteções adicionados. Os painéis raros saíram para chunks próprios: respostas 1,67/0,76 kB, stickers 1,83/0,85 kB, emojis 1,87/0,92 kB e câmera 1,94/0,87 kB (bruto/gzip). O cenário mobile de muitas mídias terminou com `gapFinal=0` e `ancoraDelta=0`;
- aviso de build preservado: URL CSS com aspa tipográfica (`background: url(“data:...`) gera warning de sintaxe; não foi corrigido porque `conversa.css` estava fora do escopo.

Limitações da validação: câmera e microfone foram exercitados com doubles determinísticos do navegador; permissões e codecs em aparelho físico, teclado iOS e Socket.IO real ainda exigem smoke manual antes do deploy.

## Bolha modularizada (CONFIRMADO 2026-08-27)

`ConversaBubble.jsx` permanece no mesmo path e export default, mas agora tem 1 linha e funciona apenas como fachada. A implementação saiu de um arquivo de 2.453 linhas, 20 `useState`, 16 `useEffect`, 3 `useLayoutEffect` e 22 `useRef` para módulos por tipo. `ConversaBubbleShell.jsx` orquestra classes, menu, gestos e o switch de tipo; o player de áudio ficou em `useAudioPlayback` + `AudioMessage`. A interface pública com `ThreadRow`/`ConversaView` (as mesmas ~38 props) foi preservada. `conversa.css` não foi alterado. `SwipeReplyTrack` continua no mesmo arquivo, com os mesmos limites (76 / 52 / 26 px).

Divisão atual:

- `classifyBubbleMessage`: identifica tipo, legenda, reply, encaminhado e flags de layout. **Não** usa `status` — pending→sent→delivered→read não remonta imagem/áudio;
- `resolveOutgoingTick`: ticks monotônicos; flag stale de offline não rebaixa tick já confirmado; grupo nunca fica azul (cap delivered no caminho numérico);
- `getRetryUiState`: botão "Tentar novamente" só em outbound com falha confirmada e `mensagem_id`; não dispara em pending/sent/delivered/read/`status_indefinido`/contato;
- Renderers: `TextMessage`, `ImageMessage` (fallback blob→servidor→proxy, herda `img.complete` na reconciliação otimista; clique no visualizador usa o `src` já carregado e o overlay cai proxy→URL direta com `referrerPolicy=no-referrer`), `VideoMessage`, `StickerMessage`, `DocumentMessage`, `ContactMessage`, `LocationMessage`, `AudioMessage`;
- `DocumentMessage` "Abrir"/"Salvar como…" (2026-09-11): API em outro host → o navegador **ignora** `<a download>`. `buildMediaOpenHref`/`buildMediaDownloadHref` acrescentam `?filename=<nome real>&disposition=inline|attachment` só em `/uploads` da API (`withUploadDownloadHints`); o backend devolve Content-Disposition com o nome real. URLs externas seguem pelo `/media/proxy` (que já recebia `filename`). `getMediaPlaybackUrl` (áudio/imagem/vídeo) **não** ganha parâmetros. Regressão: cenários 12–14 de `scripts/test-audio-playback-candidates.mjs`;
- `QuotedReply` + `MessageCaption`: citação no topo e legenda só quando o texto não é placeholder/nome de arquivo;
- `useMessageMenu` + `MessageMenu`: portal desktop e bottom sheet mobile; `visualViewport` para teclado;
- `useMessageGestures`: long press 480 ms / 14 px, skip do tap na mídia após o menu, swipe continua em `SwipeReplyTrack`;
- `useAudioPlayback`: um `<audio>` ativo via `audioSession`, `el.load()` ao trocar `src` em tempo real, refresh do token do `/media/proxy` no (re)load, waveform, velocidades 1×/1,5×/2×, stall watchdog, retry de fonte e pause no unmount. Cache LRU de duração (teto 1000) sobrevive a remount da mesma `msgKey`. **Invariante (2026-09-17):** todo reload+retomada de áudio SEMPRE toca no `canplay` (via efeito de `reloadNonce`), NUNCA `play()` logo após `load()`. No despause com `needsReloadBeforeResume=true` (buffer liberado no mobile / erro), o `toggle()` só abre a janela de autoplay e faz bump do `reloadNonce` — não recarrega/toca inline. `play()` antes do `canplay` + seek de retomada trava mudo ou para na metade (só F5 resolvia). **Vigias sem ponto cego (2026-10-02):** (a) o vigia de stall arma IMEDIATAMENTE ao anexar se o elemento já está faminto (`!paused && readyState < 3`) — `play`+`waiting` disparam na mesma task e o `waiting` chegava antes dos listeners (congelado em 0:00); (b) a recarga disparada pelo próprio vigia de stall também é coberta pela vigília de início (`solicitarInicioPlayback(false)`), que agora lê o estado do ELEMENTO no disparo (não o `playing` do React, obsoleto após `load()` — que pausa sem evento `pause`); (c) seek para trecho não bufferizado ganha UMA janela extra de 4s e depois entra no fluxo normal de recover (antes virava "noop" e nunca re-armava); (d) giveup pausa o elemento e sincroniza `playing=false` para o botão de retry aparecer coerente. Regressão: `test:audio-recovery`, `test:bubble`, `test:e2e:audio`.

Invariantes preservados: URLs autenticadas de mídia (`resolveBubbleMediaCandidates` / `getMediaPlaybackUrl` / `refreshProxyMediaToken`); retry não cria mensagem nova (reusa `id`/`tempId`); troca de conversa cai no cleanup do player (`pause` + limpa sessão se for o elemento atual).

Validação da sessão (CONFIRMADO 2026-08-27):

- `npm.cmd run test:bubble`: passou (tipos, temporária, ticks monotônicos, retry, reply, gestos, duração/sessão de áudio, fachada);
- `npm.cmd run test:node`: 25/25 scripts (baseline anterior 24/24 + bubble);
- `tsc --noEmit`: passou;
- build: `ConversaView` 322,58 kB bruto / 94,89 kB gzip (antes 317,00 / 93,03). CSS da conversa inalterado (286,89 / 47,21). O split de módulos aumentou ~5,58 kB / 1,86 kB gzip por wrappers; não houve extração de chunks lazy da bolha (tudo no caminho da thread);
- Playwright mock: 11 passaram e 1 cenário desktop-only foi ignorado no projeto mobile; reprodução de áudio 8/8 (play, fallback de fonte no mesmo clique, indisponível + retry, pause/resume).

Limitações: smoke visual de long press/swipe, teclado iOS e áudio em aparelho físico continuam **PENDENTE DE VALIDAÇÃO** no browser real.

**Correções de status, teclado e mídia em 2026-09-02:** removida a segunda varredura de status por janela de 60 segundos; o patch usa identidade exata com guarda de conversa. Fechar o teclado preserva a intenção anterior de acompanhar o final ou ler o histórico. Mídia local com falha/incerteza exibe aviso de perda da cópia ao recarregar/fechar a página; a outbox de texto permanece e arquivos não ganharam persistência. Testes Node e navegador controlado passaram; teclado em celular físico continua pendente. Detalhes em `../audits/correcoes-busca-teclado-status-midia-2026-09-02.md`.

## ConversaView modularizado — etapa 1 (CONFIRMADO 2026-08-27)

`ConversaView.jsx` continua no mesmo path/export, mas está sendo reduzido a coordenador extraindo features auto-contidas para hooks (mesmo padrão já existente de `useForwardFlow`, `useMediaViewer`, `useShareContact`, `useShareLocation`, `usePixConfig`, `useConversaParticipantes`). Nesta etapa saíram três features **sem alterar comportamento, endpoints ou payloads**:

- `hooks/useConversationTags.js` — painel de tags: `listarTags` só ao abrir o painel, update otimista via `setTags` (conversaStore) + `chatsStore.adicionarTag/removerTag`, rollback em erro, 409 tratado como sucesso silencioso;
- `hooks/useConversationDepartments.js` — "transferir setor": `GET /dashboard/departamentos` ao abrir, `PUT /chats/:id/departamento` com `{ departamento_id }` ou `{ remover_setor: true }`, `refresh({ silent: true })` e `setorAtual` derivado;
- `hooks/useAddToGroup.js` — adicionar contato a grupo: grupos vêm do cache do `chatsStore` (ou `fetchChats`), `POST /chats/:grupoId/participantes` (rota real no backend Whapi);
- `SidebarGrupo.jsx` + `hooks/useGroupWhatsapp.js` + `groupWhatsappService.js` — perfil de grupo estilo WhatsApp: nomes dos participantes (cadastro + `getContact`), admins, convite, settings, foto, sair, pedidos de entrada;
- `utils/conversaAccessHelpers.js` — `normalizeDepartamentoIdForAccess` + `getUserDepartamentoIdSet` (puros), usados em `podeEnviar`/auto-assumir.

**Regra crítica que futuras IAs não podem quebrar:** o handler global `onEscape` fecha os painéis na ordem `mediaViewer → pendingFile → shareContact → shareLocation → pix → msgInfo → transferirSetor → produtos → clienteSide → timeline → tags → forward/select → edit → reply → messageSearch → fechar conversa`. Cada hook de painel **deve expor o estado `open` e seu setter/closer** (ex.: `showTransferirSetor`/`setShowTransferirSetor`, `tagsOpen`/`setTagsOpen`) para o `onEscape` continuar referenciando-os. Ao extrair novas features de painel, mantenha essa ordem e as mesmas dependências do `useCallback` do `onEscape`.

Métricas: `ConversaView.jsx` 4840 → 4623 linhas, `useState` 49 → 38, `useCallback` 102 → 92. Node 25/25, `tsc --noEmit` e build verdes. Chunk `ConversaView` 322,59 → 323,69 kB bruto (gzip 94,91 → 95,32) — leve aumento por wrappers de módulo; ganho é de manutenção/isolamento, **não** de bundle. Envio, upload, scroll, reconciliação e virtualização **não** foram tocados nesta etapa.

## ConversaView modularizado — etapa 2 (CONFIRMADO 2026-08-27)

Mais features auto-contidas saíram para hooks/componente, **sem tocar** em envio, upload FIFO, outbox/watchdog, reconciliação, ACK/dedupe, `conversaStore`, `socket.js`, `conversaOutboundMediaMerge.js`, virtualização, scroll/âncoras nem `conversa.css`:

- `hooks/useConversationCall.js` — toque WhatsApp via `registrarLigacao(conversaId, dur)` (1–30s, default 15). O perfil passa `{ deviceCallOpened }` quando já abriu `tel:`; falha Whapi vira aviso, não bloqueia a ligação no telefone. 403 = "Acesso restrito". `setCallModalOpen` existe (modal opcional);
- `hooks/useConversationSearch.js` — painel de busca de mensagens: `messageSearchOpen` + seleção de resultado (pagina via `loadMore` respeitando `hasMore`/`loadingMore`, **aborta se a conversa mudar** para não posicionar a conversa nova em resultado antigo). `scrollToMsg` é **injetado** (não altera a lógica de scroll). Expõe `openMessageSearch`/`closeMessageSearch` estáveis. **Clique no resultado (2026-10-19):** `armThreadJump` segura o snap ao fim e `prepareLoadOlder` grava a âncora antes de cada página. O salto final é instantâneo (`behavior: "auto"`) e permanece na mensagem. Sem isso a vista ia até o resultado e voltava ao final (ou ao início, no prepend sem âncora);
- `hooks/useConversationTimeline.js` + `components/ConversaTimelinePanel.jsx` — histórico do atendimento: estado de abertura + `carregarAtendimentos(conversaId)` ao abrir; UI (markup/CSS idênticos) fora do coordenador. Dados seguem no `conversaStore`;
- `hooks/useConversationParticipants.js` — envolve `useConversaParticipantes` (dados/reload) + estado do modal de atendentes + `handleOpenAdicionarAtendente`. Precisa rodar cedo pois `atendentesParticipantes` alimenta `podeEnviar` (co-atendente também envia); por isso deriva `conversaId = conversa?.id`. **Removido código morto** do fluxo antigo "adicionar atendente" (estados `showAdicionarAtendente`, `atendentesDisponiveis`, `atendenteSearch`, `atendentesLoading`, `adicionarAtendenteLoadingId`, o memo `atendentesDisponiveisFiltrados` e `handleAdicionarAtendente`) — não eram referenciados no JSX (a UI real é o `AtendentesModal`);
- `hooks/useConversationToast.js` — `toast`/`setToast`/`showToast` com auto-dismiss de 3500ms via `useStableTimeout`. Casos silenciosos, 409 e rollbacks continuam nos chamadores;
- `utils/conversationEscapeOrder.js` — **fonte única da ordem do `onEscape`** (`ESCAPE_PANEL_ORDER` + `buildEscapeEntries` + `runFirstActiveEscape`). O coordenador só mantém os dois passos imperativos do Composer (cancelar gravação, `closePanels()`) antes da cadeia. Coberto por `scripts/test-conversa-escape-order.mjs`.

**Reply/forward:** forward já vive em `useForwardFlow`. O estado de **reply** (`replyTo`) foi **mantido inline** de propósito: é lido dentro de `handleEnviar` (caminho de envio protegido) e usa `focusMessageInput` do composer; extraí-lo daria ganho mínimo e adicionaria indireção sobre a zona de envio. Documentado como pendência de baixa prioridade.

**Re-render corrigido (evidência):** `ConversaHeader` é `memo`, mas recebia `onOpenMessageSearch={() => setMessageSearchOpen(true)}` (arrow inline) → quebrava o memo **a cada render** do coordenador. Agora usa `openMessageSearch` estável (idem `closeMessageSearch` no `ConversaMessageSearchPanel`). Melhora comprovável por construção (identidade estável → memo volta a funcionar), sem medir runtime.

**View-models (Header/Thread/Composer):** o agrupamento completo de props em objetos `model`/`actions` foi **adiado deliberadamente**. Para componentes `memo`, passar primitivos/callbacks estáveis individuais já é o cenário memo-ótimo; trocar por objetos exige `useMemo` perfeito e reescrever ~30 referências internas do Header (risco de regressão visual num componente crítico mobile) para ganho **organizacional**, não de render. Recomendado como etapa dedicada com instrumentação de render.

Métricas etapa 2: `ConversaView.jsx` 4623 → 4456 linhas, `useState` 38 → 26, `useMemo` 30, `useCallback` 92 → 84, imports 65. Node **26/26** (inclui `test-conversa-escape-order`), `tsc --noEmit` e build verdes. Chunk `ConversaView` 323,69 → 325,71 kB bruto (gzip 95,32 → 95,83) — leve aumento por wrappers; ganho é isolamento/testabilidade. e2e mock: 10 passaram + 1 flaky **de navegação** (`page.goto timeout`, teste "sem saltos tardios" mobile) que passa 3/3 isolado — mesmo flaky já registrado, **sem relação** com as extrações; scroll/tolerâncias **não** alterados.

> Nota operacional: o webServer do e2e usa `reuseExistingServer: true` com `npm run dev`. Se sobrar um `vite dev` antigo na porta 5173 (iniciado sem `VITE_API_URL=http://localhost:5000`), o Playwright **reutiliza** esse servidor e a suíte trava no login apontando pra API de produção (11/12 falham). Encerre o processo da 5173 antes de rodar o mock.

## ConversaView modularizado — etapa 3 (CONFIRMADO 2026-08-27)

Redução estrutural para o coordenador ficar **abaixo de 3000 linhas** (4456 → **2903**). Algoritmos de envio/FIFO/watchdog/outbox/scroll **não foram reescritos** — só mudaram de arquivo.

- `utils/buildMensagensComSeparadores.js` — montagem da lista virtual (dias, remetente em grupo, reações inbound, bundle foto+legenda); cache WeakMap preservado;
- `hooks/useConversationHeaderIdentity.js` — nome/avatar/badge/instância WhatsApp/`fromChat` (sticky da lista);
- `hooks/useConversationSelection.js` — pins/stars/seleção (âncora de scroll da barra sticky **inalterada**);
- `hooks/useConversationReactions.js` — reagir/remover reação;
- `hooks/useConversationThreadActions.js` — CTAs assumir/reabrir/histórico antigo/marcar lida (modo simples). Sucesso de assumir **não** dispara toast (o badge já confirma; no mobile o aviso cobria o header);

**Toasts de assumir/encerrar (CONFIRMADO 2026-09-02):** `AtendimentoActions` não mostra toast de sucesso ao assumir nem ao encerrar. Erros continuam. O estado aparece no badge / painel de encerrado.
- `hooks/usePendingOutgoingLifecycle.js` — tick do watchdog + flush da outbox (mesmo intervalo, mesmos payloads);
- `hooks/useConversationOutboundMedia.js` — `handleEnviarArquivo`, lotes fototeca/documentos, sticker, preview confirm (FIFO de áudio **idêntico**; import dinâmico do crop aponta para `../utils/imageCropExport.js`). `handleIncomingFiles` é a entrada única de arquivos (seletor Documentos + drop);
- `hooks/useConversationFileDrop.js` + `utils/fileDrop.js` — arrastar arquivos no `.wa-shell`. Overlay é só visual (`pointer-events: none`); não abre com texto/HTML interno; ignora pastas; `dragend` no `window` limpa sessão presa. Um arquivo → preview; vários → mesmo lote de Documentos (`MAX_DOCUMENTOS_LOTE_ENVIO`). Teste: `scripts/test-file-drop.mjs`;
- `components/ConversaViewOverlays.jsx` + `ConversaDropOverlay` / `ConversaSetorPanel` / `ConversaTagsPanel` — JSX de painéis/modais fora do coordenador. Timeline permanece entre header e mensagens (fluxo de layout). Overlay de drop fica no shell (z-index 110, acima do preview de envio, abaixo do lightbox);

**Contratos:** `onEscape` continua em `conversationEscapeOrder.js`. Scroll/`useAutoScroll`/âncoras continuam no coordenador. `handleEnviar` (texto) permanece inline porque lê `replyTo` e a fila de texto.

Métricas etapa 3: linhas 4456 → **2903**, `useState` 26 → **13**. Node 26/26, `tsc --noEmit` e build verdes. Chunk `ConversaView` 325,71 → **335,44 kB** (gzip 95,83 → **98,20**) — aumento por wrappers; organização, não velocidade.

**Correção 2026-08-27:** `canReabrir` voltou ao import de `permissions` em `ConversaView.jsx`. Sem isso o ErrorBoundary (“Algo deu errado”) disparava ao abrir qualquer conversa (e2e mock 11 falhas). O hook `useConversationThreadActions` já importava; o coordenador também usa `canReabrir` em `conversaElegivelAutoReabrir`.

Abertura da conversa (CONFIRMADO 2026-08-24): máscara `.wa-messages--opening` fica até o snap assentar (`onOpenSnapReady` no `useAutoScroll`, ~6 frames no desktop / 1 rAF no mobile). Não tirar a máscara no mesmo layout em que `loading` vira false — isso pintava o thread no topo e depois “puxava” ao fim. Foto/nome do header preferem a row da lista (`fromChat`) para não trocar URL no GET. `zapMsgsInitialPassRef` reseta no render da troca. Bolha nova anima só com `.zap-message-enter` — nunca `animation` em todo `.wa-bubble` (ao sair da máscara isso reanimava o thread inteiro). `snapIfStickBottom` não corre enquanto a máscara está ativa.

Painel **Dados do contato** (`SidebarCliente`, 2026-09-07): clicar no bloco identidade do cabeçalho (avatar + nome) abre o perfil, como no WhatsApp Web — não amplia a foto. A foto grande do painel é que abre o lightbox (`openMediaViewer` + `pickLoadedMediaSrcFromEvent`). O nome no topo do painel é um campo editável (rótulo “Nome do contato”, lápis, dica “Clique para editar o nome”). Enter ou sair do campo salva; Esc restaura. Salvar nome faz `PUT /chats/:id/nome-contato` (grava `conversas.nome_contato_cache` + `clientes.nome`) e aplica na hora via `renameChatContact` (lista) + `patchConversa` (header). Quem não assumiu a conversa vê o nome somente leitura e o lápis avisa para assumir. Clique fora fecha: backdrop `.wa-floatingSheet-backdrop--cliente` no desktop + listener no `document` (ignora cabeçalho e lightbox); no mobile o overlay já existia. Esc também fecha (`ConversaView`).

## Otimizações da thread 2026-09-29 (ver 12-PERFORMANCE.md)

- `ConversaMessageVirtualList`: `getItemKey`/`estimateSize` estáveis via `useCallback` (inline invalidava o memo de medidas do virtualizador a cada render); listener de scroll sem `onVirtualContentResize` nas deps e cleanup flusha margem/resize pendente.
- `jumpToReply`/`handleForwardAdvance` leem `mensagens` via `useConversaStore.getState()` — correção de bug: `threadRowPropsAreEqual` não compara callbacks, então bolhas antigas guardavam a lista desatualizada e o salto para a mensagem respondida falhava após `loadMore`.
- Typing/presença no coordenador viraram seletores primitivos (`typingKey` string; `contactPresenceFmt` com igualdade por valor) — `typing_start`/`presenca_contato` não re-renderizam mais o `ConversaViewBody`.
- `composerPropsAreEqual` agora compara `showScrollToRecent` (o botão "ir para recentes" não atualizava sozinho).
- `useAttachmentPicker` lê `onBeforeOpenCamera` por ref (a arrow inline do Shell quebrava o memo do `AttachmentMenu` a cada tecla).
- `statusBadge` devolve constantes cacheadas por variante; `whatsappLabelsContext` memoizado; `ConversaViewOverlays` é `memo`; `CatalogPickerModal` lazy.
- Blobs de mídia otimista: revoke no evict/TTL do cache de 48 conversas e no `clearConversaSessionCaches` — nunca da conversa aberta (`revokeBlobsFromEvictedCacheEntry`). O reconcile NÃO revoga (anti-flicker da imagem depende do blob).

## Envio otimista (CONFIRMADO)

1. `buildOptimisticOutgoingMessage` (`conversaOptimisticMessage.js`) → `tempId` / `client_temp_id`, `direcao: "out"`, blob URL se mídia.
2. `anexarMensagemImediata` (`flushSync` quando possível).
3. `bumpChatListWithOptimisticMessage`.
4. HTTP texto/arquivo → `reconciliarMensagem(tempId, realMsg)`.
5. Merge outbound: `conversaOutboundMediaMerge.js` (UPSERT por temp / wa / id / fingerprint). Áudios distintos **não** colapsam.

Não substitua isso por “espera o POST e só então pinta a bolha”.

**Glitch de ~1s no envio (CONFIRMADO 2026-09-14):** a bolha otimista usava `Date.now()` como `criado_em`. Em envios seguidos no mesmo minuto o relógio local fica alguns ms atrás do timestamp que o servidor já gravou nas bolhas anteriores — o sort por `criado_em` enfiava a mensagem nova no meio (ex.: “I” entre “Calma” e “Oi”) e o nome do contato/conversa podia aparecer no lugar do atendente até o HTTP/socket reconciliar. Correção: `resolveOptimisticCriadoEm` ancora depois da última mensagem da thread; no mesmo segundo a bolha `temp` sem id/wa vai ao fim; `pickOptimisticUsuarioNome` não reutiliza o título do chat; a bolha não pinta `usuario_nome` igual ao `peerName`. Testes: `scripts/test-optimistic-send-glitch.mjs` + cenário 12 de `test-sequential-messages.mjs`.

## Watchdog — `pendingMessageWatchdog.js`

- Soft ~45s → `envio_demorado`
- Hard ~180s → `status_indefinido` + refresh
- Tick ~15s em `ConversaView` → `applyPendingOutgoingWatchdog`
- Não age se `aguardando_conexao`

## Outbox offline — `offlineOutbox.js`

- Key `zap:outbox:text:v1`
- **Só texto**; preserva `tempId` para o backend deduplicar
- `enqueueOutboxText` → `flushOutbox` on `online`
- Hydrate no load da conversa (bolha sobrevive a F5)
- Status visual: `aguardando_conexao`

## Mídia

Composer, `PendingMediaPreview`, `ImageSendPreviewMobile` (editor unificado no envio de foto, **desktop e mobile**). Áudios em fila FIFO no `ConversaView`. **Drop de arquivos (CONFIRMADO 2026-09-17):** `useConversationFileDrop` no `.wa-shell` (não na lista de mensagens). Overlay `.wa-dropOverlay` permanece montado, some com `visibility`/`opacity` e `pointer-events: none` — não captura `dragleave` das bolhas (flicker antigo). Só reage a `dataTransfer.types` com `Files`. Viewer: `MediaViewerOverlay` — em fotos/figurinhas (e arquivos-imagem) há zoom no lightbox: roda do mouse (frente = ampliar), arrastar para pan quando ampliado, duplo clique (1× ↔ 2,5×), pinch no touch; badge de %; reset ao trocar URL. Vídeo/PDF sem zoom. Mic: `media/micStreamService.js` + `audioRecordingLifecycle.js` (stop idempotente). Drop fica desligado enquanto o lightbox está aberto.

**Salvar mídia — "Salvar como…" (CONFIRMADO 2026-10-20):** o menu nativo do navegador **não
alcança** a mídia da bolha e isso é de propósito: `.wa-bubble-img` tem `pointer-events: none` (o
toque precisa cair no `<button>` pai), `.wa-messages .wa-bubble *` tem `-webkit-touch-callout: none`
(long-press abre o menu do app, não o do iOS) e `.wa-mediaViewer-img--zoomable` também desliga
`pointer-events` (zoom/pan no stage). Logo, **a ação explícita é a única forma de baixar** — antes
desta data só documento tinha download e foto/vídeo/áudio/figurinha não tinham nenhuma. Agora:
item "Salvar como…" no `MessageMenu` (gate `podeBaixarMidiaDaMensagem`, alimentado pela
classificação canônica da bolha) e botão no `MediaViewerOverlay` (`.wa-mediaViewer-download`,
`handleMediaViewerDownload` no `useMediaViewer`). O caminho está em `conversa/mediaDownload.js`:
binário com header `Authorization` (nunca token na URL) → `reprocessar-midia` quando o link do
provedor expirou → gravação. **iOS:** `<a download>` com `blob:` não grava nada no Safari do
iPhone/iPad, então lá vai pela folha nativa (`navigator.share` com `files`); `AbortError` = usuário
fechou a folha e **não** é erro. Nome do arquivo em `conversa/mediaSaveName.js` (módulo puro):
nome real do cliente ganha a extensão que falta, e sem nome real gera
`IMG-/VID-/AUD-/STK-AAAAMMDD-HHMMSS.ext`; Content-Type que contradiz o `tipo` da mensagem é
descartado (o `/media/proxy` já anunciou vídeo sem extensão como `audio/mp4`). `DocumentMessage`
usa o mesmo gravador. Regressão: `scripts/test-media-download.mjs` + e2e `mídia recebida pode ser
salva pelo menu e pelo visualizador`. Backend correlato: `backend/docs/ai-handoff/35-AUDITORIA-MIDIA-SALVAR-COMO.md`.

**Editor de foto no envio / print (CONFIRMADO 2026-09-14):** ao colar um print ou anexar JPG/PNG/WebP, `PendingMediaPreview` abre o editor (`ImageSendPreviewMobile`) também no desktop — não só em `headerCompact`. Ferramentas: **Cortar** (quadro `react-image-crop`), **Editar** (caneta com cores), **Filtro** (Vívido/Quente/Frio/P&B/Contraste/Suave), girar 90°, redefinir e enviar original. Exporta em `exportEditedImageFile` (`imageCropExport.js`) a partir do blob já girado (`imageSrc`), com filtro + traços + recorte. GIF/SVG continuam sem editor (`isEditableImageForSend`). Vídeo/arquivo seguem o preview estático. Teste: `scripts/test-image-send-edit.mjs`.

Tipos de bolha (CONFIRMADO 2026-08-27): texto, imagem, vídeo, áudio/ptt/voice, documento, sticker, location, vcard/contato, call, **poll/enquete** (`PollMessage`; meta em `reply_meta.poll`). Renderers em `bubble/components/*`; classificação em `classifyBubbleMessage`. **Nota interna** e movimentação interna continuam em `ThreadRow.jsx` (não passam pela Bubble). Player de áudio: `useAudioPlayback` (`el.load()` ao trocar src; um elemento ativo; pause no unmount). Status visual: `resolveOutgoingTick`. Retry de envio: `getRetryUiState` — reusa o `id` existente, não cria bolha nova.

## IDs e dedupe (invariantes)

Preferência: `whatsapp_id` → `id` → `tempId` → synthetic. Drop se `conversa_id` ≠ conversa aberta. Direção: normalizar `fromMe` / `from_me` / `isFromMe` → `direcao` in/out.

HTTP: `conversa/conversaService.js` (superfície grande: mensagens, PIX, encaminhar, arquivo, reação, assumir/encerrar/transferir, atendentes, notas, localização, **enquete**, **editar mensagem**).

## Enquete / Poll (CONFIRMADO 2026-09-08)

Canal Whapi: `POST /chats/:id/enquete` (`title`, `options` ≥2, `count` 1=única / 0=múltipla). UltraMSG → 501. Menu Anexos → **Enquete** → `SendPollModal` (`useSendPoll`). Bolha `tipo: 'poll'` com `reply_meta.poll` (não conta como citação no `hasReply`).

**Voto (live):** Whapi manda `votes: [{ id: '<sha256-base64>' }]`; o backend (`extractPollVote` + `enrichNormalizedPollVote`) resolve para o texto da opção e grava inbound de texto — **nunca persiste o hash cru**. A bolha da enquete atualiza em tempo real (`reply_meta.poll.last_vote` / `results`) via `mensagem_editada` com `editada:false` + `reply_meta` (socket em `socket.js`). Sem UI de votar no CRM. Front: `finalizeMensagensList` mascara hash residual, colapsa ecos `(voto na enquete)` e força dedupe por mesmo `id`/`whatsapp_id` (evita warning React de key duplicada).

**Edição do cliente (inbound, 2026-09-08):** webhook Whapi (`edited:true`, `type:edit` mobile, ou `action.type:edit`) → `applyWhapiEditedMessage` atualiza a linha por `whatsapp_id` e emite `mensagem_editada`. Front (`socket.js`): se a conversa estiver aberta, `patchMensagem` troca o texto e marca `Editada` sem reordenar/scroll. Lista: `ultima_mensagem` quando a bolha editada for a última.

**Presença do contato (Whapi, 2026-09-08):** socket `presenca_contato` → `conversaStore.contactPresence` (live). Hydrate HTTP `GET /chats/:id/presenca` fica **desligado por padrão** (`VITE_WHAPI_PRESENCE_HTTP=1` para religar) — evita 502 no console enquanto o backend antigo ainda devolve 502. Backend novo: soft-fail **200** (`status:null`, `pending:true`) quando a Whapi falha.

**Edição inbound do cliente:** webhook Whapi `edited:true` (ou `action.type=edit` + `action.target`) atualiza a linha e emite `mensagem_editada` via `emitirEventoEmpresaConversa` (não só room `conversa_*`).

## Edição de mensagem (CONFIRMADO 2026-09-07)

Backend: `PATCH /chats/:conversaId/mensagens/:mensagemId` com `{ texto }` (aliases `conteudo`/`caption`/`legenda`). Não envia arquivo; mídia só troca a legenda. Janela WhatsApp 15 min. UltraMSG responde 422 — o menu **não** mostra "Editar" se `conversa.whatsapp_instance_provider !== "whapi"` (exceto nota interna, só local).

- `canEditMessage` em `bubble/utils/bubbleClassify.js` (espelha autor de `canDeleteMessageForEveryone`; só o autor; tipos texto/imagem/vídeo/arquivo; nota `internal_note` ignora provider e `whatsapp_id`).
- Menu: item **Editar** acima de Apagar (`MessageMenu.jsx`, bottom sheet mobile incluso). `onAction("edit")` → `ConversaView` modo edição.
- Composer: barra tipo reply ("Editando mensagem" + X). Enter/check faz PATCH, não POST. Esc cancela (`edit` na cadeia do `onEscape`, antes de `reply`). Otimista: `patchMensagem` na mesma bolha (`preserveOrder`); falha reverte texto e toast. Sem `tempId` novo, sem outbox.
- Socket `mensagem_editada`: `shouldIgnoreByCompany`; `patchMensagem` com `texto`/`editada`/`editado`/`editada_em` se a conversa está aberta; `chatsStore.setUltimaMensagem` se vier `ultima_mensagem`. Não remove, não reordena, não mexe no scroll.
- Badge **Editada** perto do horário (`editado === true` ou alias `editada`; `undefined` = não editada). `threadRowCompare` compara o alias.
- `company_id` nunca no body. Fechar a thread não encerra o atendimento.

Hotkeys: `hooks/useGlobalHotkeys.js`. Encaminhar/contato/local/enquete: hooks `useForwardFlow`, `useShareContact`, `useShareLocation`, `useSendPoll`.

## Auditoria estática de 2026-09-09

messageRowVisualSignature agora inclui reply_meta.poll serializado quando houver enquete. O evento mensagem_editada pode atualizar results/last_vote com editada:false e sem alterar texto/status/editada_em; comparar apenas a citação fazia ThreadRow ignorar a atualização visual da enquete.

useAutoScroll, visualViewport, envio otimista e barras sticky foram preservados. Permanecem pendentes a validação visual da transição da pinBar e a recuperação de nota interna em erro/socket indisponível. A análise não equivale a homologação em navegador ou celular; nenhum teste foi executado nesta auditoria. Evidências, limites e roteiros no [relatório de certificação](C:/Users/Miguel/Documents/whatsapp-plataforma/frontend/docs/audits/certificacao-atendimento-2026-09-09.md).

## Auditoria de reprodução de áudio/mídia recebida (2026-10-05)

Sintoma investigado: play sem som / áudio parando no meio / não chegando ao fim, resolvido só com F5.
Causas-raiz encontradas e corrigidas (frontend + backend):

1. **Troca de `src` no meio da reprodução.** O backend emite `nova_mensagem` DUAS vezes para mídia
   recebida (URL do provedor → `/uploads` após a cópia; `/uploads` → `/media/r2` após o espelho R2).
   O reset do `useAudioPlayback` trocava o src incondicionalmente e a reprodução parava. Agora existe
   `playList` (lista EM USO) + `pendingListRef`: lista nova durante a reprodução fica pendente e é
   adotada na pausa/fim — ou imediatamente pelas recuperações de stall/erro/tentar-de-novo, onde a
   URL nova é o melhor candidato (`adoptPendingSourceList`).
2. **Armadilha do R2 (empresa com R2 ligado).** `isLocalUploadMediaMessage` só aceitava `/uploads/` —
   o `preserveLocalMediaFields` REJEITAVA a URL `/media/r2/` do espelhamento e a store ficava presa
   num `/uploads` purgado ~5 min depois (404; "tentar de novo" respondia "expirou"). `/media/r2/`
   agora conta como URL do CRM em: `isLocalUploadMediaMessage`, `inboundMediaReprocess` (patch),
   `DocumentMessage` (hrefs), `useInboundMediaAutoHeal` (não dispara reprocesso p/ URL R2) e no
   backend `inboundMediaReprocessController` (responde `ja_persistido`).
3. **Sonda de duração Infinity** (`useAudioPlayback`): o listener `durationchange` da sonda não era
   removido e um durationchange tardio teleportava a reprodução para 0 ("não termina"); `resumeAt`
   capturado durante a sonda era ~1e101 e a retomada ficava muda. Fix: cleanup do listener
   (`durationFixCleanupRef`), reset a 0 só fora de reprodução legítima, e `sanePosition()` em
   resumeAt/baselines/setCur.
4. **Erro no meio da reprodução** trocava de fonte em silêncio, sem autoplay e sem posição. Agora
   recupera pelo mesmo motor do stall (janela de autoplay + vigília de início + retomada de posição).
5. **Dois players**: o `canplay`→`play()` pendente de uma recarga tocava POR CIMA de outro áudio que
   o usuário iniciou depois. Agora checa `getCurrentAudio()` e desiste se outro player tomou a
   sessão. Clique de "pausar" durante recarga (elemento pausado + UI tocando) agora CANCELA o início
   (`playCancelSeqRef`) em vez de disparar outra recarga.
6. **Reset indevido**: `initialDuration` saiu das deps do reset (duração tardia não pausa a UI) e um
   início em aberto (janela de autoplay/pedido pendente) sobrevive à troca de lista da mesma
   mensagem — o "tentar de novo" não exige mais segundo clique.
7. **Grupos**: a 1ª mensagem de cada bloco de remetente renderizava `includeAudioAndCall={false}` —
   áudio SEM player (regressão de refactor; o CSS `.wa-bubble-audio .wa-bubble-remetente` sempre
   previu nome + player). Corrigido no `ConversaBubbleShell`.
8. **Backend `/media/proxy`**: cache LRU em memória (10 min / 64 MB / item ≤ 12 MB, env
   `MEDIA_PROXY_CACHE_*`, desliga com `MEDIA_PROXY_CACHE_DISABLED=1`) + dedupe de downloads em voo —
   o duplo load do mount, as sondas de Range e as recargas dos vigias de 4s/6s baixavam o arquivo
   INTEIRO do provedor a cada pedido e o primeiro byte demorava mais que o vigia.

Residuais documentados (não corrigidos): bolha de áudio desmonta ao sair da janela virtual (sem
keep-alive/mini-player); no mobile, a 25ª mensagem troca lista estática→virtual e remonta tudo
(áudio tocando para); hipótese iOS de `NotAllowedError` no play fora de gesto (vigias degradam para
"indisponível" — investigar em aparelho real).

### 2ª auditoria da reprodução (2026-10-05, mesma data) — validação + 1 correção

Auditoria independente das mudanças acima (diff dos commits e5666d7/670eea8f + simulação de
lifecycle/corrida + 12 testes novos de cache no backend). Confirmadas seguras: playList/pending
(troca de URL durante reprodução), fixes da sonda Infinity, guarda de sessão no canplay, cancel
de pausa durante recarga, aceitação de /media/r2 (merge/reprocess/doc/auto-heal), player em
grupos, cache+dedupe do /media/proxy (TTL, eviction LRU, 416 do cache, corpos independentes,
falha não cacheada, ranges concorrentes = 1 download).

**Correção desta rodada:** `tentarNovamente`/`recargaLocal` não reivindicava a sessão de áudio —
com OUTRO áudio tocando, o guard de sessão do `canplay` (introduzido na 1ª rodada) descartava o
play da recarga e a vigília acabava marcando o áudio como "indisponível". Agora o clique no
"tentar de novo" chama `pauseOtherAudios(el)` (gesto explícito = assume a sessão, como o toggle).

Premissas do R2 verificadas no backend: o espelho só troca a url após upload VERIFICADO (guarda
`.like('/uploads/%')` anti-corrida) e purga o staging ~5 min depois — `/media/r2` no banco implica
objeto válido; `ja_persistido` do reprocesso é seguro. Residuais mantidos: mídia >12 MB não entra
no cache do proxy (cada range refaz o download do provedor enquanto a URL for remota); entradas do
cache expiram de forma lazy (memória limitada a 64 MB); o proxy não faz checagem de tenant por URL
(pré-existente — URLs não adivinháveis + JWT).

### Menu long-press mobile invisível + guarda anti-duplicação no encaminhar (2026-10-05)

**Bug (print do Miguel):** no mobile, o menu da mensagem abria com os itens (Responder/Copiar/
Encaminhar/Fixar/Favoritar/Selecionar) INVISÍVEIS — só a barra de reações e o "Apagar para mim".
Causa: `styles/premium-interactions.css` força `background: var(--ds-surface-1) !important` em
todos os `.wa-msgMenu`, incluindo a variante mobile `.wa-msgMenu--sheet`, que é DESENHADA ESCURA
(gradiente navy) com itens em texto quase-branco → sheet branco + texto branco. O "Apagar"
aparecia porque o `:is()` do danger herda especificidade (0,2,0) de
`.conversation-action-menu-item.is-danger` e vence a regra do sheet; o bloco dos itens normais
não. Fix: `:not(.wa-msgMenu--sheet)` / `:not(.wa-msgMenuBackdrop--sheet)` nos dois overrides
(o sheet volta escuro com o escurecimento do backdrop) + danger do sheet em vermelho claro
(`#ff8e85`). NÃO reaplique var(--ds-surface-1) no sheet sem trocar a cor dos itens junto.

**Encaminhar (useForwardFlow):** o fallback do caminho único reenviava como texto QUALQUER falha
do POST /encaminhar — inclusive timeout/5xx, quando o backend pode ter encaminhado → mensagem
DUPLICADA no cliente. Agora `classifyOutboundAxiosError` decide: resposta ambígua (uncertain)
sobe o erro ("confira a conversa de destino antes de tentar novamente") sem reenviar; só recusa
DEFINITIVA (4xx/recusa no corpo) cai no fallback — que agora manda `client_temp_id`
(`fwd-…`) para o dedupe do backend cobrir double-submit.

**Encaminhar (2026-10-16):** nota interna não aparece em "Encaminhar" e, na seleção múltipla, é ignorada antes do POST — uma nota no lote fazia o backend recusar o encaminhamento inteiro. A lista "Conversas recentes" do modal assina o store só enquanto o modal está aberto (antes lia `getState()` num `useMemo` e ficava congelada). No backend, o SELECT de `encaminharMensagem` inclui `whatsapp_id` e `whatsapp_instance_id`; sem isso o encaminhamento nativo do Whapi nunca disparava e caía sempre na cópia.

**Encaminhar para grupos (2026-10-20):** a seção Grupos do modal não recebia `forwardGrupos` em `ConversaViewOverlays` — a lista mostrava só contatos e conversas individuais. O modal agora repassa essa prop e, ao abrir, carrega `GET /chats/grupos` (não depende da aba da lista). Admin vê os grupos da empresa; os outros perfis veem grupos do próprio setor e grupos sem setor. A trava de número WhatsApp continua valendo.

### Reenvio automático estilo WhatsApp Web (2026-10-06)

Objetivo: mensagem enviada sem internet/instável/WHAPI fora fica VISÍVEL como pendente e sai
sozinha quando a conexão volta — sem duplicar (idempotência = client_temp_id reusado em TODAS
as tentativas; o backend deduplica por Map 30s + UNIQUE e responde `deduplicated`).

Novidades:
1. **`outboxAutoFlush.js` (novo, GLOBAL):** backoff exponencial com jitter (15s→…→5min, ±30%),
   gatilhos `online`, `zap:socket:reconnect` (disparado em socket.js na 2ª+ conexão) e
   visibilidade da aba. Antes a fila só andava no evento `online` ou com a conversa aberta —
   backend fora do ar com navegador "online" esperava para sempre. `pokeOutboxAutoFlush`
   (imediato) e `scheduleOutboxAutoFlush` (agendado — usado em falha incerta para não bater
   num servidor lento). Respeita Retry-After de 429.
2. **Falha INCERTA de texto (timeout/5xx/429/sem resposta) agora PERSISTE** na outbox
   (modo 'incerto', bolha "Verificando…") — antes sumia no F5. O flush confere antes na store
   se a linha já apareceu com id (socket/refresh) e remove sem POST.
3. **Outbox de MÍDIA em IndexedDB (`mediaOutbox.js`, novo):** blob+metadados (tipo forçado,
   caption, audio_duration/elapsed/bytes/mime, atendimento/cliente/phone) sobrevivem a F5;
   hydrate injeta a bolha com preview via objectURL; flush reconstrói o FormData com o MESMO
   client_temp_id (dedupe no backend em enviarArquivoProcessarUm). Limites: 30 itens, 64MB/item,
   ~200MB total, TTL 48h, 8 tentativas; IndexedDB indisponível → degrade ao comportamento atual.
   Integrado nos 3 catches de useConversationOutboundMedia (single + lotes foto/documento).
4. **Duas abas:** claim por item (texto, localStorage lockAte/lockDono TTL 45s) e lock único de
   flush de mídia (TTL 90s) — e o dedupe do backend como rede de segurança.
5. **Classifier:** 429/408 agora são transitórios (antes viravam erro definitivo no frontend,
   divergindo do backend) + `parseRetryAfterMs`.
6. Correção: resposta de flush sem id não deixa mais a bolha presa em "Aguardando conexão"
   (limpa flags e entrega ao watchdog).

Backend correspondente no doc 25 do backend (reenvio Whapi confirmado pelo histórico do chat).
Invariante NOVA: qualquer caminho novo de envio que falhe por rede/incerteza deve enfileirar
com o MESMO client_temp_id — nunca gerar outro id numa retentativa.

### Leitura e áudio OFFLINE (2026-10-06)

Objetivo: conexão caiu → o atendente continua LENDO o que já carregou e TOCANDO os áudios já
baixados (play/pause/seek/velocidade), com ressincronização automática na volta.

Arquitetura (módulos novos, isolados; IDB indisponível = no-op, online intacto):
- `utils/idbSimples.js` — helper IndexedDB nativo (sem dependência).
- `conversa/offlineAudioCache.js` — áudos COMPLETOS em IDB (`zap_offline_audio_v1`):
  download valida status 200 + Content-Length (parcial NUNCA entra); chave
  `c<company>:u<user>:wa|id:<msgKey>`; LRU com teto global (100 MB default; localStorage
  `zap:offline:audio:max_mb` 20–500; reduzido por `navigator.storage.estimate()` →
  40% do livre) e 15 MB/arquivo; prefetch idle com concorrência 2, só os 15 áudios mais
  recentes da conversa aberta; dedupe em voo; touch de LRU com throttle de 1h (não regrava
  o blob a cada play). Entradas de OUTRA identidade são purgadas no load; logout limpa tudo;
  nunca persiste JWT/URL com token (só o Blob).
- `conversa/offlineSnapshots.js` — snapshots de leitura (`zap_offline_snapshots_v1`):
  conversa (últimas 60 msgs, WHITELIST de campos, URLs sem query string) + lista (top 30);
  25 conversas LRU; debounce 1,5s; mesma política de identidade/limpeza.
- `utils/useOnlineStatus.js` + `bubble/hooks/useOfflineAudioSource.js`.

Integrações mínimas:
- `ConversaBubbleShell`: candidates do áudio ganham o blob offline — ONLINE ele entra por
  ÚLTIMO (ordem atual preservada, zero mudança no caminho feliz); OFFLINE vai na FRENTE.
  A troca da lista em reprodução é segura (playList/pendingList do player adia a adoção) —
  inclusive o caso "conexão caiu tocando do buffer": o próximo stall recupera DO BLOB na
  posição, pelo motor já existente.
- `AudioMessage`: offline sem cópia → botão de play bloqueado (só o INÍCIO; pausar/retomar
  um áudio tocando segue livre) + hint "Sem conexão — áudio não baixado"; com cópia →
  "Disponível offline". `conversa.css`: classes novas apenas (append).
- `ConversaThread`: pill fixa "Sem conexão — modo leitura offline" (position:FIXED,
  pointer-events none — NUNCA sticky/fluxo: não empurra a virtual list).
- `conversaStore`: snapshot+prefetch após carregarConversa E refresh (fire-and-forget);
  fallback para snapshot APENAS quando o GET falha SEM resposta (rede) e o viewer não está
  com mensagens bloqueadas; reconexão = reconnectRecovery/refresh normal (merge por id,
  sem duplicar).
- `chatsStore`: snapshot da lista em setChats (import DINÂMICO — evita ciclo de eval
  chatsStore→offlineSnapshots→authStore→chatsStore) + hidratação no boot offline (F5 sem
  rede) somente se a lista estiver vazia.
- `authStore.clearSession`: limpa áudios offline, snapshots, outbox de texto e de mídia.

Limitações documentadas: duas abas podem baixar o mesmo áudio em paralelo (last-write-wins,
inofensivo); mensagens chegadas por socket entre snapshots só entram no próximo load/refresh;
vídeos/documentos/imagens NÃO são cacheados (fora do escopo por decisão); IndexedDB não é
criptografado (dados ficam no perfil do navegador); fetch da lista falhando com navegador
"online" (backend fora) não cai para snapshot — só o boot offline.

### 2ª auditoria do offline (2026-10-07) — 4 correções + achados

Auditoria adversarial independente (diff completo + simulação de corrida/lifecycle). Correções:
1. **P1 — paginação pós-fallback:** o estado vindo do snapshot (cursor null/hasMore false) era
   PRESERVADO pelo refresh da reconexão e "carregar mensagens antigas" morria até reabrir a
   conversa. Fix: `preserveCursor` ignora estado `_snapshot_offline` (a flag some sozinha no
   refresh, que grava a conversa do GET).
2. **P1 — retomada do buffer offline:** o bloqueio de play offline impedia RETOMAR um áudio
   pausado que ainda tinha dados bufferizados (rede caiu tocando). Fix: `temBufferLocal`
   (currentTime>0 || readyState>=2) libera a retomada; só o início FRIO fica bloqueado.
3. **P2 — prefetch:** timeout de 45s por download (conexão pendurada não prende slot) e abort
   ANTES do corpo quando Content-Length > teto por arquivo.
4. **P2 — useOnlineStatus:** reescrito com useSyncExternalStore (2 listeners por ABA; antes
   eram 2 por BOLHA, com churn de add/remove a cada scroll da lista virtual).

Confirmações com evidência: 403/bloqueado nunca caem no snapshot (403 retorna antes; fallback
exige `!err.response` + viewer sem mensagens_bloqueadas); parcial não persiste (status 200 +
Content-Length conferidos; chunked truncado rejeita no stream); dedupe em voo; identidade no
load do índice só roda com usuário logado (chaveDe curto-circuita). REFUTADO: "reply_meta.thumb
vazaria token" — o thumb usa getMediaUrl (sem JWT); URL assinada do PROVEDOR já vive no banco
hoje (paridade, P3). DECISÃO DOCUMENTADA (logout × outbox): limpar as outboxes no logout/401
descarta pendentes legítimos do próprio usuário, mas NÃO limpar permitia o pior cenário —
pendentes do usuário A enviados na sessão de B (token de B). Mantida a limpeza; evolução
futura: namespacing das outboxes por identidade, como no cache de áudio.

Residuais aceitos: eviction LRU não revoga objectURL vivo (pode estar tocando; blobs ficam
pinados até o unload — raro/limitado); mesmo áudio pode cachear 2x sob chave id: e wa: se o
eco demorar (edge, conta 2x no LRU); side-effect de snapshot dentro do updater funcional de
setChats (1 execução; fire-and-forget). Validação em NAVEGADOR REAL permanece PENDENTE (sem
runner de testes frontend; app exige login — roteiro manual na seção anterior).

---

## 2026-10-07 — Imagem recebida que não abre: recuperação na bolha e no visualizador

Sintoma: imagem recebida não abria (bolha virava "(imagem)" ou o visualizador ficava preto).
Causa: quando todos os candidatos de URL falham (link do provedor expirado + cópia local
ausente/404), a bolha esgotava o fallback em silêncio e o viewer não tinha estado de erro —
documento e áudio já tinham recuperação via `POST reprocessar-midia`; imagem não.

Mudanças (reusam `bubble/utils/inboundMediaReprocess.js`, que já aplica a URL recuperada na store):

1. **`ImageMessage.jsx` (BubbleImage)** — ao esgotar os candidatos após a rodada local de retry,
   dispara reprocesso automático UMA vez (só mídia recebida persistida; `canReprocessInboundMedia`).
   A URL recuperada muda `msg.url` → candidatos recomputam → efeito de reset rearma o `<img>`.
   Se falhar, mostra chip clicável "Imagem indisponível — tentar de novo" (span role=button —
   vive dentro do `<button.wa-bubble-imgLink>`, botão aninhado é inválido; stopPropagation para
   não abrir o viewer quebrado). `definitivo:true` → "Imagem expirou no WhatsApp".
   `BubbleTypedContent` passa `out` ao ImageMessage (mesma regra do AudioMessage).

2. **`MediaViewerOverlay.jsx` (ViewerFallbackImg)** — ganhou estado `exhausted`: em vez de `<img>`
   quebrado/tela preta, painel `.wa-mediaViewer-imgError` com "Tentar de novo" (reprocesso via
   `mediaViewer.sourceMsg`; URL recuperada entra por estado local `recoveredUrl` porque o
   `mediaViewer.url` é fixado na abertura). `out` derivado de `sourceMsg.direcao` — o backend
   só reprocessa mídia recebida (rejeita `direcao=out`), então o botão não aparece para imagem nossa.
   `sourceMsg` passado por `ZoomableImage` e pelo fallback não-zoom.

3. **`conversa.css`** — `.wa-mediaViewer-imgError` + `.wa-bubble-imgRetry`.

Caminho online intacto: candidatos, ordem de fallback, retry local de 1 rodada, gestos e zoom não
mudaram; a recuperação só entra quando TUDO falhou. Build Vite OK; validação em navegador real
PENDENTE (cenário exige mídia com link expirado em produção). Não deployado.

### 2026-10-07 (parte 2) — Lote de fotos: limites espelhados do backend

Dois all-or-nothing matavam o lote inteiro sem enviar NADA:
1. **>30 arquivos** (fototeca não tinha teto; backend `MAX_ARQUIVOS_LOTE_ENVIO=30` responde 400
   para o lote) → novo `MAX_FOTOS_LOTE_ENVIO=30` em conversaConstants; corta e avisa, envia 30.
2. **1 arquivo acima do teto (32 MB não-vídeo / 128 MB vídeo)** → o middleware `uploadArquivo`
   APAGA e rejeita o lote inteiro com 400. Novos helpers `arquivoExcedeLimiteUpload` /
   `mensagemArquivoExcedeLimite` (conversaViewHelpers, espelham DEFAULT_UPLOAD_MAX_BYTES /
   VIDEO_SOURCE_UPLOAD_MAX_BYTES): fototeca e documentos filtram os grandes com toast e enviam
   o resto; arquivo único ganha feedback imediato antes do upload.

Filtros rodam ANTES de criar bolhas otimistas (nenhuma bolha órfã). Timeout de lote já era
proporcional (`resolveUploadTimeoutMs(batchBytes)`, cap 15 min). Backend ganhou try/catch por
arquivo no loop do lote (doc 25 parte 2). Residual: se a mediaOutbox estourar limites
(30 itens/200 MB) num lote incerto, os excedentes ficam só com a verificação de consistência
(sem reenvio durável) — some no F5 se o POST nunca chegou. Build Vite OK; não deployado.

### 2026-10-07 (parte 4) — Ruído de console em produção (501 etiquetas + staticmap morto)

Print do Miguel (fotos presas no relógio) trouxe dois ruídos reais de console, corrigidos:
1. **501 repetido** `GET /whatsapp-business/labels?whatsapp_instance_id=N`: o seletor de
   etiquetas (`ConversationWhatsappLabels`) carrega na montagem de CADA conversa aberta; em
   canal UltraMSG o backend responde 501 e nada memorizava → um 501 por conversa.
   `whapiBusinessService.listarLabelsWhatsapp` agora memoriza "sem suporte" por instância
   (TTL 10 min) e lança 501 sintético local — chamadores já tratam com mensagem amigável.
2. **staticmap.openstreetmap.de descontinuado** (ERR_NAME_NOT_RESOLVED em toda bolha de
   localização): `buildStaticMapUrl` passou a retornar null (miniatura desligada; card segue
   com 📍 + "Abrir no mapa"). Para reativar, basta retornar uma URL de provedor com key.

As fotos presas no relógio NÃO eram esses erros: instância UltraMSG com envio aceito/enfileirado
pelo provedor (pending aguardando ACK) — tratamento é operacional: deploy do backend atual
(reconciliação varre pending a cada 5 min) + conferir conexão do WhatsApp no painel do provedor.

### 2026-11-24 — Busca → envio → Minha fila (estilo WhatsApp), revisão completa

Regra: contato aberto pela busca da lista + envio ⇒ a lista sai da pesquisa e mostra a Minha
fila com a conversa no topo, sem o atendente tocar na barra de busca. Peças:

- `shouldMoveSearchedConversationToMinhaFila` (conversaOptimisticMessage.js) agora cobre também
  conversa **já minha** (responsável ou `participante_ativo`) e **grupo fixado** (`fixada`).
  `opts.allowReopen === false` exclui encerrada (envios que não reabrem). Outro atendente, grupo
  não fixado, campanha aguardando e modo simples continuam fora.
- `beginSearchResultSendTransition` (ConversaView): já minha ⇒ troca no próprio clique
  (`queueMicrotask`, depois da bolha); encerrada ⇒ ao reabrir; livre ⇒ no aceite do envio.
- `requestMinhaFilaAposEnvioDaBusca` ⇒ `requestChatListTab("minha_fila", { clearSearch, resetScope })`.
  `resetScope` faz o `useChatListFilterState` chamar `onTabRequestResetScope` (chatList.jsx), que
  limpa o filtro por atendente do admin e a pendência ativa — eles se sobrepõem à aba.
- Envios sem bolha otimista (contato, localização, enquete, catálogo/produto, Pix) chamam
  `moverParaMinhaFilaSeEnvioVeioDaBusca(conversaId)` após o sucesso.
- chatList.jsx: ao entrar na Minha fila via cache de sessão, a conversa aberta é mesclada se
  `conversaPertenceAMinhaFila` (sem "pulo" até o GET). Limpar a busca com cache da aba mostra o
  cache na hora em vez de manter os resultados da pesquisa até o GET.
- Testes: blocos 5b–5d em `scripts/test-optimistic-send-glitch.mjs`.

**Etiqueta "Aguardando cliente" instantânea (2.ª rodada, mesmo dia).** O card/cabeçalho mostrava
"Em atendimento" e ~0,5 s depois "Aguardando cliente". Três causas, todas fechadas:
1. o patch otimista do envio não trazia `aguardando_cliente_desde` → agora vem de
   `buildOutgoingStatusOptimisticPatch` (conversaOptimisticMessage.js, puro/testado);
2. o realtime do assumir-no-envio trazia `aguardando_cliente_desde: null` antes do realtime do
   envio → backend omite a chave (`linhaRealtimeAssumirNoEnvio`);
3. o GET debounced de `atualizar_conversa` podia ler o banco antes do envio e sobrescrever o
   cabeçalho → socket.js usa a linha do store com `preserveNewerOptimisticMembership` quando a
   ação otimista tem < 15 s (`OTIMISTA_STATUS_JANELA_MS`).
Reabrir pelo envio: `reabrirConversa(id, { paraEnviar: true })` já prevê o aguardando; o texto
reaplica o status otimista após reabrir; `reabertaParaEnvioRef` faz o desfazer (falha de envio)
voltar ao estado real da reabertura. Mensagem disparada sem dono passou a ser auto-assumida no
otimista (o backend já assumia). Campanha: assumir zera `aguardando_resposta_campanha` (otimista
+ socket merge + backend).

### 2026-10-07 (parte 5) — 2ª auditoria independente envio/recebimento

Certificação sobre o estado atual, incluindo diffs NÃO commitados de terceiros no fluxo de envio
(transição pós-busca em dois marcos: `afterConversationReady` ao reabrir encerrada /
`afterSendAccepted` no aceite; `requestChatListTab` publica `chatListActiveTab` + limpa busca no
mesmo tick). Revisão desses diffs: APROVADOS — `complete()` idempotente com guarda de selectedId;
consumidor do tab-request é dirigido por nonce (useChatListFilterState), então a publicação
antecipada não pula o reload; campos de busca são booleans; `isClosedAttendance` importado; o
import `conversaOptimisticMessage → chatsStore` é de uso adiado (getState em função) e sem
back-edge — sem ciclo problemático; build Vite OK.

Fix aplicado: `scripts/test-optimistic-send-glitch.mjs` usava `assert.equal` sobre o helper
local `assert(cond,msg)` (TypeError quando rodasse) → trocado por `assert(a === b, msg)`.
PENDENTE (pré-existente, não é desta mudança): o script não roda em Node puro — a cadeia
`conversaOptimisticMessage → chatsStore → …` usa imports sem extensão (`ERR_MODULE_NOT_FOUND`);
o app no Vite não é afetado. Consertar exigiria adicionar `.js` pela cadeia ou rodar via vite-node.

Backend (envio/ACK/webhook/reconciliação): suíte completa 208/2184 verde no estado atual.

### 2026-10-07 (parte 6) — App-shell offline no Service Worker (abrir o ZapERP sem internet)

Diagnóstico do "áudio offline não funcionou": o SW (public/sw.js) era SÓ push — sem handler de
fetch/cache. A leitura offline + áudios baixados (sessão anterior) só funcionavam com a ABA JÁ
ABERTA quando a internet caía; abrir o app do zero offline (ou Android matar a aba e reabrir)
falhava antes de qualquer código nosso rodar. Implementado no próprio sw.js (push intocado;
SW_VERSION 2026-10-07-offline-shell-1):
- navegação → network-first com fallback do shell em cache (`zap-shell-v1`, chave /__zap_shell__;
  resposta redirected é re-empacotada); install pré-aquece o shell;
- /assets/* (hash, imutáveis) → cache-first (`zap-assets-v1`);
- estáticos leves (svg/png/manifest/fontes) → network-first com fallback;
- NUNCA intercepta não-GET nem outra origem (API/socket/mídia ficam em zapapi.* — passam direto);
- activate limpa caches zap-* de versões antigas (bump dos nomes de cache invalida tudo).
Staleness controlado: navegação online sempre busca index fresco; assets novos têm hash novo.
Limitações honestas: 1º uso precisa ser online (SW instala e pré-aquece); rota cujo chunk lazy
nunca carregou online não abre offline; snapshots/áudios continuam cobrindo só conversas já
abertas online (design). PENDENTE DE VALIDAÇÃO em aparelho real (roteiro: abrir online → modo
avião → fechar e reabrir o app → deve abrir com as conversas lidas e áudios "Disponível offline").

### 2026-10-07 (parte 7) — Trocar de filtro OFFLINE (snapshot de lista POR ABA)

Pedido do Miguel: offline, sair de "Minha fila" para "Todas". Antes: o load da aba falhava e a
tela mantinha as linhas da aba anterior com erro. Agora, na mesma filosofia "offline lê o que
você carregou online":
- `offlineSnapshots.salvarSnapshotLista(chats, tab)` grava DUAS chaves: a genérica (boot,
  comportamento original) e `lista:<tab>`; `carregarSnapshotLista(tab)` lê SÓ a da aba pedida
  (cair na genérica mostraria linhas de outro filtro com rótulo errado).
- `chatsStore.salvarListaOfflineAsync` passa `chatListActiveTab` (janela mínima de rótulo
  trocado durante troca-de-aba-com-load-em-voo; o load que conclui regrava certo).
- `chatList.jsx` (catch do load): erro SEM resposta HTTP + sem busca + não-background →
  carrega o snapshot da aba; minha_fila também alimenta `setMinhaFilaList`; sem snapshot da
  aba fica o erro padrão ("aba não disponível offline" na prática).
Resultado: offline, alternar entre abas JÁ VISITADAS online funciona (top 30 por aba); aba
nunca visitada mostra o erro padrão. Guarda estrita da Minha fila preservada (linhas vêm da
própria aba). Build OK; validação em aparelho PENDENTE (roteiro: online visitar Minha fila e
Todas → modo avião → alternar entre as duas).

### 2026-10-08 — Tique de status: exibição pelo MAIOR entre status e status_mensagem

SELECT do Miguel em produção revelou linhas legadas com os campos divergentes
(status='played' + status_mensagem='pending' → relógio eterno na bolha) e ACK cru sem
canonizar ('device'/'server' → não casava com as regexes e caía em tique único).
`bubbleStatus.resolveOutgoingTick` agora: quando status_mensagem é um estado de PROGRESSO
conhecido (pending/sending/sent/server/delivered/device/received/read/played...), exibe o
maior rank entre os dois campos, normalizado ao nome canônico. Estados especiais
(erro/blocked/status_indefinido/aguardando_conexao) ficam fora do rank — regra original
intacta. Display-only; nada muda no banco/socket.

As duas mensagens presas do print (Whapi inst.3, id salvo + sending) NÃO eram bug de código:
ACK `statuses` não chega do canal em produção + backend antigo sem o sweep que promove por
GET /messages/{id}. Pós-deploy o sweep cura em ≤5 min; tempo real = garantir evento
`statuses` no webhook do canal (painel Whapi OU POST
/integrations/whatsapp/instances/:id/configure-webhooks — botão já exposto via
whapiInstancesService.configureInstanceWebhooks).


---

## 2026-10-08 — Auditoria do fluxo inteiro de envio (frontend)

Parte frontend da auditoria em 6 frentes (detalhe do backend no doc 25 do backend, parte 4).
Build Vite OK; `scripts/test-offline-outbox.mjs` atualizado (16 cenários).

| Onde | Defeito | Correção |
|------|---------|----------|
| `ConversaView.handleEnviar` | Mesmo texto enviado de novo após a tentativa anterior já ter sido confirmada ("ok"… "ok") reusava o `client_temp_id` → backend respondia "já existe" → 2ª mensagem sumia sem erro | Só é retry se a bolha anterior segue sem desfecho |
| idem | Texto/citação de uma conversa devolvidos ao composer de OUTRA conversa após falha | Só restaura se a mesma conversa segue aberta |
| idem | Falha ao reabrir conversa fechada apagava o texto digitado | Devolve o texto ao composer |
| idem + `offlineOutbox` | Mensagem só era persistida APÓS falha: F5/aba fechada com POST em voo ou na fila perdia tudo | Grava na fila ANTES do POST (`emVooMs`); sai na resposta |
| `useConversationOutboundMedia` + `mediaOutbox` | Idem para áudio (gravação irrecuperável) | Áudio gravado na fila durável antes do POST |
| `offlineOutbox` / `mediaOutbox` | 8 falhas de REDE apagavam o item; cada troca de conversa/volta de aba contava uma | Falha de rede não descarta (validade: 7 dias texto, 48 h mídia) |
| idem | 401 no flush apagava o item; fila sem dono → próximo usuário do navegador enviava | 401 = para e mantém; item carimbado com `empresa:usuario` |
| `outboxAutoFlush` + `main.jsx` | Após F5 a fila só descarregava ao abrir uma conversa | Gatilhos ligados no boot do app |
| `outboxAutoFlush` | Falha definitiva com a conversa fechada era muda | `avisarFalhaDeEnvio` cai no toast global |
| `useVoiceRecording` | Gravação interrompida (ligação, fone) sumia sem aviso — o toast existente era inalcançável | Toast exibido na interrupção |
| idem | Acima de 10 min a gravação era descartada ao enviar | Finaliza e envia ao atingir o limite |
| idem | Gravação sem dados fechava calada | Toast |

Pendente (não alterado): bolha de mídia com erro e sem id do servidor não tem "Tentar novamente"
(`reuseTempId` é código morto); falha que resolve com a conversa fechada deixa a bolha em cache
como pendente até o próximo refresh; áudio enviado logo após outro que caiu na fila pode chegar
antes dele; item recusado pela fila de mídia (>64 MB, 31º item) fica em "verificando".

---

## 2026-10-09 — Áudio recebido que só tocava após F5 (recebimento)

**Causa-raiz:** `preserveLocalMediaFields` gravava `url_absoluta = prev.url` ao rejeitar uma URL
atrasada do provedor; nada a atualizava depois. Quando a linha avançava para `/media/r2`, ficava
`{url: '/media/r2/…', url_absoluta: '/uploads/…'}` e `getMediaUrl` preferia `url_absoluta` — o
player pedia o `/uploads` já purgado (404). O F5 reconstruía a linha só com `url`.

| Onde | Correção |
|------|----------|
| `conversaOutboundMediaMerge.preserveLocalMediaFields` | Não inventa `url_absoluta`; fora de blob ela nunca diverge de `url` (saneia estado herdado); `/media/r2` não é rebaixado para `/uploads` por evento/GET atrasado |
| `conversaViewHelpers.getMediaUrl` | `url` vence; `url_absoluta` só na frente se for blob ou se não houver `url` |
| `inboundMediaReprocess.aplicarUrlRecuperadaNaStore` | Patch `{url, url_absoluta}` e não sai cedo se `url_absoluta` estiver velha |
| `useAudioPlayback.toggle` | Play "a frio" (`readyState 0`, posição 0, sem erro) chama `play()` direto no gesto (`canPlayDirectlyFromStart`) — antes recarregava a cada clique, sem retorno visual, e perdia o gesto no iOS |
| idem | `AbortError` não é falha (áudio voltava a tocar sozinho após pausar durante o carregamento) |
| idem | Desistência dos vigias zera `playingRef`/janela (clique seguinte era engolido); engasgo novo após progresso ganha nova recarga (teto 3); recarga não retoma "no fim"; marca de toque expira em 700 ms |
| `utils/useOnlineStatus` | Reconfere `navigator.onLine` em `focus`/`pageshow`/`visibilitychange` (evento `online` perdido deixava o play bloqueado até F5) |

Testes: `test:inbound-media-sequence` (7 cenários), `scripts/test-inbound-audio-url.mjs` (novo,
rodar com `--import ./scripts/vite-env-shim.mjs`). Pendente, não alterado: `loadMore` com linha do
cliente vencendo; auto-heal desiste após 3 falhas até o F5 (botão manual segue); troca
Static→Virtual em 24 linhas remonta as bolhas; validar em iPhone real.

---

## 2026-10-15 — Alarme falso "não foi possível enviar" (o frontend NÃO mascara)

Relato com print: PDFs e texto em vermelho numa conversa em que o cliente já tinha recebido tudo.
O pedido foi "tira o vermelho, deixa só a setinha", e a primeira tentativa fez exatamente isso:
`erro` COM `whatsapp_id` passava a desenhar tique de enviada, sem bloco vermelho nem botão.

**Essa tentativa foi revertida no mesmo dia, na revisão.** Motivo: `erro` com id também é
produzido por falha que o provedor INFORMA — `providerRowIndicatesFailure`
(`unsent`/`invalid`/`expired`/`failed`) e o ACK `failed` da Whapi, que o `statusZapi` aplica
enquanto a linha ainda está em pending. Mascarar trocaria um alarme falso por uma **falha
silenciosa**: o atendente veria ✓ numa mensagem que o WhatsApp recusou.

Não existe marcador confiável para separar os dois casos no cliente: a reconciliação antiga
gravava `status_mensagem: 'failed'`, e as falhas confirmadas pela varredura gravam o mesmo valor.

**A correção está no backend** (doc 25, 2026-10-15): ele parou de inventar `erro` por decurso de
prazo em linha que o provedor aceitou, e a varredura de reparo converte para `sent` as linhas já
marcadas — cada bolha se corrige sozinha por socket, sem F5.

Invariante para quem mexer aqui: **`erro` na UI significa "há evidência de falha"**. Se voltar a
aparecer vermelho em mensagem entregue, o defeito é no backend que escreveu `erro`, não aqui.
`bubbleStatus.resolveOutgoingTick` tem um comentário no ponto exato; os testes de
`scripts/test-conversa-bubble.mjs` travam `erro` com id, `erro` sem id e `blocked` como erro.

Mantido de antes (correto e não mexido): `pending`/`status_indefinido` COM id desenham tique de
enviada — ali não há afirmação de falha, só ausência de ACK. E `MessageRetry` segue avisando
"Reenviar mesmo assim / pode duplicá-la" quando há id.

## Barra de ações do cabeçalho — desktop (CONFIRMADO 2026-11-03)

`conversa/conversa.polish.css`, carregado entre `conversa.css` e `conversa.whatsapp.css`.

**Escopo: tudo dentro de `@media (min-width: 641px)`.** O telemóvel ficou intocado por
pedido explícito do Miguel — uma regra acrescentada fora da media query muda o telemóvel.

O cabeçalho tinha quatro botões em quatro linguagens (medido no render, não a olho):

| Botão | Antes | Agora |
|---|---|---|
| CRM | preenchido, raio 999, peso 700 | tinta de accent |
| Transferir | fundo azul + borda azul, raio 8, peso 600 | tinta índigo |
| Aguardar cliente | branco + borda cinza, raio 8, peso 600 | tinta âmbar |
| Encerrar | fundo rosa + borda vermelha, raio 8, peso 600 | tinta vermelha |
| Definir setor | 82x19, borda azul, raio 6, peso 400 | 89x26, cápsula, accent |

Todos a **36px, 13px/600, raio 999, sem borda**. O que muda entre eles é só a TINTA, e as
tintas são as mesmas `--zs-st-*` que a lista de conversas usa nos selos de estado — uma
linguagem de cor para o produto inteiro. Índigo é o "em atendimento" da lista, âmbar é o
"a aguardar", vermelho é o destrutivo. Só o **Assumir** fica preenchido a sólido: é a
única ação do cabeçalho que tem de ser feita antes de qualquer outra.

O `--zs-st-due-fg` da lista (laranja-tijolo, afinado para um selo de "em atraso") **não**
serve para o Encerrar: ali a cor é o que diz "isto encerra", por isso é vermelho de
verdade (`#be123c` / `#fda4af`).

Houve um primeiro corte que deixou estes botões neutros (fundo transparente). Perdeu
presença a mais — são a barra de comando do atendimento e têm de ser vistos. A correção
não foi voltar às cinco linguagens, foi dar superfície dentro da mesma cápsula.

Entraram também foco de teclado (`:focus-visible`), resposta ao premir (`scale(.97)`,
removida em `prefers-reduced-motion`) e estado desativado visível.

`.wa-loadOlderHistory` passou a coluna: a linha era um `flex` sem quebra onde o botão
"Buscar histórico no WhatsApp" e o parágrafo explicativo disputavam a mesma largura.

**Não duplicar a entrada das mensagens.** `zapMessageIn` / `zapMessageOut`
(`styles/zap-animations.css`) já é o momento autorado da página — a bolha de saída parte
do canto do composer, com `prefers-reduced-motion` tratado.

### Medido e deixado como está (telemóvel)

Fica registado porque foi medido, não porque se resolveu:

- ~~`.wa-bubble-text` é **700** no telemóvel … o peso vem de outro sítio por identificar.~~
  **IDENTIFICADO em 05/11/2026: `src/styles/app.css:1068`**, bloco
  `@media (max-width: 640px)` com o comentário *"Atendimento mobile: tipografia em negrito
  na lista e no chat"*. Põe `font-weight: 700` em 17 seletores de uma vez — incluindo
  `.wa-bubble-text`, `.wa-bubble-caption`, `.wa-daySep-pill` e `.wa-input`, que é
  exatamente a lista de "mistérios" que estava aqui. Não é bug, é uma decisão deliberada;
  o que ela atropela é o `font-weight: 520` que o `conversa.css:17570` escolheu para a
  bolha no mesmo breakpoint (sem a `app.css`, o computado cai para 520).

  **Porque é que a varredura anterior não achou:** `document.styleSheets` só dá
  `selectorText` nas regras de estilo; dentro de `@media`/`@supports`/`@layer` a regra está
  em `rule.cssRules` e um scan não recursivo passa por cima. Para estas caças, usar o
  motor em vez do CSSOM: `CDPSession` → `DOM.querySelector` + `CSS.getMatchedStylesForNode`
  devolve as regras que casam, por ordem de cascata, com `media` e `important`. Foi assim
  que apareceu à primeira.
- Alvos de toque do cabeçalho abaixo de 40px: Voltar 34x34, Mais opções 32x32,
  Transferir 68x31, Encerrar 81x34 e **Definir setor 34x18**.
- `.wa-loadOlderBtn` desenha uma elipse de 103x80 (o rótulo quebra em quatro linhas
  dentro de um raio de 999px).

## Foco automático ao abrir a conversa (CONFIRMADO 2026-11-04)

`ConversaComposerShell.jsx`: um efeito em `[conversaId, podeEnviar]` chama `focusInput()`
quando a conversa abre. O atendente clica na conversa e escreve, sem o clique extra na
caixa.

**O `focusInput()` tem de ser chamado SEM `force`.** A guarda dentro dele não rouba o foco
em ponteiro grosso — só devolve o foco a quem já o tinha. É isso que impede o teclado do
telemóvel de saltar por cima da conversa que o utilizador acabou de abrir. Passar
`force: true` aqui abriria o teclado a cada toque numa conversa.

Medido: em ponteiro fino o `document.activeElement` é a `textarea.wa-input` logo a seguir
a abrir; em ponteiro grosso continua a ser o `body`.

O efeito também volta a correr quando `podeEnviar` passa a `true` — por exemplo logo depois
de assumir a conversa, que é exatamente quando se quer escrever.

---

## 2026-11-04 — Laço de `GET /chats/:id` durante o envio (CONFIRMADO, medido no browser)

Auditoria de latência de "entrar na conversa / enviar / Encerrar" com Playwright contra mock
local (thread de 400 mensagens, `limit=100` como o backend devolve), build de **produção**.

**Causa raiz: `useStableTimeout` devolvia `{ set, clear }` cru** — objeto novo a cada render.
`useConversationToast` tem esse objeto nas deps do `useCallback` do `showToast`, logo o
`showToast` mudava de identidade em **todo** render do coordenador. `showToast` está nas deps
de 19 hooks de `conversa/hooks/` e de ~15 `useCallback` do `ConversaView` — entre eles o
`handleEnviar`. Consequência medida: o 2º efeito de `usePendingOutgoingLifecycle` reexecutava
**54×** numa sessão de 25 s.

O efeito faz `if (!isBrowserOffline() && outboxHasItems()) flushPendingOutbox()`, e
`flushPendingOutbox` dava `refresh({ silent: true })` — **um GET completo da conversa** —
mesmo quando o flush não enviou nada. E `outboxHasItems()` conta também o item "em voo"
que o `handleEnviar` grava ANTES do POST (`OUTBOX_EM_VOO_MS` = 70 s). Resultado: enquanto
havia envio em voo, cada render disparava um GET; o GET re-renderizava; o render reexecutava
o efeito. **49 `GET /chats/:id` numa sessão com 6 mensagens enviadas.** Com item preso na
fila (offline, falha definitiva não removida) o laço dura os 70 s da janela em voo.

| Onde | Correção |
|------|----------|
| `hooks/useStableTimeout.js` | `useMemo(() => ({ set, clear }), [set, clear])` — `set`/`clear` já eram estáveis, o memo nunca recalcula |
| `hooks/usePendingOutgoingLifecycle.js` | `refresh` só se `executarFlushGlobal` devolver `enviadas > 0`. O refresh existe para reconciliar o que a FILA enviou; flush vazio não tem o que reconciliar |

**Medido (build de produção, mesmo cenário, antes → depois):**

| Métrica | Antes | Depois |
|---|---|---|
| `GET /chats/:id` na sessão | **49** | **2** |
| `refresh()` redundantes | 12+ | **0** |
| Bolha otimista, 1º envio | 101 ms | **84 ms** |
| Rajada de 5 envios | 76 / 142 / 184 / 157 / 194 ms (a crescer) | **69 / 65 / 52 / 67 / 70 ms (plano)** |
| Abrir conversa (400 msgs em cache, `limit=100`) | 622 ms | 640 ms (inalterado) |
| Encerrar → UI de encerrado | 116 ms | 114 ms (já era otimista) |

Regressão: `tsc --noEmit` limpo, **58/58** scripts Node, e2e mock 12 passed / 1 failed /
1 skipped — o vermelho é o flake já documentado (`composer mantém teclado…`), que falha
igual no código original na suíte completa e passa isolado nos dois.

**Invariante novo:** hook que devolve um objeto consumido como dependência tem de devolver
identidade estável. `showToast` é o caso mais caro do módulo porque está nas deps de quase
tudo — se voltar a ficar instável, a memoização inteira do doc 12 deixa de valer.

### Barra de ações: o `busy` é PROTEÇÃO, não ruído (CONFIRMADO 2026-11-04)

Primeira leitura desta auditoria foi: `encerrarConversa` já é otimista (a barra troca de
botões em ~115 ms), logo manter a barra travada e a 45% durante toda a viagem à rede é
desperdício, e o botão "Reabrir" que nasce desabilitado é defeito. **Essa leitura estava
errada e a tentativa de "polir" foi revertida no mesmo dia.**

O motivo é CLIQUE ATRAVESSADO: o botão que substitui o clicado nasce no MESMO sítio. Com a
barra destravada, o 2.º clique de um duplo clique cai no Reabrir e **desfaz o encerramento
num gesto só** — reproduzido com `clickCount: 2, delay: 5`: a conversa encerrava e reabria,
sem erro, sem aviso. O `busy` fechava esse buraco por acidente feliz, e tem de ficar.

O que faltava ao estado travado era **legibilidade**, não liberdade. Aplicado:

| Onde | Mudança |
|------|---------|
| `AtendimentoActions.jsx` | `runAcaoOtimista(id, fn, tituloErro)` para assumir/encerrar/reabrir: mantém o `busy` e acrescenta um guard por **ref** (`acoesOtimistasEmVooRef`). O `if (busy) return` sozinho dependia do batching do React 18 para fechar a janela entre o clique e o re-render — fechava na prática, não por contrato |
| idem | `aria-busy` na `.wa-actions` (desktop) e na `.wa-atendToolbar-primaryRow` (telemóvel). No telemóvel é **só** o atributo: nenhum pixel muda |
| `conversa.polish.css` | `cursor: progress` na barra com `aria-busy="true"` — o travado passa a ler-se como "a processar" em vez de "partido" |

**Regressão travada:** e2e `Encerrar: duplo clique não atravessa para o Reabrir e a barra diz
que está a processar` em `e2e/audit-local-mock.spec.js`, nos dois projetos. Verificado que
tem dentes: destravando a barra, o teste falha.

### Véu de pressão e `:disabled` da barra (CONFIRMADO 2026-11-04, só desktop)

- **`.zap-action-btn::after`** era `rgba(255,255,255,.2)`. Em tema escuro (`.12`) lê-se como
  pressão; em tema CLARO, sobre botão de tinta pálida (Encerrar: fundo rosa, texto carmim), o
  branco **desbota** o botão — o retorno ao clique estava ao contrário. Passou a
  `currentColor` + `opacity: .16` no `:active`: o véu é a própria tinta do botão, o que
  resolve os dois temas e os três níveis de ênfase sem tabela de cores nova. Verificado em
  runtime: `getComputedStyle(btn, "::after").backgroundColor === getComputedStyle(btn).color`
  (`rgb(190, 18, 60)` no Encerrar). Botão desabilitado deixou de desenhar véu nenhum.
- **`:disabled { opacity: .45 }`** não nomeava `.wa-btn-secondary`,
  `.wa-btn-aguardar-pagamento`, `.wa-btn-pagamento-concluido`, `.wa-header-btn` nem
  `.wa-atendBtn--micro`: ficavam opacos e com ar de clicáveis enquanto `busy`. Lista completada.

**Telemóvel ficou com o véu branco**, por instrução permanente do Miguel de não mexer lá
(`conversa.polish.css` inteiro vive em `@media (min-width: 641px)`). O mesmo defeito existe
no telemóvel em tema claro — fica aqui registado, à espera de autorização.

### Medido e NÃO alterado (continua pendente)

- Nada. Os quatro itens medidos a 04/11 foram tratados nas duas secções acima.

## Passagem do cursor na thread (CONFIRMADO 2026-11-04)

Mesma linguagem do cartão da lista, em `conversa.polish.css` (logo, só desktop).

- **A bolha deixou de saltar.** Tinha `translateY(-0.5px)` mais uma sombra a crescer no
  `:hover`. Numa thread cheia isso faz a superfície inteira oscilar enquanto o cursor
  atravessa — e é pintura por frame, tanto que o `conversa.css` já a desligava durante o
  scroll (`.is-scrolling`) por causar engasgo ao arrastar. Fica só a tinta.
- Tempos iguais aos da lista: entra em **160ms** com `cubic-bezier(0.16, 1, 0.3, 1)`,
  sai em **90ms**. O botão de menu da mensagem aparece com a mesma curva, para o conjunto
  ler como um gesto só.
- `@media (hover: none)` anula o realce: em ecrã tátil o `:hover` não se solta e a última
  bolha tocada ficava realçada até se tocar noutra.
- `.wa-selectChk--hover` (a caixa de seleção que flutua ao lado da bolha) tinha fundo
  branco a 92% e contorno a 22% de preto: sobre o papel de parede claro o contorno some e
  o que se vê é um quadrado branco vazio, ao lado de um botão de reação que tem ícone.
  Contorno a 34% do texto e uma sombra curta — fica legível também por cima de uma imagem.
  A forma quadrada mantém-se: é a escolha do `conversa.css`.

O `overscroll-behavior-y: contain` do `.wa-messages` já existia; não foi preciso mexer.

## Telemóvel: as duas exceções em `conversa.polish.css` (CONFIRMADO 2026-11-05)

O ficheiro é de desktop (`@media (min-width: 641px)`). No fim há um bloco
`@media (max-width: 640px)` com **duas** coisas, e só essas — nenhuma muda a aparência:

1. **A elipse do "Buscar histórico no WhatsApp".** A linha é um `flex` sem quebra onde o
   botão e o parágrafo disputam a mesma largura; ao botão sobravam 103px e o rótulo
   quebrava em quatro linhas dentro de um raio de 999px. Em coluna passou a 215x40.

2. **Alvos de toque.** Medidos a 393px: Voltar 34x34, Mais opções 32x32, Transferir
   68x31, Encerrar 81x34 e "Definir setor" **34x18**. Duas técnicas, porque o cabeçalho
   não permite uma só:
   - Voltar e Mais opções ficam **do tamanho desenhado**: a área cresce num `::before`
     invisível de 42px. (`::after` não servia — o `zap-animations.css` já o usa nos
     `.zap-action-btn`.)
   - Definir setor, Transferir e Encerrar vivem em wrappers com `overflow: hidden` (para
     truncar nomes de setor compridos), que cortam o pseudo à altura do wrapper. Ali o
     alvo tem de vir do próprio botão, por isso **crescem para 38px**. O cabeçalho ficou
     ~10px mais alto; é o preço de três controlos tocáveis.
   - O "Definir setor" levou também respiro lateral: só a altura deixava um retângulo em
     pé com a palavra espremida. E o wrapper `.wa-header-mobileRow2-sector` perdeu a caixa
     própria — com o botão a 38px via-se uma caixa dentro de outra, ao lado de duas
     cápsulas limpas.

Acrescentar ali uma regra de cor, tipo ou forma é mudar o telemóvel, que é o que não se
quer.

## Áudio: o que foi medido e o que mudou (CONFIRMADO 2026-11-05)

### Medições (microfone falso do Chromium, módulos reais do dev server)

| | custo |
|---|---|
| `inspectRecordedAudioBlob`, 2 s de gravação | 80 ms |
| idem, 12 s | 42 ms |
| idem, 30 s | 316 ms |
| idem, 60 s | 314 ms |
| `garantirConversaAbertaParaEnvio` com conversa aberta | imediato (não faz HTTP) |
| clique em enviar → bolha otimista na thread | **~130 ms**, estável em 7 amostras |

O timeout de 1500 ms em `RECORDED_AUDIO_METADATA_TIMEOUT_MS` **nunca** foi atingido, nem
com 60 s de áudio. A hipótese de que a inspeção da duração segurava a bolha está
**descartada por medição** — não a mude por causa disso.

Relatou-se "não aparece de primeira", **no telemóvel**. Reproduzi as quatro combinações
— desktop e telemóvel, conversa curta (renderizador estático) e longa de 220 mensagens
(virtualizado) — e a bolha apareceu sempre em **~123 ms**. **Não reproduziu.**

Um aviso para quem repetir a medição: numa primeira tentativa vi 613 ms e quase tratei
isso como o bug. Era o custo do `page.screenshot()` dentro do laço de amostragem a
deslocar as próprias amostras. Tirar o screenshot do laço devolveu os 123 ms. Medir o
instrumento antes de acreditar nele.

### Cronómetro no aparelho real — `composer/utils/audioSendTrace.js`

Como o atraso depende de algo do aparelho (codec do iOS, que grava mp4 e não webm; CPU
mais lenta; rede), o caminho ficou instrumentado para medir **lá**, em vez de se adivinhar
daqui.

Ligar no telemóvel, no console do browser:

    localStorage.setItem("zap_audio_trace", "1")

Recarregar, gravar, enviar. Sai uma linha do tempo como esta (medida no emulador):

```
     0ms  (+    0ms)  clique em enviar
    12ms  (+   12ms)  blob pronto  {"bytes":34179,"tipo":"audio/webm;codecs=opus"}
    79ms  (+   67ms)  duração inspecionada
    80ms  (+    1ms)  ficheiro montado
   143ms  (+   63ms)  bolha otimista na store
   149ms  (+    6ms)  upload começou
  1366ms  (+ 1217ms)  servidor respondeu
```

É o **delta** que interessa: ele diz em que troço o tempo foi. Desligar com
`localStorage.removeItem("zap_audio_trace")`.

Com a flag desligada cada marca é uma leitura de variável e um `return` — sem
`performance.now()`, sem strings. Por isso pode ficar no caminho quente.

### Duração que saltava depois de enviar

`useAudioPlayback`, em `loadedmetadata`, aceitava qualquer `el.duration` finito e
sobrescrevia a semente (`initialDuration`, vinda da gravação medida ou do servidor).

Para blob do MediaRecorder essa leitura não é de confiar — é o mesmo problema que o
`recordedAudio.js` documenta do outro lado: *"um valor PARCIAL que parece válido: a
auditoria de 10/10/2026 gravou 16 s e leu 14 s aqui"*. O ramo do `Infinity` já tratava o
caso óbvio; o valor parcial passava e a duração da bolha saltava logo após o envio.

Agora a leitura **só é recusada quando é MENOR que a semente** (margem de 0.75 s) — a
falha documentada é sempre por defeito, e uma leitura igual ou maior continua a ganhar.
Nesse caso usa-se a mesma sonda de `durationchange` do `Infinity`, por isso uma correção
tardia do browser ainda chega.

**Fica conhecido:** o cliente arredonda a duração ao enviar e o servidor devolve a dele;
podem diferir 1 s (visto: 0:03 → 0:02 quando a resposta chega). É desacordo de
arredondamento entre as duas pontas, não o bug acima.

### Velocidade: os três botões (revertido em 05/11/2026)

Em 05/11 os três (`1× 1.5× 2×`) passaram a UM botão que alternava no ciclo — ocupavam
cerca de um terço da largura do player. **Foi revertido no mesmo dia, a pedido do
Miguel:** os três voltam a estar sempre à vista.

Ficam como estavam, incluindo o `onPointerUp` + `pointerSpeedRef`, que existem para o
toque não disparar duas vezes (pointer e depois click) e para o `keepMobileKeyboardOpen`
não deixar o teclado fechar no telemóvel.

Verificado no browser: três botões, cada clique põe o `playbackRate` do elemento em
1 / 1.5 / 2 e marca o `isActive` certo; tocar continua a andar.


## Contador no botão "ir para recentes" (13/11/2026)

O botão flutuante (`.wa-scrollRecentBtn`, dentro do `ConversaComposerShell`, ancorado ao
`.wa-composerStack`) já existia e aparecia sempre que o atendente estava longe do fim — mas
aparecia **igual** com e sem mensagem nova. Quem subiu no histórico para conferir um dado
não ficava a saber que o cliente tinha respondido.

Agora leva um balão com o número (`.wa-scrollRecentBtn-badge`, `position: absolute` dentro do
próprio botão, logo não mexe na caixa dele nem no layout do composer).

Onde vive a contagem: `scrollRecentNovas` no `ConversaView` (estado + ref espelho). Regras:

- **Incrementa** no efeito que já corria por `lastMsgKey` — depois do
  `syncScrollToRecentVisibility()`, e só se `scrollToRecentVisibleRef.current` ficou `true`.
  É esse sync que decide se o snap automático nos manteve no fim (mensagem minha, ou já
  colado ao fim); nesses casos o botão não aparece e não há nada a contar.
- **Zera** em três sítios: ao voltar ao fim (o próprio sync, quando passa a invisível), no
  clique (`handleScrollToRecent`) e ao trocar de conversa.
- `prevLastMsgKeyRecentRef` evita contar duas vezes quando o efeito volta a correr por
  `loading`.
- O prop novo entrou em `composerPropsAreEqual` — sem isso o botão não repintava.

Não acrescenta render ao caminho quente: o `ConversaView` já re-renderiza quando chega
mensagem. `useAutoScroll` e `snapThreadToBottom` **não** foram tocados.

## Atalhos de teclado e a lista "?" (13/11/2026)

`hooks/useGlobalHotkeys.js` tinha 3 atalhos (Esc, Ctrl+K, Ctrl+H) e nenhum sítio na
interface os listava. Acrescentados:

- `Ctrl/⌘+Shift+F` → `openMessageSearch` (busca na conversa). Com Shift para não roubar o
  Ctrl+F do browser.
- `?` → abre `components/ShortcutsOverlay.jsx` (lazy, chunk próprio).

**Regra para atalho novo:** com Ctrl/Cmd pode disparar com o cursor no composer (é o ponto
deles); atalho de **uma** tecla tem de passar por `alvoEditavel(e.target)` primeiro, senão
escrever esse caractere numa mensagem acciona a ação. E tem de entrar na lista do
`ShortcutsOverlay` — atalho que não aparece lá não existe para o atendente.

**O overlay não está na cadeia de `conversationEscapeOrder.js`** de propósito: trata o Escape
num listener de **captura** no `window`, que corre antes do listener de bolha do
`useGlobalHotkeys` (e marca `preventDefault`, que o hook também respeita). Assim fecha só o
painel de ajuda sem mexer numa ordem que tem teste dedicado
(`scripts/test-conversa-escape-order.mjs`, 24 cenários).

### Três cortes na contagem (revisão de 13/11/2026)

A primeira versão contava a mais. Os cortes, pela ordem em que estão no efeito:

1. **`prevLastMsgKeyRecentRef` é mantido SÓ pelo efeito.** `resetScrollRecentNovas` não o põe a
   `null`: isso tornava "não há anterior" indistinguível de "chegou mensagem" e um re-run por
   `loading` contava +1 sem mensagem nenhuma.
2. **`threadOpeningRef.current` → não conta.** Na abertura o snap ainda acomoda e o
   `syncScrollToRecentVisibility` pode ver "longe do fim" por um frame; sem isto a conversa
   abria com "1 nova".
3. **Mensagem minha → não conta.** Quando o atendente escreve a ler histórico, o
   `useAutoScroll` NÃO a leva ao fim (o lock de scroll vence), o botão fica visível e o balão
   dizia "1 nova" para a própria mensagem. A expressão do `fromMe` é a mesma do
   `useAutoScroll`, de propósito — se mudar lá, mudar aqui.

A última mensagem chega ao efeito por `lastMsgForRecentRef` (espelho atribuído no render), e
não por dependência: assinar `mensagens` fazia o efeito correr a cada patch de status.

## `--wa-accent` NÃO EXISTE (achado de 13/11/2026)

`--wa-accent` é usado no `conversa.css` mas **nunca é definido em `src/`**. `var(--wa-accent)`
sem fallback resolve a vazio, a declaração é descartada, e isso já está a partir duas coisas
que não têm nada a ver com esta sessão:

- `conversa.css:655` — `.wa-header-whatsappInstance { color: var(--wa-accent) }`: o número do
  WhatsApp no cabeçalho não fica com a cor de destaque, herda a do meta à volta.
- `conversa.css:1957` — `.wa-savedReplyItem:hover/.isActive { background: color-mix(…
  var(--wa-accent) 14% …) }`: **a resposta salva não acende no hover nem quando está ativa.**

(`conversa.css:13768` tem fallback `#2E86FF`, esse está bem.)

O token certo é `--ds-accent` (theme.css, nos dois temas) — foi o que o balão do contador
passou a usar depois de a sonda visual o apanhar transparente.

## 2026-11-16 — Bolha de mídia e cartão de link na proporção real (estilo WhatsApp)

**Problema.** A moldura da mídia era fixa: foto em `aspect-ratio: 1/1` com `object-fit: contain`
(retrato e paisagem ganhavam tarja cinza dos dois lados), vídeo preso em `16/9` com `cover`
(vídeo de celular era cortado em cima e embaixo) e o cartão de link num bloco fixo de `258px`
com miniatura `1.91/1` — num link de vídeo vertical (TikTok, Reels) a miniatura saía achatada e,
quando o texto da mensagem era maior que o cartão, o cartão ficava mais estreito que a bolha.

**Agora.** A moldura toma a forma do arquivo, como no WhatsApp.

- `bubble/utils/mediaAspectRatio.js` (novo): `clampAspectRatio(w, h, min, max)` devolve o número
  largura/altura já limitado (`0.62`–`2.4` para foto/vídeo; `0.86`–`1.91` para o cartão de link),
  mais um **cache de módulo por mensagem/URL** (`mediaRatioKey` → `recall`/`rememberAspectRatio`).
- A proporção vai para a CSS var **`--wa-media-ar`** no elemento que recorta (`.wa-bubble-imgLink`,
  `.wa-bubble-videoLink`, `.wa-linkPrev`) — não no `<img>`. O CSS calcula
  `width: min(--wa-media-max-w, --wa-media-max-h × --wa-media-ar)` e `aspect-ratio: --wa-media-ar`,
  e a mídia preenche com `object-fit: cover` (só os extremos da faixa cortam, igual ao WhatsApp).
- **Por que o cache:** a thread é virtualizada. Sem ele, ao rolar de volta a linha remonta, a
  proporção seria "descoberta" outra vez e o scroll saltaria (CLS). Com ele, a bolha já remonta na
  forma certa. **Sem** a variável (antes do 1º load) vale o fallback de antes — quadrado na foto,
  16/9 no vídeo —, que continua reservando a área. `ImageMessage` também grava a var de forma
  imperativa dentro do `onLoad` (acerta já no primeiro paint, sem esperar o re-render).
- Quem mexer nos blocos mobile (`@media (max-width: 640px)` e `480px`) deve sobrescrever
  **`--wa-media-max-w` / `--wa-media-max-h`**, nunca a `width` da `<img>`: largura fixa na imagem
  volta a quebrar a moldura.

**Cartão de link (`LinkPreviewMessage` + `.wa-linkPrev`).** Ocupa a largura inteira da bolha
(`width: 100%` + `min-width: min(270px, 68vw)`, e a bolha cresce até caber). `contain: inline-size`
é **obrigatório**: a bolha é `width: fit-content` e sem a contenção a largura natural da miniatura
(720–1200px) entrava no cálculo e estourava a bolha até o limite da coluna com três palavras de
texto. Miniatura menor que 180px de lado cai no layout compacto (`.wa-linkPrev--compact`, imagem
52px ao lado do texto) em vez de virar foto gigante borrada. A bolha que carrega o cartão usa
`:has(.wa-linkPrev)` para reduzir o padding a 3px (o cartão encosta nas bordas) e devolve o respiro
ao texto/nome do remetente/resposta citada — o texto mantém a faixa de 34px à direita da hora.

Validado em harness estático (Vite dev) a 760px e a 375px: foto 9:16 → 260×420; 16:9 e 1:1 sem
tarja; cartão acompanha a bolha em texto curto e longo. `npm run test:bubble` e `npm run build` OK.

### 2026-11-16 (parte 2) — O preço da proporção real: âncora de scroll

A moldura da foto deixou de ser fixa (ver secção acima), e **isso mexe no scroll**: a bolha
nasce quadrada (estimativa) e, quando o arquivo decodifica, muda de altura — retrato cresce
~80px, paisagem encolhe ~150px. O caminho da thread estava afinado para "mídia nunca muda de
altura", então duas coisas tiveram de mudar junto. Quem mexer na moldura outra vez precisa
saber disto:

1. **`ConversaMessageVirtualList` — compensação acima da dobra.** Em
   `shouldAdjustScrollPositionOnItemSizeChange`, a condição passou de "a linha inteira está
   acima do topo visível" (`item.end + margin <= scrollTop`) para "a linha COMEÇA acima"
   (`item.start + margin < scrollTop`). A linha que cruza a dobra — justamente a foto que
   acabou de decodificar — ficava de fora e empurrava ~100px tudo o que vinha depois dela ao
   subir pelo histórico (`e2e/audit-local-mock.spec.js › historico com muitas midias`,
   `historyProbe.delta`).
2. **`ConversaView.snapIfStickBottom` — exceção na abertura.** O guard
   `if (threadOpeningRef.current) return;` continua a valer, MENOS quando já há folga real no
   fundo (> 24px). Medido: a cadeia de snaps do `useAutoScroll` termina, a mídia mede depois e
   a conversa abria com a última mensagem escondida 80px abaixo da dobra, sem ninguém
   reancorar (mesmo teste, asserção `gaps de abertura`). Com a exceção, a folga aparece por
   1–2 frames e fecha.

A estimativa de `estimateThreadRowSize` para imagem (356 mobile / 372 desktop) continua a
corresponder à moldura QUADRADA de antes do load — é a caixa que a linha realmente ocupa no
primeiro layout, por isso não foi mexida.

### 2026-11-16 (parte 3) — Legenda e hora da mídia

- Legenda de foto/vídeo perdeu a faixa mais escura (`color-mix(... 12% preto)`): fica no mesmo
  fundo da bolha, como no WhatsApp. `padding-right` subiu para 62px — com 56px a última
  palavra encostava na hora.
- Hora+tiques da mídia COM legenda: era uma cápsula preta com blur (desenhada para ficar POR
  CIMA da foto) em cima de um fundo sólido. Agora é texto discreto (`--wa-text-muted`).
- Hora da mídia SEM legenda: o chip saiu do canto SUPERIOR direito para o INFERIOR direito.
  No topo tapava o assunto da foto e disputava o canto com a setinha do menu
  (`.wa-msgMenuBtn--top`, também em top/right). Figurinha continua com o chip no topo.

### 2026-11-25 — Abertura/leitura sem salto com mídia real (4.ª rodada)

Resumo das regras (detalhe e medições em
[14-CONVENCOES-E-INVARIANTES.md](14-CONVENCOES-E-INVARIANTES.md), "4.ª rodada"):

- `ConversaMessageVirtualList` resolve o scroller pelo ref do pai **ou** pelo `parentElement` da
  raiz (`resolveThreadScroller`); a 1.ª `scrollMargin` de cada montagem é síncrona.
- Deslize da moldura de mídia (foto, vídeo, miniatura de link) é por ESTADO (`data-frame-glide` no
  scroller + `data-ar-glide` por moldura), com fila e duração proporcional ao trecho mais íngreme
  da altura; a janela `data-media-glide` (3,5s) ficou só para mensagem nova.
- Figurinha tem caixa fixa (160px desktop / 120px celular); estimativa da linha 164/124.
- Foto pendente: anel de carregamento após 600ms e vigia de 15s (`IMAGE_STALL_MS`): passa para a
  próxima fonte ou mostra "Demorando — tentar de novo" sem cancelar o download em curso.
- Desktop: RO no `.wa-messages` compensa linhas do cabeçalho que entram/saem com a conversa à
  vista (etiquetas, "digitando…"). Celular fica de fora (teclado/visualViewport).
- `glideThreadToBottom`/`smoothScrollThreadToBottom` devolvem `null` quando terminam na hora
  (reduzir movimento); `maxStepPx` aceita função.

## Pix (01/12/2026)

- O cartão Pix não mostrava hora nem tiques (`inlineMeta` sem linha de texto onde embutir): agora usa a
  meta flutuante, em linha própria (`isPixCard` em `bubbleClassify.js`).
- Envio: `usePixConfig` posta direto (a configuração é lida no servidor). `pixActionBusy` é por
  conversa. Falha do UltraMSG (`ok: true` + `status: erro`) e queda de rede aparecem como erro.
- `reply_meta.pix.enviado_como === "texto"` / `reserva_de`: a bolha diz que a chave foi em texto.
- `fetchPixConfigIfNeeded` devolve `false` em erro e `null` em "não configurado": não abrir o
  formulário vazio em erro (salvar apagaria a chave existente).
- Validação da chave em `utils/pixKey.js` (espelha o backend). E2E: `e2e/pix.spec.js`.
