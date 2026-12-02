import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { shallow } from "zustand/shallow";
import { Pin as PinIcon } from "lucide-react";
import ConfirmDialog from "../components/feedback/ConfirmDialog";
import { formatDiaCurtoEmpresa, formatHoraEmpresa } from "../utils/companyTimezone";
import { useCompanyTimezoneVersion } from "../utils/useCompanyTimezone";
import { useConversaStore, getMessageListReactKey, isPendingOutgoingTemp } from "./conversaStore";
import {
  enviarMensagem,
  excluirMensagem,
  editarMensagem,
  reenviarMidiaFalha,
  reenviarTextoFalha,
} from "./conversaService";
import {
  isGroupConversation,
  getStatusAtendimentoEffective,
  isClosedAttendance,
  isConversaModoSimplesAtiva,
  resolveContactMetaFromMessage,
} from "../utils/conversaUtils";
import "./conversa.css";
/* Barra de ações, alvos de toque e acabamento — todos os utilizadores. */
import "./conversa.polish.css";
/* Pele WhatsApp do modo simples — tem de carregar depois das duas de cima. */
import "./conversa.whatsapp.css";
import "../styles/zap-animations.css";
import {
  classifyOutboundAxiosError,
  shouldShowOutboundToast,
  OUTBOUND_ERROR_KIND,
} from "./outboundSendError";
import {
  enqueueOutboxText,
  isBrowserOffline,
  removeFromOutbox,
  OUTBOX_MODO_INCERTO,
  OUTBOX_EM_VOO_MS,
} from "./offlineOutbox";
import { pokeOutboxAutoFlush, scheduleOutboxAutoFlush } from "./outboxAutoFlush";
import { useAuthStore } from "../auth/authStore";
import { canAssumir, canCriarOrcamento, canNotaInterna, canReabrir, canTag, canTransferirSetorConversa } from "../auth/permissions";
import "../atendimento/atendentes.css";
import { criarNotaInterna } from "./conversaService";
import {
  abrirConversaPorTelefone,
  conversaFromContatoResponse,
  resolveWhatsappInstanceIdForSharedContact,
} from "../chats/chatService";
import { getSocket } from "../socket/socket";
import { scheduleAfterInitialPaint } from "../chats/scheduleAfterInitialPaint";
import { saveReplyMeta } from "./replyMeta";
import { saveComposerDraft } from "./composerDraftStore";
import {
  buildOptimisticOutgoingMessage,
  bumpChatListWithOptimisticMessage,
  applyModoSimplesClienteOnOutgoingSend,
  shouldAutoAssumirOnOutgoingSend,
  buildOutgoingStatusOptimisticPatch,
  shouldMoveSearchedConversationToMinhaFila,
  isConversaJaVinculadaAoUsuario,
  isChatListSearchActive,
  resolveConversaParaMinhaFila,
  requestMinhaFilaAposEnvioDaBusca,
  normalizeTextSendApiToMessage,
  legendaParaReenvioLocal,
} from "./conversaOptimisticMessage";
import {
  isNearBottom,
  captureMessagesScrollAnchor,
  restoreMessagesScrollAnchor,
} from "./scrollUtils";
import ConversaThread from "./ConversaThread";
import ConversaComposer from "./ConversaComposer";

import {
  safeString,
  isOutgoingMessage,
  isImageFile,
  isVideoFile,
  isEditableImageForSend,
  isArquivoBloqueadoWhatsApp,
  mensagemArquivoBloqueadoWhatsApp,
  getMediaUrl,
  fileToPreviewURL,
  isRichMediaMessage,
  copyTextToClipboard,
} from "./utils/conversaViewHelpers";
import { buildMensagensComSeparadores } from "./utils/buildMensagensComSeparadores";
import {
  snippetFromMsg,
  buildReplyMetaForPersist,
  replySnippetDisplay,
  getReplySenderLabel,
} from "./utils/conversaMessageDisplay";
import {
  normalizeDepartamentoIdForAccess,
  getUserDepartamentoIdSet,
} from "./utils/conversaAccessHelpers";
import { buildEscapeEntries, runFirstActiveEscape } from "./utils/conversationEscapeOrder";
import { INTERNAL_NOTE_MAX_LEN } from "./internalNote";
import {
  getEditableComposerText,
  isMediaCaptionEditTipo,
  isInternalNoteEditTipo,
  CAPTION_EDIT_MAX_LEN,
  TEXT_EDIT_MAX_LEN,
  EDIT_WINDOW_MS,
  parseCriadoEmMs,
  MEDIA_PLACEHOLDER_TEXTS,
  isPlaceholderCaptionText,
} from "./bubble/utils/bubbleClassify";
import Bubble from "./ConversaBubble";
import { useConversationToast } from "./hooks/useConversationToast";
import { usePendingOutgoingLifecycle } from "./hooks/usePendingOutgoingLifecycle";
import { useConversationHeaderIdentity } from "./hooks/useConversationHeaderIdentity";
import { useConversationReactions } from "./hooks/useConversationReactions";
import { useConversationSelection } from "./hooks/useConversationSelection";
import { useConversationThreadActions } from "./hooks/useConversationThreadActions";
import { useConversationOutboundMedia } from "./hooks/useConversationOutboundMedia";
import { useMediaReplyQuote } from "./hooks/useMediaReplyQuote";
import { useConversationFileDrop } from "./hooks/useConversationFileDrop";
import { useAutoScroll, snapThreadToBottom, smoothScrollThreadToBottom, glideThreadToBottom } from "./hooks/useAutoScroll";
import { useMobileKeyboardViewport } from "./hooks/useMobileKeyboardViewport";
import { useHeaderHeightVar } from "./hooks/useHeaderHeightVar";
import { useGlobalHotkeys } from "./hooks/useGlobalHotkeys";
import { useForwardFlow } from "./hooks/useForwardFlow";
import { useMediaViewer } from "./hooks/useMediaViewer";
import { useAddToGroup } from "./hooks/useAddToGroup";
import { useConversationCall } from "./hooks/useConversationCall";
import { useConversationSearch } from "./hooks/useConversationSearch";
import { useConversationTimeline } from "./hooks/useConversationTimeline";
import { useConversationParticipants } from "./hooks/useConversationParticipants";
import { useConversationDepartments } from "./hooks/useConversationDepartments";
import { useConversationTags } from "./hooks/useConversationTags";
import { usePixConfig } from "./hooks/usePixConfig";
import { useShareContact } from "./hooks/useShareContact";
import { useShareLocation } from "./hooks/useShareLocation";
import { useSendPoll } from "./hooks/useSendPoll";
import { useSendCatalog } from "./hooks/useSendCatalog";
import { Suspense } from "react";
import { lazyWithRetry } from "../runtime/lazyWithRetry";
// Lazy como os demais modais (ConversaViewOverlays): fora do chunk crítico da thread.
const CatalogPickerModal = lazyWithRetry(() => import("./components/CatalogPickerModal"));
// Ajuda de atalhos: raramente aberta, não entra no chunk da thread.
const ShortcutsOverlay = lazyWithRetry(() => import("./components/ShortcutsOverlay"));
import useContactPresence from "./hooks/useContactPresence";
import { formatContactPresenceLabel } from "./utils/contactPresenceFormat";
import ConversaSelectionBar from "./components/ConversaSelectionBar";
import PendingMediaPreview from "./components/PendingMediaPreview";
import ConversaHeader from "./components/ConversaHeader";
import ConversaViewOverlays from "./components/ConversaViewOverlays";
import ConversaTimelinePanel from "./components/ConversaTimelinePanel";
import ConversaDropOverlay from "./components/ConversaDropOverlay";
import ThreadOpeningVeil from "./components/ThreadOpeningVeil";

import { useChatStore, getChatByIdFromStore } from "../chats/chatsStore";
import { useMatchMedia } from "../hooks/useMatchMedia";
import EmptyState from "../components/feedback/EmptyState";
import ConversaLoadingScreen from "./ConversaLoadingScreen";
import { closeSelectedConversation } from "../atendimento/closeSelectedConversation";
import "../components/feedback/empty-state.css";
import "../components/feedback/skeleton.css";
import "../components/feedback/toast.css";




/* =========================================================
   ConversaView — coordenador
========================================================= */

/**
 * Prazo para a máscara de abertura esperar a lista do servidor quando a conversa abriu pelo
 * cache. Cobre a latência típica do GET /chats/:id; passado isto, revela o cache (melhor uma
 * mensagem nova entrar depois do que a conversa ficar em branco).
 */
const OPEN_FRESH_WAIT_MAX_MS = 0;
/* Era 850ms: a conversa esperava o servidor para aparecer. Agora (0 = desligado) mostra na hora
   o que já tinha e, se o servidor trouxer mensagens novas, elas entram deslizando (snapIfStickBottom, janela de
   deslize) — como mensagem chegando em tempo real, sem "pulo" (19/11/2026). */

/** Identidade do conteúdo da thread para o snapIfStickBottom: total + última mensagem. */
function threadContentKey(list) {
  const arr = Array.isArray(list) ? list : [];
  const last = arr.length ? arr[arr.length - 1] : null;
  return last ? `${arr.length}:${String(last.tempId ?? last.id ?? last.whatsapp_id ?? "")}` : "0:";
}

/** Marcador de mídia no "Copiar" de várias mensagens (mídia sem legenda). */
const MARCA_MIDIA_COPIA = {
  imagem: "[foto]",
  image: "[foto]",
  video: "[vídeo]",
  "vídeo": "[vídeo]",
  sticker: "[figurinha]",
  audio: "[áudio]",
  voice: "[áudio]",
  ptt: "[áudio]",
};
const TIPOS_ARQUIVO_COPIA = new Set(["arquivo", "documento", "document", "file"]);

/**
 * Corpo de uma linha do "Copiar" de várias mensagens (27/11/2026). Antes usava o resumo da
 * prévia (snippetFromMsg): cortava em 80 caracteres com "…" e trocava qualquer texto entre
 * parênteses do usuário — "(risos)" virava "[risos]". Agora o texto vai inteiro e sem
 * reescrita; mídia leva a legenda ou, sem ela, um marcador ("[foto]", "[arquivo: nome]").
 */
function textoDaMensagemParaCopia(m) {
  const tipo = String(m?.tipo || "").toLowerCase();
  const corpo = String(m?.texto ?? m?.conteudo ?? "").trim();
  const ehArquivo = TIPOS_ARQUIVO_COPIA.has(tipo);
  const marca = ehArquivo
    ? `[arquivo: ${String(m?.nome_arquivo || "").trim() || "arquivo"}]`
    : MARCA_MIDIA_COPIA[tipo] || "";
  if (marca) {
    const semLegenda =
      !corpo ||
      MEDIA_PLACEHOLDER_TEXTS.has(corpo.toLowerCase()) ||
      isPlaceholderCaptionText(corpo, m?.nome_arquivo);
    return semLegenda ? marca : corpo;
  }
  if (tipo === "location") {
    const lm = m?.location_meta && typeof m.location_meta === "object" ? m.location_meta : null;
    const n = safeString(lm?.nome);
    const e = safeString(lm?.endereco);
    const linha = n && e ? `${n} • ${e}` : n || e;
    return linha ? `[localização] ${linha}` : corpo || "[localização]";
  }
  // Cartão de contato: o texto cru é o vCard — vale o nome resolvido.
  const contato = resolveContactMetaFromMessage(m);
  if (contato?.nome) return `[contato] ${contato.nome}`;
  return corpo || String(snippetFromMsg(m) || "");
}

function ConversaViewBody() {
  const {
    conversa,
    mensagens,
    loading,
    loadError,
    loadingMore,
    hasMore,
    cursor,
  } = useConversaStore(
    (s) => ({
      conversa: s.conversa,
      mensagens: s.mensagens,
      loading: s.loading,
      loadError: s.loadError,
      loadingMore: s.loadingMore,
      hasMore: s.hasMore,
      cursor: s.cursor,
    }),
    shallow
  );

  const { tags, atendimentos, atendimentosLoading } = useConversaStore(
    (s) => ({
      tags: s.tags,
      atendimentos: s.atendimentos,
      atendimentosLoading: s.atendimentosLoading,
    }),
    shallow
  );

  const selectedId = useConversaStore((s) => s.selectedId);
  const setSelectedId = useConversaStore((s) => s.setSelectedId);
  /** Aberta pelo cache e o GET de abertura ainda não chegou (ver conversaStore). */
  const openRefreshPendingId = useConversaStore((s) => s.openRefreshPendingId);

  /** Só a entrada da conversa atual — e como CHAVE primitiva: setTyping cria um objeto novo
   *  a cada typing_start, e devolver o objeto re-renderizava o coordenador inteiro por evento. */
  const typingKey = useConversaStore((s) => {
    const id = s.conversa?.id ?? s.selectedId;
    if (id == null || id === "") return "";
    const t = s.typing[String(id)];
    if (!t) return "";
    return `${t.usuario_id ?? ""}|${t.expiresAt == null || t.expiresAt > Date.now() ? 1 : 0}`;
  });

  /** Presença já formatada em primitivos + igualdade por valor — `updatedAt` novo no payload
   *  não re-renderiza se o rótulo exibido não mudou. */
  const contactPresenceFmt = useConversaStore(
    (s) => {
      const id = s.conversa?.id ?? s.selectedId;
      const p = id == null || id === "" ? null : s.contactPresence?.[String(id)] ?? null;
      return formatContactPresenceLabel(p);
    },
    (a, b) =>
      a === b ||
      (!!a && !!b && a.text === b.text && a.kind === b.kind && Boolean(a.animate) === Boolean(b.animate))
  );

  const {
    refresh,
    loadMore,
    carregarConversa,
    anexarMensagem,
    anexarMensagemImediata,
    reconciliarMensagem,
    marcarMensagemApagadaParaTodos,
    removerMensagem,
    removerMensagemTemp,
    marcarMensagemTempErro,
    marcarMensagemEnvioIncerto,
    marcarMensagemAguardandoConexao,
    applyPendingOutgoingWatchdog,
    carregarAtendimentos,
    clearTyping,
    assumirConversa,
    reabrirConversa,
    setTags,
  } = useConversaStore(
    (s) => ({
      refresh: s.refresh,
      loadMore: s.loadMore,
      carregarConversa: s.carregarConversa,
      anexarMensagem: s.anexarMensagem,
      anexarMensagemImediata: s.anexarMensagemImediata,
      reconciliarMensagem: s.reconciliarMensagem,
      marcarMensagemApagadaParaTodos: s.marcarMensagemApagadaParaTodos,
      removerMensagem: s.removerMensagem,
      removerMensagemTemp: s.removerMensagemTemp,
      marcarMensagemTempErro: s.marcarMensagemTempErro,
      marcarMensagemEnvioIncerto: s.marcarMensagemEnvioIncerto,
      marcarMensagemAguardandoConexao: s.marcarMensagemAguardandoConexao,
      applyPendingOutgoingWatchdog: s.applyPendingOutgoingWatchdog,
      carregarAtendimentos: s.carregarAtendimentos,
      clearTyping: s.clearTyping,
      assumirConversa: s.assumirConversa,
      reabrirConversa: s.reabrirConversa,
      setTags: s.setTags,
    }),
    shallow
  );

  const user = useAuthStore((s) => s.user);
  const myUserId = user?.id != null && user.id !== "" ? String(user.id) : null;
  const podeTransferirSetor = canTransferirSetorConversa(user);
  const podeGerenciarTags = canTag(user);
  const mostrarEnviarCrm = user?.crm_habilitado !== false;
  const headerCompact = useMatchMedia("(max-width: 640px)");
  /** Tablet atendimento: mesmo padrão do mobile — correção no menu (+), barra em uma linha */
  const atendimentoTabletComposer = useMatchMedia("(min-width: 740px) and (max-width: 1024px)");
  /** Cabeçalho compacto (toolbar ⋯ + ações inline) — mobile e tablet; desktop largo mantém fileira completa */
  const headerAtendCompact = headerCompact || atendimentoTabletComposer;
  /** Bolhas: long press + folha de opções; barra de seleção premium (sem alterar desktop largo). */
  const compactMessageUx = headerCompact || atendimentoTabletComposer;
  /* Correção automática inline (com o rótulo "Correção automática") só cabe com folga
     no desktop largo. Abaixo de 1024px o rótulo espremia a barra e o textarea quebrava
     letra a letra — nesses casos o toggle vai para o menu (+). Cobre o vão 641–739px
     que antes ainda mostrava o toggle inline. */
  /** Mobile/tablet: tecla Retorno do teclado virtual insere nova linha; enviar só pelo botão (evita enterKeyHint=send esconder o enter). */
  const composerEnterInsertsNewline = headerCompact || atendimentoTabletComposer;
  const composerAppendQueue = useConversaStore((s) => s.composerAppendQueue);
  const clearComposerAppendQueue = useConversaStore((s) => s.clearComposerAppendQueue);
  const queueComposerAppend = useConversaStore((s) => s.queueComposerAppend);

  const modoSimplesAtivo = useMemo(
    () => isConversaModoSimplesAtiva(conversa, user),
    [conversa, user, user?.atendimento_modo_simples, conversa?.atendimento_modo_simples]
  );

  /* Modo simples: o interruptor de correção sai do composer para o menu de anexos
     em qualquer largura — no desktop ele ficava inline, ao lado do campo de texto.
     26/11/2026: em TODAS as larguras — o interruptor "Correção/A" na barra do composer era o
     item mais enigmático e poluía a linha de digitação (preferência que se ajusta uma vez).
     Continua no menu (+), com o mesmo efeito. */
  const autocorrectToggleInMenu = true;

  const conversaElegivelAutoAssumir = useMemo(() => {
    if (modoSimplesAtivo) return false;
    if (!user?.id || !conversa?.id) return false;
    if (!canAssumir(user)) return false;
    if (isGroupConversation(conversa)) return false;
    if (isClosedAttendance(conversa)) return false;
    if (conversa?.mensagens_bloqueadas) return false;

    const atendenteId = conversa?.atendente_id ?? null;
    const departamentoId = normalizeDepartamentoIdForAccess(conversa?.departamento_id);
    const semAtendente = atendenteId == null || atendenteId === "";
    const userRole = String(user?.role || user?.perfil || "").toLowerCase();
    const isPrivileged = userRole === "admin" || userRole === "supervisor";
    const userDepIds = getUserDepartamentoIdSet(user);
    const podeVerSetor =
      isPrivileged ||
      !departamentoId ||
      userDepIds.has(departamentoId);

    return semAtendente && podeVerSetor;
  }, [
    modoSimplesAtivo,
    user,
    user?.id,
    user?.role,
    user?.perfil,
    user?.departamento_id,
    user?.departamento_ids,
    user?.departamentos,
    conversa?.id,
    conversa?.remoteJid,
    conversa?.telefone,
    conversa?.phone,
    conversa?.is_group,
    conversa?.isGroup,
    conversa?.tipo,
    conversa?.status_atendimento_real,
    conversa?.status_atendimento,
    conversa?.mensagens_bloqueadas,
    conversa?.atendente_id,
    conversa?.departamento_id,
  ]);

  const conversaElegivelAutoReabrir = useMemo(() => {
    if (!user?.id || !conversa?.id) return false;
    if (!canReabrir(user)) return false;
    if (isGroupConversation(conversa)) return false;
    if (!isClosedAttendance(conversa)) return false;
    if (conversa?.mensagens_bloqueadas) return false;
    return true;
  }, [
    user,
    user?.id,
    user?.role,
    user?.perfil,
    conversa?.id,
    conversa?.remoteJid,
    conversa?.telefone,
    conversa?.phone,
    conversa?.is_group,
    conversa?.isGroup,
    conversa?.tipo,
    conversa?.status_atendimento_real,
    conversa?.status_atendimento,
    conversa?.mensagens_bloqueadas,
  ]);

  // Hook de participantes — antes de podeEnviar pois co-atendentes também podem enviar
  const {
    atendentesParticipantes,
    totalAtendentes,
    reloadAtendentes,
    atendentesCarregados,
    atendentesErro,
    atendentesModalOpen,
    setAtendentesModalOpen,
    handleOpenAdicionarAtendente,
  } = useConversationParticipants({ conversa });

  const podeEnviar = useMemo(() => {
    if (!user?.id || !conversa?.id) return false;
    /** Grupos: qualquer usuário pode enviar sem assumir atendimento (modelo WhatsApp). */
    if (isGroupConversation(conversa)) return true;
    if (isClosedAttendance(conversa)) return conversaElegivelAutoReabrir;
    if (conversa?.mensagens_bloqueadas) return false;
    const userRole = String(user?.role || user?.perfil || "").toLowerCase();
    const atendenteId = conversa?.atendente_id ?? null;
    if (atendenteId == null || atendenteId === "") {
      if (user?.atendimento_modo_simples === true || conversa?.atendimento_modo_simples === true) {
        const departamentoId = normalizeDepartamentoIdForAccess(conversa?.departamento_id);
        const isPrivileged = userRole === "admin" || userRole === "supervisor";
        const userDepIds = getUserDepartamentoIdSet(user);
        return isPrivileged || !departamentoId || userDepIds.has(departamentoId);
      }
      return conversaElegivelAutoAssumir;
    }
    // Principal, admin (sem roubar a conversa) ou co-atendente ativo
    if (String(atendenteId) === String(user.id)) return true;
    if (userRole === "admin") return true;
    return atendentesParticipantes.some(
      (p) => p.tipo === "participante" && Number(p.usuario_id) === Number(user.id)
    );
  }, [
    user?.id,
    user?.role,
    user?.perfil,
    user?.atendimento_modo_simples,
    conversa?.id,
    conversa?.atendimento_modo_simples,
    conversa?.remoteJid,
    conversa?.telefone,
    conversa?.phone,
    conversa?.is_group,
    conversa?.isGroup,
    conversa?.tipo,
    conversa?.status_atendimento_real,
    conversa?.status_atendimento,
    conversa?.mensagens_bloqueadas,
    conversa?.atendente_id,
    conversa?.departamento_id,
    conversaElegivelAutoAssumir,
    conversaElegivelAutoReabrir,
    atendentesParticipantes,
  ]);

  const [sending, setSending] = useState(false);
  /** Conversa cujo snap de abertura já assentou (máscara derivada — ver `threadOpening`). */
  const [openSnapDoneKey, setOpenSnapDoneKey] = useState(null);
  const threadOpeningRef = useRef(false);
  const sendingCountRef = useRef(0);
  const setSendingTracked = useCallback((active) => {
    if (active) {
      sendingCountRef.current += 1;
      setSending(true);
    } else {
      sendingCountRef.current = Math.max(0, sendingCountRef.current - 1);
      if (sendingCountRef.current === 0) setSending(false);
    }
  }, []);

  const { toast, setToast, showToast } = useConversationToast();

  const [pendingFile, setPendingFile] = useState(null);
  const [pendingPreview, setPendingPreview] = useState(null);
  const [pendingSendOptions, setPendingSendOptions] = useState({});
  /** Legenda opcional digitada no preview (apenas imagem/vídeo, estilo WhatsApp). */
  const [pendingCaption, setPendingCaption] = useState("");
  const pendingCaptionRef = useRef(null);
  const mediaPreviewRootRef = useRef(null);
  const pendingBlobUrlRef = useRef(null);
  const pendingConversaIdRef = useRef(null);
  const confirmSendLockRef = useRef(false);
  /**
   * Cópia de trabalho da foto (teto de envio). Fica em ref, e NÃO em
   * `pendingFile`, de propósito: trocar `pendingFile` reexecuta os efeitos de
   * foco do `PendingMediaPreview` e, na janela entre a abertura e a cópia
   * ficar pronta, o foco podia pular para o "X" no desktop. `pendingFile`
   * segue sendo o arquivo original — é o que o botão "Original" envia.
   */
  const pendingWorkFileRef = useRef(null);
  /** Geração do preview: descarta cópia de trabalho de uma foto já trocada. */
  const mediaPrepareGenerationRef = useRef(0);
  /** Evita POST duplicado do mesmo arquivo (double-click / Enter + botão). */
  const arquivoEnvioInFlightRef = useRef(new Set());
  /** Fila FIFO de envio de áudios: cada gravação envia em sequência (ordem preservada). */
  const enviarAudioQueueRef = useRef(Promise.resolve());
  /**
   * Retenção transitória do File por tempId → { file, tipo, attempts } durante o envio inicial.
   * O retry manual usa o mensagem_id e o arquivo persistido no servidor. Removido ao confirmar
   * o envio ou o retry; limpo ao desmontar.
   */
  const audioRetryFilesRef = useRef(new Map());
  /** Evita clique duplo no retry manual da mesma mensagem enquanto o endpoint responde. */
  const audioRetryRequestInFlightRef = useRef(new Set());
  useEffect(() => {
    const retidos = audioRetryFilesRef.current;
    const retries = audioRetryRequestInFlightRef.current;
    return () => {
      retidos.clear();
      retries.clear();
    };
  }, []);

  const messagesContainerRef = useRef(null);
  const shouldStickToBottomRef = useRef(true);
  /** Meta do último snap via ResizeObserver — evita reancorar em ticks de status. */
  const lastResizeSnapMetaRef = useRef({ contentKey: null, scrollHeight: 0 });
  /* Molduras de foto/vídeo/link em transição agora (`--wa-media-ar-anim`). Conjunto de elementos,
     não contador (revisão 25/11/2026): uma linha que desmonta no meio do deslize nunca entregava
     o transitionend ao scroller e o contador ficava > 0 até trocar de conversa. Elementos
     desconectados saem na leitura. */
  const mediaGlideTargetsRef = useRef(new Set());
  const isMediaGlideActive = useCallback(() => {
    const set = mediaGlideTargetsRef.current;
    for (const t of set) if (!t.isConnected) set.delete(t);
    return set.size > 0;
  }, []);
  const messagesLastScrollTopRef = useRef(0);
  /** Botão "ir para recentes": visível quando o utilizador está lendo histórico (longe do fim). */
  const [showScrollToRecent, setShowScrollToRecent] = useState(false);
  const scrollToRecentVisibleRef = useRef(false);
  /*
   * Quantas mensagens chegaram enquanto o atendente lê histórico. O botão de recentes já
   * existia, mas aparecia igual com ou sem mensagem nova — quem subiu para conferir um dado
   * não sabia que o cliente tinha respondido. O número vive aqui (e não num estado da
   * thread) porque só o botão o pinta; `ConversaView` já re-renderiza ao chegar mensagem,
   * por isso não acrescenta render nenhum ao caminho quente.
   */
  const [scrollRecentNovas, setScrollRecentNovas] = useState(0);
  const scrollRecentNovasRef = useRef(0);
  const prevLastMsgKeyRecentRef = useRef(null);
  /* Espelho da última mensagem: o efeito precisa dela no rAF sem assinar `mensagens`
     (assinar re-corria o efeito a cada patch de status, não só quando chega mensagem). */
  const lastMsgForRecentRef = useRef(null);
  /** Gravação ativa: mantém a âncora ao fim quando o teclado fecha ao iniciar a gravação. */
  const recordingActiveRef = useRef(false);
  const recordingSnapCleanupRef = useRef(null);
  /** Bloqueia snap automático ao fundo (Assumir, etc.). */
  const suppressAutoScrollRef = useRef(false);
  /** Enquanto o utilizador arrasta o thread (touch), bloqueia reancoragem programática. */
  const userScrollLockRef = useRef(false);
  const userScrollUnlockTimerRef = useRef(0);
  /**
   * Salto programático (busca na conversa / resposta). Enquanto verdadeiro, o snap
   * ao fim não pode reancorar: o clique parte do fundo e, sem isto, a vista vai
   * até a mensagem e volta ao final.
   */
  const jumpHoldRef = useRef(false);
  /** Cancelador da animação "ir para recentes" (null = parada). */
  const smoothScrollCancelRef = useRef(null);
  const jumpHoldTimerRef = useRef(0);
  const userInterruptedOpenSnapRef = useRef(false);
  const cancelOpenSnapPendingRef = useRef(null);
  const messagesScrollPreserveSnapRef = useRef(null);
  const [showClienteSide, setShowClienteSide] = useState(false);
  const [showProdutosPanel, setShowProdutosPanel] = useState(false);
  /**
   * Orçamento WM (doc 36, D8): drawer PRÓPRIO, irmão do painel de produtos — nunca uma aba
   * dele, porque aquele painel também abre pela lista de conversas, sem `conversa_id`.
   */
  const [showOrcamentoDrawer, setShowOrcamentoDrawer] = useState(false);

  const userRole = String(user?.role || user?.perfil || "").toLowerCase();
  const canConsultarProdutos = ["admin", "supervisor", "atendente"].includes(userRole);
  /**
   * Gate do orçamento: flag da empresa (`user.orcamento_wm_habilitado`, vinda do login/`/me`)
   * E a permissão pontilhada do catálogo. Resolve-se aqui, uma vez, e desce resolvido para o
   * cabeçalho e para o overlay — o backend continua fail-closed de qualquer maneira.
   */
  const canCriarOrcamentoWm = canCriarOrcamento(user);
  const canVerSyncProdutos = ["admin", "supervisor"].includes(userRole);
  const canSincronizarProdutos = userRole === "admin";

  // ações estilo WhatsApp: responder, encaminhar, fixar, favoritar, selecionar, apagar, editar
  const [replyTo, setReplyTo] = useState(null);
  const [editingMessage, setEditingMessage] = useState(null);
  const [editSaving, setEditSaving] = useState(false);
  const editDraftBackupRef = useRef(null);
  const editingMessageRef = useRef(null);
  editingMessageRef.current = editingMessage;
  const handleSaveEditRef = useRef(null);

  const [msgInfoOpen, setMsgInfoOpen] = useState(false);
  const [msgInfo, setMsgInfo] = useState(null);

  const bottomRef = useRef(null);
  const virtualThreadRef = useRef(null);
  const composerRef = useRef(null);
  const mensagensComSeparadoresRef = useRef([]);
  const waShellRef = useRef(null);
  const waHeaderRef = useRef(null);
  const sendCrmRef = useRef(null);
  const zapSeenMsgKeysRef = useRef(new Set());
  const zapMsgsInitialPassRef = useRef(true);
  const zapPassConversaIdRef = useRef(null);

  const focusMessageInput = useCallback(({ force = false, caretEnd = false } = {}) => {
    composerRef.current?.focusInput?.({ force, caretEnd });
  }, []);

  const composerTextareaHeightRef = useRef({ threadKey: null, height: 0 });

  /**
   * Quando o textarea ganha uma linha, a viewport das mensagens encolhe. Como o thread
   * desliga o scroll anchoring nativo, preservamos explicitamente a âncora inferior antes
   * do paint. Ao limpar/enviar, a viewport cresce; reancoramos aqui também para não
   * expor um espaço temporário no rodapé até o efeito de auto-scroll seguinte.
   */
  const handleComposerTextMetrics = useCallback(({ height, threadKey, cleared } = {}) => {
    const nextThreadKey = threadKey == null ? null : String(threadKey);
    const nextHeight = Math.max(0, Number(height) || 0);
    const previous = composerTextareaHeightRef.current;

    if (previous.threadKey !== nextThreadKey) {
      composerTextareaHeightRef.current = { threadKey: nextThreadKey, height: nextHeight };
      return;
    }

    composerTextareaHeightRef.current = { threadKey: nextThreadKey, height: nextHeight };
    if (userScrollLockRef.current || !shouldStickToBottomRef.current) return;
    /* Deslize programático em curso: ele recalcula o fundo a cada frame e termina com um snap
       mínimo — um snap seco aqui o cortava (revisão 25/11/2026). */
    if (smoothScrollCancelRef.current) return;

    const heightChanged = nextHeight !== previous.height;
    if (!heightChanged && !cleared) return;

    const container = messagesContainerRef.current;
    if (!container) return;
    try {
      container.scrollTop = container.scrollHeight;
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    const currentBlobUrl = pendingPreview || null;
    pendingBlobUrlRef.current = currentBlobUrl;

    return () => {
      if (currentBlobUrl && String(currentBlobUrl).startsWith("blob:")) {
        try {
          URL.revokeObjectURL(currentBlobUrl);
        } catch {
          /* ignore */
        }
      }
    };
  }, [pendingPreview]);

  const conversaId = conversa?.id || null;

  const { localReactions, reactionLoading, handleSendReaction, handleRemoveReaction } =
    useConversationReactions({ conversaId, showToast });

  usePendingOutgoingLifecycle({
    conversaId,
    refresh,
    showToast,
    applyPendingOutgoingWatchdog,
  });

  const onConversationChange = useCallback(() => {
    setReplyTo(null);
    const backup = editDraftBackupRef.current;
    if (backup?.conversaId != null) {
      saveComposerDraft(backup.conversaId, backup.text ?? "");
    }
    editDraftBackupRef.current = null;
    setEditingMessage(null);
    setEditSaving(false);
    lastResizeSnapMetaRef.current = { contentKey: null, scrollHeight: 0 };
  }, []);

  const {
    selectMode,
    selectedMsgIds,
    selectModeAnchorRef,
    forwardSelectIntent,
    setForwardSelectIntent,
    pinnedIds,
    pinnedSet,
    starredSet,
    selectedSet,
    orderedSelectedIds,
    togglePin,
    toggleStar,
    startSelect,
    toggleSelected,
    deselectIds,
    exitSelectMode,
  } = useConversationSelection({
    conversaId,
    messagesContainerRef,
    showToast,
    onConversationChange,
  });

  const debugMessageBoundary = useCallback((event, payload = {}) => {
    if (!import.meta?.env?.DEV) return;
    console.debug(`[message-boundary] ${event}`, payload);
  }, []);

  /** Enquanto `carregarConversa` limpa `conversa`, `selectedId` mantém o chat — necessário para scroll até à última mensagem não falhar a meio do load. */
  const scrollThreadId =
    selectedId != null && selectedId !== "" ? selectedId : conversaId;

  /*
   * Máscara de abertura no mesmo render da troca de conversa (padrão React: ajustar state
   * durante o render quando a identidade muda). O antigo useLayoutEffect só marcava
   * threadOpening=true DEPOIS do primeiro commit — com cache hit o utilizador via 1 frame
   * no topo (lista remontada em scrollTop=0) antes do snap, ou um blink da máscara.
   */
  const openingThreadKey =
    scrollThreadId != null && scrollThreadId !== ""
      ? String(scrollThreadId)
      : conversaId != null && conversaId !== ""
        ? String(conversaId)
        : null;
  /*
   * Máscara DERIVADA (16/11/2026): "abrindo" = há conversa e o snap dela ainda não assentou.
   * Antes era `setThreadOpening(true)` durante o render guardado por um ref mutado no mesmo
   * render. Quando o React descartava esse render (troca vinda do cache, num único `set` do
   * store), o setState perdia-se mas o ref ficava — a máscara nunca entrava e via-se a lista
   * no topo (scrollTop 0), depois o salto para o fim e o reajuste das medições (~140px).
   * Derivado de estado, não há render descartável que a deixe de fora: já vale no 1.º frame.
   */
  /*
   * Abertura pelo CACHE (17/11/2026): a thread do cache aparecia, e 100–700ms depois o GET de
   * abertura trocava a lista (mensagens novas desde a última visita, lote maior, no celular a
   * troca lista estática → virtual). Tudo isso acontecia já com a thread à vista — salto de
   * 36–166px medido frame a frame. Agora a máscara espera também a lista do servidor, com
   * prazo: API lenta não pode prender a conversa em branco (passado o prazo, revela o cache e
   * a lista nova entra como entraria uma mensagem).
   */
  const [freshWaitExpiredKey, setFreshWaitExpiredKey] = useState(null);
  const awaitingFresh =
    OPEN_FRESH_WAIT_MAX_MS > 0 &&
    openingThreadKey != null &&
    openRefreshPendingId != null &&
    String(openRefreshPendingId) === openingThreadKey &&
    freshWaitExpiredKey !== openingThreadKey;
  const awaitingFreshRef = useRef(awaitingFresh);
  awaitingFreshRef.current = awaitingFresh;
  const threadOpening =
    openingThreadKey != null && (openSnapDoneKey !== openingThreadKey || awaitingFresh);
  threadOpeningRef.current = threadOpening;
  /*
   * Véu de bolhas-fantasma só quando a conversa abriu SEM lista em mãos (26/11/2026). Com cache,
   * o esqueleto era um flash sobre conteúdo que já existe e pintava por cima das bolhas reais.
   * Travado por abertura (estado ajustado no render, padrão React — não ref): decidir por "lista
   * vazia agora" faria o véu sair quando o GET chega, com a thread ainda mascarada.
   */
  const hasListAtOpen = Array.isArray(mensagens) && mensagens.length > 0;
  const [veilDecision, setVeilDecision] = useState({ key: null, want: false });
  if (openingThreadKey != null && veilDecision.key !== openingThreadKey) {
    setVeilDecision({ key: openingThreadKey, want: !hasListAtOpen });
  }
  const veilWanted = veilDecision.key === openingThreadKey ? veilDecision.want : !hasListAtOpen;
  const openingThreadKeyRef = useRef(openingThreadKey);
  openingThreadKeyRef.current = openingThreadKey;
  /**
   * Só aceita `false` (snap assentou / fallback): marca a conversa ATUAL como aberta.
   * Enquanto a lista do servidor não chega, ignora: o snap que assentou foi o da lista do
   * cache — quando a lista nova chega, o useAutoScroll refaz o snap e chama de novo.
   */
  const setThreadOpening = useCallback((opening) => {
    if (opening) return;
    if (awaitingFreshRef.current) return;
    const key = openingThreadKeyRef.current;
    setOpenSnapDoneKey((prev) => (prev === key ? prev : key));
  }, []);
  useEffect(() => {
    /* Fechou a conversa: reabrir a mesma volta a mascarar até ao novo snap. */
    if (!openingThreadKey) setOpenSnapDoneKey(null);
    /* Cada abertura tem o seu prazo de espera pela lista do servidor. */
    setFreshWaitExpiredKey(null);
  }, [openingThreadKey]);
  useEffect(() => {
    if (!awaitingFresh || !openingThreadKey) return undefined;
    const key = openingThreadKey;
    const timer = window.setTimeout(() => setFreshWaitExpiredKey(key), OPEN_FRESH_WAIT_MAX_MS);
    return () => window.clearTimeout(timer);
  }, [awaitingFresh, openingThreadKey]);
  /*
   * Revelação: o conteúdo que fica à vista passa a ser a referência do snapIfStickBottom
   * (25/11/2026). Cobre a abertura em que nenhuma remedição chamou o snap sob a máscara: sem
   * isto a chave ficava nula e a 1.ª mudança de altura pós-revelação parecia "mensagem nova".
   * Só a chave — a altura antiga fica, para a próxima remedição real ainda reancorar.
   */
  useLayoutEffect(() => {
    if (threadOpening) return;
    const list = useConversaStore.getState().mensagens || [];
    lastResizeSnapMetaRef.current = {
      ...lastResizeSnapMetaRef.current,
      contentKey: threadContentKey(list),
    };
  }, [threadOpening]);

  /*
   * Reset no MESMO render da troca de conversa. O useLayoutEffect rodava depois do paint:
   * o 1º frame herdava isInitialPass=false da conversa anterior e as 2 últimas bolhas
   * animavam (parecia pulo ao entrar).
   */
  if (conversaId !== zapPassConversaIdRef.current) {
    zapPassConversaIdRef.current = conversaId;
    zapSeenMsgKeysRef.current = new Set();
    zapMsgsInitialPassRef.current = true;
  }

  useEffect(() => {
    setMessageSearchOpen(false);
  }, [conversaId]);

  /* Mobile: cabeçalho fixo (viewport) + padding no shell; teclado via visualViewport.
     Corpo extraído para o hook useMobileKeyboardViewport (mesmo comportamento). */
  /* Altura real do cabeçalho → `--wa-header-h` (painéis de busca/tags/setor/histórico). */
  useHeaderHeightVar(waShellRef, waHeaderRef);

  useMobileKeyboardViewport({
    conversaId,
    waShellRef,
    waHeaderRef,
    composerRef,
    messagesContainerRef,
    virtualThreadRef,
    shouldStickToBottomRef,
    userScrollLockRef,
    recordingActiveRef,
  });

  const typingKeySep = typingKey.lastIndexOf("|");
  const typingUserId = typingKeySep >= 0 ? typingKey.slice(0, typingKeySep) : "";
  const typingNotExpired = typingKeySep >= 0 && typingKey.slice(typingKeySep + 1) === "1";
  const isSomeoneTyping = Boolean(
    typingKey &&
    typingNotExpired &&
    (myUserId == null || typingUserId !== String(myUserId))
  );

  const isGroup = useMemo(() => isGroupConversation(conversa), [conversa]);
  // Fuso da empresa (Configuracoes -> Geral -> Estado): muda os separadores de data.
  const tzVersion = useCompanyTimezoneVersion();

  const podeAdicionarAtendente =
    ["admin", "supervisor", "atendente"].includes(userRole) &&
    !!conversaId &&
    !isGroup &&
    !isClosedAttendance(conversa);

  // Ver atendentes: visível mesmo quando conversa encerrada (para consultar participantes)
  const podeVerAtendentes =
    ["admin", "supervisor", "atendente"].includes(userRole) &&
    !!conversaId &&
    !isGroup;
  const podeAnotar = !isGroup && !!conversaId && canNotaInterna(user);

  const {
    fromChat,
    nome,
    avatar,
    avatarUrl,
    showAvatarImg,
    setAvatarImgError,
    badge,
    showPagamentoConcluidoBadge,
    headerCrmAtivoLayout,
    encerramentoAusenciaHint,
    whatsappInstanceLabel,
    conversaModoSimplesUi,
    isLidValue,
  } = useConversationHeaderIdentity({
    conversa,
    conversaId,
    isGroup,
    mensagens,
    user,
    modoSimplesAtivo,
  });

  const whatsappInstanceProvider =
    conversa?.whatsapp_instance_provider ?? fromChat?.whatsapp_instance_provider ?? null;

  // Identidade estável: objeto inline aqui quebrava o memo do ConversaHeader em TODO render
  // do coordenador (typing, toast, envio...).
  const labelsInstanceId = conversa?.whatsapp_instance_id ?? fromChat?.whatsapp_instance_id;
  const labelsChat = conversa?.telefone ?? fromChat?.telefone;
  const whatsappLabelsContext = useMemo(
    () => ({ instanceId: labelsInstanceId, chat: labelsChat }),
    [labelsInstanceId, labelsChat]
  );

  const closeToast = useCallback(() => setToast(null), [setToast]);

  useContactPresence({
    conversaId,
    telefone: conversa?.telefone ?? fromChat?.telefone,
    provider: whatsappInstanceProvider,
    isGroup,
    enabled: Boolean(conversaId && conversa),
  });

  const restoreComposerDraftAfterEdit = useCallback(() => {
    const backup = editDraftBackupRef.current;
    editDraftBackupRef.current = null;
    if (!backup) {
      composerRef.current?.setText?.("");
      return;
    }
    if (String(backup.conversaId) === String(conversaId ?? "")) {
      composerRef.current?.setText?.(backup.text ?? "");
    } else {
      saveComposerDraft(backup.conversaId, backup.text ?? "");
    }
  }, [conversaId]);

  const exitEditMode = useCallback(() => {
    setEditingMessage(null);
    setEditSaving(false);
    restoreComposerDraftAfterEdit();
  }, [restoreComposerDraftAfterEdit]);

  const replyBarPreview = useMemo(() => {
    if (editingMessage) {
      const tipo = safeString(editingMessage?.tipo).toLowerCase();
      const thumb =
        tipo === "imagem" || tipo === "image" || tipo === "sticker" || tipo === "video" || tipo === "vídeo"
          ? getMediaUrl(editingMessage?.url, editingMessage?.url_absoluta)
          : "";
      const editText = getEditableComposerText(editingMessage);
      return {
        variant: "edit",
        thumb: thumb || null,
        title: "Editando mensagem",
        text: editText || snippetFromMsg(editingMessage),
      };
    }
    if (!replyTo) return null;
    const chatParaNome = fromChat ?? conversa;
    const rt = safeString(replyTo?.tipo).toLowerCase();
    const thumb = rt === "imagem" || rt === "sticker" ? getMediaUrl(replyTo?.url, replyTo?.url_absoluta) : "";
    const meta = buildReplyMetaForPersist(replyTo, nome, chatParaNome);
    return {
      thumb: thumb || null,
      title: getReplySenderLabel(replyTo, nome, chatParaNome),
      text: replySnippetDisplay(meta) || snippetFromMsg(replyTo),
    };
  }, [editingMessage, replyTo, nome, fromChat, conversa]);

  const lastMsg = useMemo(
    () => (mensagens?.length ? mensagens[mensagens.length - 1] : null),
    [mensagens]
  );
  lastMsgForRecentRef.current = lastMsg;
  const lastMsgKey = useMemo(() => {
    if (!lastMsg) return null;
    return String(
      lastMsg.tempId ??
      lastMsg.id ??
      lastMsg.whatsapp_id ??
      `${lastMsg.criado_em || ""}-${lastMsg.direcao || ""}-${(lastMsg.texto || lastMsg.conteudo || "").slice(0, 24)}`
    );
  }, [lastMsg]);

  const pinnedTop = useMemo(() => {
    if (!mensagens?.length || !(pinnedIds || []).length) return null;
    const lastPinnedId = String((pinnedIds || [])[pinnedIds.length - 1]);
    return (mensagens || []).find((m) => String(m.id) === lastPinnedId) || null;
  }, [mensagens, pinnedIds]);

  const tempoSemResponder = useMemo(() => {
    const list = Array.isArray(mensagens) ? mensagens : [];
    let ultimaIn = null;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]?.direcao === "in") { ultimaIn = list[i]; break; }
    }
    if (!ultimaIn?.criado_em) return null;
    const diffMs = Date.now() - new Date(ultimaIn.criado_em).getTime();
    const diffMin = Math.floor(diffMs / 60000);
    const diffH = Math.floor(diffMin / 60);
    const diffD = Math.floor(diffH / 24);
    if (diffMin < 1) return "Agora";
    if (diffMin < 60) return `${diffMin} min`;
    if (diffH < 24) return `${diffH}h`;
    return `${diffD} ${diffD === 1 ? "dia" : "dias"}`;
  }, [mensagens]);

  /** Só reancora ao fundo se o utilizador ainda está colado ao fim (evita “puxar” ao meio ao ler histórico). */
  const snapIfStickBottom = useCallback(() => {
    const c = messagesContainerRef.current;
    if (!c || loadingMore || userScrollLockRef.current || jumpHoldRef.current) return;
    /* A animação "ir para recentes" já segue o fundo frame a frame; um snap seco aqui a
       cortaria no meio (era o "tranco" no fim do deslize). */
    if (smoothScrollCancelRef.current) return;
    /*
     * Abertura: o snap é do useAutoScroll — o ResizeObserver a competir com ele dava pulo ao
     * revelar a thread. EXCEÇÃO (16/11/2026): se já há uma folga real no fundo, o snap de
     * abertura não está "a competir", está em falta — a cadeia dele acabou e a mídia mediu
     * depois (foto que troca a moldura quadrada pela proporção real ao decodificar). Nesse
     * caso a conversa abria com a última mensagem escondida abaixo da dobra e ninguém
     * reancorava. 24px tolera a remedição de 1 linha sem acordar este caminho à toa.
     */
    const list = useConversaStore.getState().mensagens || [];
    const last = list.length ? list[list.length - 1] : null;
    const contentKey = threadContentKey(list);
    if (threadOpeningRef.current) {
      const folga = (c.scrollHeight || 0) - (c.scrollTop || 0) - (c.clientHeight || 0);
      if (folga <= 24) {
        /* Regista o conteúdo que está a ser aberto (só a chave, não a altura). Sem isto a 1.ª
           remedição depois da revelação via `keyChanged` e ia para o deslize de "mensagem nova"
           (≤18px/frame): uma foto/figurinha fora da tela que crescesse empurrava a thread
           40–101px e a última mensagem ficava escondida até o deslize alcançar (25/11/2026). */
        lastResizeSnapMetaRef.current = { ...lastResizeSnapMetaRef.current, contentKey };
        return;
      }
    }
    if (!shouldStickToBottomRef.current) return;
    const scrollHeight = c.scrollHeight || 0;
    const prev = lastResizeSnapMetaRef.current;
    const keyChanged = prev.contentKey !== contentKey;
    const heightDelta = scrollHeight - (prev.scrollHeight || 0);
    /*
     * ResizeObserver dispara em qualquer remedião (ticks sent→delivered→read).
     * Sem mudança de mensagem nem crescimento real de altura, reancorar causa o “pulo”.
     * Mídia que carrega (altura sobe) e mensagem nova (contentKey) continuam a snapar.
     */
    const distanceToBottom = scrollHeight - (c.scrollTop || 0) - (c.clientHeight || 0);
    /*
     * Remedição pequena (< 4px) continua ignorada — reancorar por 1–2px de tique/fonte movia a
     * tela à toa. EXCEÇÃO (19/11/2026): com uma moldura de foto a deslizar (janela de deslize),
     * cada frame soma poucos px e, descartados, a última mensagem terminava meio escondida.
     * Só aí a remedição pequena reancora.
     */
    if (
      !keyChanged &&
      Math.abs(heightDelta) < 4 &&
      (distanceToBottom <= 1 || !isMediaGlideActive())
    ) {
      lastResizeSnapMetaRef.current = { contentKey, scrollHeight };
      return;
    }
    if (!keyChanged && distanceToBottom < 2 && heightDelta <= 0) {
      lastResizeSnapMetaRef.current = { contentKey, scrollHeight };
      return;
    }
    lastResizeSnapMetaRef.current = { contentKey, scrollHeight };
    /*
     * Mensagem NOVA no fim logo depois de a conversa aparecer (lista do servidor chegando depois
     * do cache, ou mensagem em tempo real nos primeiros segundos): desliza até ela em vez do
     * snap seco que empurrava a tela inteira num frame. Envio próprio continua instantâneo.
     */
    if (
      keyChanged &&
      distanceToBottom > 1 &&
      /* O deslize é para mensagens novas abaixo da dobra (a lista do servidor pode trazer
         várias). Longe demais (scroller ligado tarde, âncora perdida) ele "rastejava" do topo
         18px/frame antes do snap seco — aí vale o snap direto. */
      distanceToBottom <= Math.max(1200, (c.clientHeight || 0) * 2) &&
      c.getAttribute("data-media-glide") === "1" &&
      !(last && isPendingOutgoingTemp(last))
    ) {
      smoothScrollCancelRef.current?.();
      smoothScrollCancelRef.current = glideThreadToBottom(c, {
        canContinue: () => !userScrollLockRef.current,
        /* Com moldura de foto deslizando ao mesmo tempo, o passo do deslize soma com o dela
           (foto que encolhe ~13–16px/frame + 18 = 26–34px/frame medidos): enquanto houver
           moldura em transição (pico ≤ ~9px/frame, ver mediaAspectRatio) o passo cai para 8px. */
        maxStepPx: () => (isMediaGlideActive() ? 8 : 18),
        onDone: (completed) => {
          smoothScrollCancelRef.current = null;
          if (!completed || userScrollLockRef.current) return;
          snapThreadToBottom(messagesContainerRef.current, virtualThreadRef, {
            min: true,
            followUpFrame: false,
            canSnap: () => !userScrollLockRef.current,
          });
        },
      });
      return;
    }
    const guard = {
      canSnap: () => !userScrollLockRef.current && shouldStickToBottomRef.current,
      followUpFrame: false,
    };
    if (last && isPendingOutgoingTemp(last)) {
      snapThreadToBottom(c, virtualThreadRef, { min: true, ...guard });
      return;
    }
    snapThreadToBottom(c, virtualThreadRef, { followUpFrame: false, ...guard });
  }, [loadingMore]);

  /**
   * Compensa o deslocamento causado pela barra de seleção (sticky, em fluxo) ao
   * entrar/sair do modo seleção — mantém as mensagens visualmente fixas (sem "pulo").
   * Roda antes do paint (useLayoutEffect) para não haver flash visível.
   */
  useLayoutEffect(() => {
    const anchor = selectModeAnchorRef.current;
    if (!anchor) return;
    selectModeAnchorRef.current = null;
    restoreMessagesScrollAnchor(messagesContainerRef.current, anchor);
  }, [selectMode]);

  /*
   * Barras no topo da thread (16/11/2026): `.wa-pinBar`, `.wa-modoSimplesLidaBar`, o banner de
   * encerrado e o aviso "Sem conexão" entram EM FLUXO acima da lista. Com
   * `overflow-anchor: none`, fixar uma mensagem com o atendente no meio do histórico
   * empurrava tudo ~44px (e o banner chegado por socket fazia o mesmo). O virtualizer não vê
   * isto (o container não muda de tamanho) e mexer na margem dele é frágil — tentativa
   * revertida, ver doc 14. Aqui fica FORA do virtualizer: a cada commit regista quais barras
   * existem e onde começa a lista; só quando o CONJUNTO de barras muda, compensa o scrollTop
   * pela diferença real do início da lista, antes do paint.
   * Fica de fora de propósito: troca de conversa, abertura (máscara) e o modo seleção — esse
   * tem a sua própria âncora (selectModeAnchorRef), não podem compensar duas vezes.
   */
  const topBarsStateRef = useRef(null);
  useLayoutEffect(() => {
    const c = messagesContainerRef.current;
    if (!c) {
      topBarsStateRef.current = null;
      return;
    }
    let sig = "";
    let listTop = null;
    for (const el of c.children) {
      if (typeof el.matches !== "function") continue;
      if (el.matches(".wa-pinBar, .wa-modoSimplesLidaBar, .wa-closedAttendance-banner, .wa-offlinePill")) {
        sig += `${el.className}|`;
      } else if (listTop == null && el.matches(".wa-messages-virtual-root, .wa-messages-static-root")) {
        listTop = el.offsetTop;
      }
    }
    const prev = topBarsStateRef.current;
    const convKey = String(scrollThreadId ?? "");
    topBarsStateRef.current = { convKey, selectMode, sig, listTop };
    if (!prev || prev.convKey !== convKey || prev.selectMode !== selectMode) return;
    if (prev.sig === sig || listTop == null || prev.listTop == null) return;
    if (threadOpeningRef.current) return;
    const delta = listTop - prev.listTop;
    if (Math.abs(delta) < 1) return;
    const now = c.scrollTop;
    const atMax = c.scrollHeight - c.clientHeight - now < 1;
    try {
      if (delta > 0) {
        // Barra entrou: conteúdo desceu `delta`; subir o scroll o mesmo tanto (no fim também).
        c.scrollTop = now + delta;
      } else if (!atMax) {
        // Barra saiu: conteúdo subiu. No fim o browser já ajustou (clamp) — nada a fazer.
        c.scrollTop = Math.max(0, now + delta);
      }
    } catch {
      /* ignore */
    }
  });

  /*
   * Bordas do scroller que mexem com a conversa à vista (25/11/2026, desktop). Uma linha do
   * cabeçalho que chega DEPOIS da revelação — etiquetas do WhatsApp (34px, vêm do Whapi), o
   * "digitando…"/presença (21px, a cada vez que o cliente digita) — desce a borda de cima do
   * scroller sem mudar o scrollTop: todas as bolhas desciam num frame e a última mensagem ficava
   * escondida abaixo da dobra, sem ninguém reancorar (o snapIfStickBottom só vê mudança de
   * CONTEÚDO). O RO roda depois do layout e antes do paint: compensar aqui não deixa frame
   * visível. Borda de cima mexeu → scrollTop acompanha (cada bolha fica no mesmo pixel, no fim
   * ou lendo o histórico). Só a de baixo encolheu (composer, janela) com a conversa colada →
   * volta ao fundo. Fora: abertura (máscara), modo seleção (âncora própria), deslize "ir para
   * recentes" e o celular (cabeçalho fixo + teclado têm o seu próprio sistema, zona de perigo).
   */
  /* O scroller pode montar depois (tela de carregamento sem ele): religa quando o elemento muda. */
  const scrollerEdgeObserverRef = useRef(null);
  useEffect(
    () => () => {
      scrollerEdgeObserverRef.current?.ro.disconnect();
      scrollerEdgeObserverRef.current = null;
    },
    []
  );
  useLayoutEffect(() => {
    const c = headerCompact ? null : messagesContainerRef.current;
    const current = scrollerEdgeObserverRef.current;
    if (current?.el === c) return;
    current?.ro.disconnect();
    scrollerEdgeObserverRef.current = null;
    if (!c || typeof ResizeObserver === "undefined") return;
    let prevTop = c.getBoundingClientRect().top;
    let prevH = c.clientHeight;
    const ro = new ResizeObserver(() => {
      const top = c.getBoundingClientRect().top;
      const h = c.clientHeight;
      const dTop = Math.round(top - prevTop);
      const dH = h - prevH;
      prevTop = top;
      prevH = h;
      if (!dTop && !dH) return;
      /* Modo seleção não redimensiona o scroller (barra absoluta, composer só invisível); o
         commit da troca tem a âncora própria (`selectModeAnchorRef`). */
      if (threadOpeningRef.current || selectModeAnchorRef.current) return;
      if (smoothScrollCancelRef.current || jumpHoldRef.current) return;
      try {
        if (Math.abs(dTop) >= 1) {
          const st = c.scrollTop;
          const atMax = c.scrollHeight - st - h < 1;
          if (dTop > 0) c.scrollTop = st + dTop;
          /* Borda subiu no fim: o browser já prendeu o scroll ao novo máximo e as bolhas
             ficaram no lugar — compensar de novo as moveria. */
          else if (!atMax) c.scrollTop = Math.max(0, st + dTop);
          return;
        }
        if (dH < 0 && shouldStickToBottomRef.current && !userScrollLockRef.current) {
          const gap = c.scrollHeight - c.scrollTop - h;
          if (gap > 1 && gap <= -dH + 2) c.scrollTop = c.scrollHeight;
        }
      } catch {
        /* ignore */
      }
    });
    ro.observe(c);
    scrollerEdgeObserverRef.current = { el: c, ro };
  });

  /** Evita animação zapAnimateIn na bolha otimista (parece “pulo” ao enviar). */
  const markOptimisticSeen = useCallback(
    (msg) => {
      if (!msg || conversaId == null) return;
      zapSeenMsgKeysRef.current.add(getMessageListReactKey(msg, conversaId));
    },
    [conversaId]
  );

  const appendOutgoingOptimisticMessage = useCallback(
    (optimisticMsg, opts = {}) => {
      if (!optimisticMsg) return null;
      if (!userScrollLockRef.current) {
        shouldStickToBottomRef.current = true;
        /* Envio próprio é instantâneo: um deslize de "mensagem nova" em curso não pode segurar a
           bolha abaixo da dobra (os snaps do envio respeitam o deslize) — corta-o antes. */
        if (smoothScrollCancelRef.current) {
          smoothScrollCancelRef.current();
          smoothScrollCancelRef.current = null;
        }
      }
      markOptimisticSeen(optimisticMsg);
      try {
        flushSync(() => anexarMensagemImediata(optimisticMsg));
      } catch {
        anexarMensagemImediata(optimisticMsg);
      }
      const meta = fromChat ?? conversa;
      let modoSimplesRevert = null;
      if (opts.bumpList !== false) {
        if (modoSimplesAtivo) {
          modoSimplesRevert = applyModoSimplesClienteOnOutgoingSend(conversaId, optimisticMsg, {
            conversaMeta: meta,
            modoSimplesAtivo: true,
            bumpList: true,
          }).revert;
        } else {
          bumpChatListWithOptimisticMessage(conversaId, optimisticMsg, meta);
        }
      } else if (modoSimplesAtivo) {
        modoSimplesRevert = applyModoSimplesClienteOnOutgoingSend(conversaId, optimisticMsg, {
          conversaMeta: meta,
          modoSimplesAtivo: true,
          bumpList: false,
        }).revert;
      }
      return modoSimplesRevert;
    },
    [
      anexarMensagemImediata,
      conversa,
      conversaId,
      fromChat,
      markOptimisticSeen,
      modoSimplesAtivo,
    ]
  );

  const scheduleArquivoSendConsistencyCheck = useCallback((targetConversaId, tempIds, opts = {}) => {
    if (!targetConversaId) return;
    const tempSet = new Set(
      (Array.isArray(tempIds) ? tempIds : [tempIds])
        .map((v) => String(v || "").trim())
        .filter(Boolean)
    );
    const knownIdSet = new Set(
      (Array.isArray(opts.knownIds) ? opts.knownIds : [opts.knownIds])
        .map((v) => String(v ?? "").trim())
        .filter(Boolean)
    );
    if (!tempSet.size && !knownIdSet.size) return;

    const matchesTrackedUpload = (msg) => {
      if (!msg) return false;
      if (msg.tempId && tempSet.has(String(msg.tempId))) return true;
      if (msg.id != null && knownIdSet.has(String(msg.id))) return true;
      return false;
    };
    const hasPersistedIdentity = (msg) =>
      (msg?.id != null && String(msg.id).trim() !== "") ||
      (msg?.whatsapp_id != null && String(msg.whatsapp_id).trim() !== "");
    const isStillPending = (msg) => {
      const s = String(msg?.status_mensagem ?? msg?.status ?? "").toLowerCase();
      return s === "" || s === "pending" || s === "sending" || s === "enviando";
    };

    const run = (phase) => {
      const st = useConversaStore.getState();
      if (String(st.selectedId) !== String(targetConversaId)) return;
      const found = (st.mensagens || []).filter(matchesTrackedUpload);
      const hasEveryTemp =
        !tempSet.size ||
        [...tempSet].every((tid) => found.some((m) => String(m?.tempId || "") === tid)) ||
        (tempSet.size === 1 &&
          knownIdSet.size > 0 &&
          found.some((m) => m?.id != null && knownIdSet.has(String(m.id))));
      const hasAnyKnownId =
        !knownIdSet.size ||
        found.some((m) => m?.id != null && knownIdSet.has(String(m.id)));
      const allTrackedReconciled =
        (tempSet.size === 0 ||
          [...tempSet].every((tid) =>
            found.some((m) => String(m?.tempId || "") === tid && hasPersistedIdentity(m))
          )) &&
        (knownIdSet.size === 0 ||
          [...knownIdSet].every((kid) => found.some((m) => m?.id != null && knownIdSet.has(String(m.id)))));
      const needsPresenceRefresh =
        found.length === 0 ||
        !hasEveryTemp ||
        !hasAnyKnownId ||
        found.some((m) => !hasPersistedIdentity(m));
      const needsStatusRefresh =
        phase === "status" && found.some((m) => hasPersistedIdentity(m) && isStillPending(m));

      if (allTrackedReconciled && !needsStatusRefresh) return;
      if (needsPresenceRefresh || needsStatusRefresh) {
        void st.refresh({ silent: true });
      }
    };

    scheduleAfterInitialPaint(() => run("presence"), 700);
    if (!opts.skipPendingStatusRefresh) {
      scheduleAfterInitialPaint(() => run("status"), 2600);
    }
  }, []);

  /** Conversa reaberta por `garantirConversaAbertaParaEnvio` e ainda sem status otimista do envio. */
  const reabertaParaEnvioRef = useRef(null);
  const applyOutgoingStatusOptimistic = useCallback(() => {
    // Reaberta por este envio: o reabrir já previu "aguardando cliente". Se o envio falhar, o
    // desfazer volta ao estado REAL da reabertura (sem aguardando), não à previsão.
    const reabertaPorEsteEnvio =
      reabertaParaEnvioRef.current != null &&
      String(reabertaParaEnvioRef.current) === String(conversaId);
    reabertaParaEnvioRef.current = null;
    if (!conversaId || isGroup) return null;

    const convStore = useConversaStore.getState();
    const chatStore = useChatStore.getState();
    const openConv =
      convStore.conversa && String(convStore.conversa.id) === String(conversaId)
        ? convStore.conversa
        : conversa;
    const row = (chatStore.chats || []).find((c) => String(c?.id) === String(conversaId));
    const source = openConv || row || fromChat;
    const patch = buildOutgoingStatusOptimisticPatch(source, user, { conversaId, isGroup });
    if (!patch) return null;
    const autoAssumir = shouldAutoAssumirOnOutgoingSend(source, user, { isGroup });
    const revertOpen = openConv
      ? {
          id: conversaId,
          status_atendimento: openConv.status_atendimento,
          status_atendimento_real: openConv.status_atendimento_real,
          aguardando_cliente_desde: reabertaPorEsteEnvio ? null : openConv.aguardando_cliente_desde,
          exibir_badge_aberta: openConv.exibir_badge_aberta,
          tem_novas_mensagens_em_atendimento: openConv.tem_novas_mensagens_em_atendimento,
          atendente_id: openConv.atendente_id,
          atendente_nome: openConv.atendente_nome,
          aguardando_resposta_campanha: openConv.aguardando_resposta_campanha,
          ui_status_optimistic_at: openConv.ui_status_optimistic_at ?? null,
        }
      : null;
    const revertRow = row
      ? {
          id: conversaId,
          status_atendimento: row.status_atendimento,
          status_atendimento_real: row.status_atendimento_real,
          aguardando_cliente_desde: reabertaPorEsteEnvio ? null : row.aguardando_cliente_desde,
          exibir_badge_aberta: row.exibir_badge_aberta,
          tem_novas_mensagens_em_atendimento: row.tem_novas_mensagens_em_atendimento,
          atendente_id: row.atendente_id,
          atendente_nome: row.atendente_nome,
          aguardando_resposta_campanha: row.aguardando_resposta_campanha,
          ui_status_optimistic_at: row.ui_status_optimistic_at ?? null,
        }
      : null;
    const previousRow = row || (openConv && String(openConv.id) === String(conversaId) ? openConv : null);

    convStore.patchConversa(patch);
    chatStore.updateChat(patch);
    if (autoAssumir) {
      chatStore.emitChatListOptimisticMutation?.({
        type: "assumir_conversa",
        id: conversaId,
        patch,
        previousRow,
        restoreMinhaFila: true,
        row: previousRow ? { ...previousRow, ...patch } : { ...patch },
      });
    }

    return () => {
      if (revertOpen) useConversaStore.getState().patchConversa(revertOpen);
      if (revertRow) useChatStore.getState().updateChat(revertRow);
      if (autoAssumir) {
        useChatStore.getState().emitChatListOptimisticMutation?.({
          type: "assumir_conversa_revert",
          id: conversaId,
          patch: revertRow || revertOpen,
          previousRow,
          restoreMinhaFila: Boolean(previousRow),
          row: previousRow,
        });
      }
    };
  }, [conversa, conversaId, fromChat, isGroup, user]);

  /*
   * Âncora usada pelas ações de atendimento (assumir/encerrar/reabrir/aguardar/retomar/
   * transferir) enquanto o banner de encerrado e o aviso do composer entram/saem do layout.
   *
   * Quem já estava colado ao fim (caso normal ao clicar Encerrar) fica colado ao fim: manter
   * um scrollTop absoluto aqui deixaria a última mensagem meio cortada porque o virtualizer
   * ainda remede as bolhas. Quem está a ler histórico mantém o mesmo trecho visível.
   */
  useEffect(() => {
    const begin = () => {
      const el = messagesContainerRef.current;
      const snap = captureMessagesScrollAnchor(el);
      messagesScrollPreserveSnapRef.current = snap
        ? { ...snap, atBottom: el ? isNearBottom(el, 120) : true }
        : null;
      suppressAutoScrollRef.current = true;
      shouldStickToBottomRef.current = false;
    };
    const end = () => {
      const snap = messagesScrollPreserveSnapRef.current;
      const el = messagesContainerRef.current;
      if (!snap || !el) return;
      if (snap.atBottom) {
        snapThreadToBottom(el, virtualThreadRef, { min: true, followUpFrame: false });
        return;
      }
      restoreMessagesScrollAnchor(el, snap);
    };
    const release = () => {
      const snap = messagesScrollPreserveSnapRef.current;
      const el = messagesContainerRef.current;
      messagesScrollPreserveSnapRef.current = null;
      suppressAutoScrollRef.current = false;
      /*
       * `begin` desligou a âncora inferior para o snap não competir com o restauro.
       * Sem repor aqui, a conversa ficava sem auto-scroll até o próximo evento de scroll:
       * o atendente encerrava, recebia mensagem e ela nascia fora do ecrã.
       */
      if (el) shouldStickToBottomRef.current = snap?.atBottom ? true : isNearBottom(el, 120);
    };
    useConversaStore.getState().registerMessagesScrollPreserve({ begin, end, release });
    return () => useConversaStore.getState().registerMessagesScrollPreserve(null);
  }, []);

  useAutoScroll({
    conversaId: scrollThreadId,
    loading,
    lastMsgKey,
    lastMsg,
    myUserId,
    messagesContainerRef,
    shouldStickToBottomRef,
    virtualListRef: virtualThreadRef,
    mensagensCount: Array.isArray(mensagens) ? mensagens.length : 0,
    suppressAutoScrollRef,
    userScrollLockRef,
    cancelOpenSnapPendingRef,
    awaitingFresh,
    /* Deslize programático em curso (ir para recentes / mensagem nova na abertura): nenhum
       snap seco do useAutoScroll pode cortá-lo no meio. */
    programmaticScrollRef: smoothScrollCancelRef,
    onOpenSnapReady: () => setThreadOpening(false),
  });

  useLayoutEffect(() => {
    if (loading || !conversaId) return;
    const list = Array.isArray(mensagens) ? mensagens : [];
    if (!zapMsgsInitialPassRef.current) return;
    if (list.length === 0) return;
    list.forEach((m) => {
      zapSeenMsgKeysRef.current.add(getMessageListReactKey(m, conversaId));
    });
    zapMsgsInitialPassRef.current = false;
  }, [loading, conversaId, mensagens]);

  /*
   * Mensagem que chega com o atendente a ler histórico não monta (fora do overscan), logo
   * nunca entrava em `zapSeenMsgKeysRef`. Quando ele descia minutos depois, a bolha "antiga"
   * fazia a animação de chegada. Marca como vista na hora em que chega longe do fim.
   */
  useLayoutEffect(() => {
    if (!conversaId || !lastMsg || zapMsgsInitialPassRef.current) return;
    if (shouldStickToBottomRef.current) return;
    zapSeenMsgKeysRef.current.add(getMessageListReactKey(lastMsg, conversaId));
  }, [conversaId, lastMsg]);

  /**
   * Timeout/rede: status_indefinido + refresh (não erro/provedor).
   * Falha confirmada: erro. Preserva client_temp_id; não cria segunda mensagem.
   */
  const applyOutboundSendFailure = useCallback(
    (tempId, err, { toastTitle = "Falha ao enviar", mensagemId = null, media = false } = {}) => {
      const classified = classifyOutboundAxiosError(err, { media });
      const toastKey = `out-${tempId || mensagemId || "x"}-${classified.kind}`;
      if (classified.uncertain) {
        marcarMensagemEnvioIncerto(tempId, {
          erro_mensagem: classified.message,
          ...(mensagemId != null ? { mensagem_id: mensagemId } : {}),
        });
        void refresh({ silent: true });
        if (shouldShowOutboundToast(toastKey)) {
          showToast({
            type: "warning",
            title:
              classified.kind === OUTBOUND_ERROR_KIND.TIMEOUT
                ? "Demora no envio"
                : classified.kind === OUTBOUND_ERROR_KIND.OFFLINE
                  ? "Sem conexão"
                  : "Verificando envio",
            /* 5xx: a mensagem crua do servidor ("Erro interno") alarmava logo abaixo de um título
               tranquilizador. O reenvio já está agendado pela outbox. */
            message:
              classified.kind === OUTBOUND_ERROR_KIND.HTTP
                ? "Estamos confirmando com o WhatsApp. Não reenvie: se não tiver saído, tentamos de novo sozinhos."
                : classified.message,
          });
        }
        return classified;
      }
      marcarMensagemTempErro(tempId, {
        erro_mensagem: classified.message,
        ...(mensagemId != null ? { mensagem_id: mensagemId } : {}),
      });
      if (shouldShowOutboundToast(toastKey)) {
        showToast({
          type: "error",
          title: classified.httpStatus === 403 ? "Acesso restrito" : toastTitle,
          message: classified.message,
        });
      }
      return classified;
    },
    [marcarMensagemEnvioIncerto, marcarMensagemTempErro, refresh, showToast]
  );

  const {
    mediaViewer,
    mediaPdfBlobUrl,
    mediaPdfLoading,
    mediaPdfError,
    mediaPrintLoading,
    mediaDownloadLoading,
    mediaViewerImgRef,
    mediaViewerVideoRef,
    openMediaViewer,
    closeMediaViewer,
    handleMediaViewerPrint,
    handleMediaViewerDownload,
  } = useMediaViewer({ showToast });

  const {
    addToGroupModal,
    addToGroupGrupos,
    addToGroupLoading,
    addToGroupSending,
    handleAdicionarGrupoContact,
    closeAddToGroupModal,
    confirmAddToGroup,
  } = useAddToGroup(showToast);

  const {
    callModalOpen,
    setCallModalOpen,
    callDuration,
    callSending,
    handleCallDurationChange,
    handleCallConfirm,
  } = useConversationCall({ conversaId, showToast });

  const {
    showTimeline,
    setShowTimeline,
    toggleTimeline,
    handleCloseTimeline,
  } = useConversationTimeline({ conversaId, carregarAtendimentos });

  const {
    showTransferirSetor,
    setShowTransferirSetor,
    departamentos,
    departamentosStatus,
    carregarDepartamentos,
    transferirSetorLoading,
    setorAtual,
    handleOpenTransferirSetor,
    handleTransferirSetor,
    handleRemoverSetor,
  } = useConversationDepartments({ conversaId, conversa, refresh, showToast });

  const {
    allTags,
    tagsOpen,
    setTagsOpen,
    tagsLoading,
    tagMutatingId,
    selectedTagIds,
    handleToggleTagPanel,
    handleToggleTag,
  } = useConversationTags({ conversaId, tags, setTags, showToast });

  const {
    shareContactOpen,
    shareContactQuery,
    setShareContactQuery,
    shareContactList,
    shareContactLoading,
    shareContactSending,
    shareContactSelectedIds,
    shareContactMax,
    openShareContact,
    handleShareContactClose,
    toggleShareContactSelect,
    handleShareContactConfirm,
  } = useShareContact({ conversaId, showToast });

  const {
    shareLocationOpen,
    shareLocationGeoLoading,
    shareLocationGeoError,
    shareLocationLat,
    setShareLocationLat,
    shareLocationLng,
    setShareLocationLng,
    shareLocationNome,
    setShareLocationNome,
    shareLocationEndereco,
    setShareLocationEndereco,
    shareLocationSending,
    openShareLocation,
    handleEnviarLocalizacao,
    handleShareLocationClose,
  } = useShareLocation({ conversaId, showToast, composerRef });

  const {
    pollOpen,
    pollTitle,
    setPollTitle,
    pollOptions,
    setOptionAt,
    addOption,
    removeOption,
    pollMulti,
    setPollMulti,
    pollSending,
    openPoll,
    closePoll,
    handleSendPoll,
    maxOptions: pollMaxOptions,
  } = useSendPoll({ conversaId, showToast, composerRef });

  const {
    catalogOpen,
    products: catalogProducts,
    loading: catalogLoading,
    error: catalogError,
    sending: catalogSending,
    sendProgress: catalogSendProgress,
    sendingCatalog,
    openCatalog,
    closeCatalog,
    reloadCatalog,
    sendProducts: sendCatalogProducts,
    sendCatalogLink,
  } = useSendCatalog({ conversaId, showToast, composerRef });

  const handleComposerAppendApplied = useCallback(() => {
    showToast({
      type: "success",
      title: "Produto pronto",
      message: "O produto foi adicionado na caixa de mensagem.",
    });
  }, [showToast]);

  const clearPending = useCallback(() => {
    if (pendingPreview) {
      try {
        URL.revokeObjectURL(pendingPreview);
      } catch {}
    }
    mediaPrepareGenerationRef.current += 1;
    pendingWorkFileRef.current = null;
    pendingConversaIdRef.current = null;
    setPendingFile(null);
    setPendingPreview(null);
    setPendingSendOptions({});
    setPendingCaption("");
  }, [pendingPreview]);

  const openMediaSendPreview = useCallback((file, opts = {}) => {
    if (!file || !conversaId) return;
    if (isArquivoBloqueadoWhatsApp(file)) {
      showToast({
        type: "error",
        title: "Arquivo não permitido",
        message: mensagemArquivoBloqueadoWhatsApp(file),
      });
      return;
    }
    pendingConversaIdRef.current = conversaId;
    pendingWorkFileRef.current = null;
    const generation = mediaPrepareGenerationRef.current + 1;
    mediaPrepareGenerationRef.current = generation;
    setPendingFile(file);
    setPendingSendOptions(opts && typeof opts === "object" ? opts : {});
    setPendingCaption("");
    if (!(isImageFile(file) || isVideoFile(file))) {
      setPendingPreview(null);
      return;
    }

    // Preview instantâneo com o arquivo cru: o atendente vê a foto no frame
    // seguinte, sem esperar nenhum processamento.
    let rawUrl = null;
    let swapped = false;
    requestAnimationFrame(() => {
      if (swapped || generation !== mediaPrepareGenerationRef.current) return;
      try {
        rawUrl = fileToPreviewURL(file);
        setPendingPreview(rawUrl);
      } catch {
        setPendingPreview(null);
      }
    });

    if (!isEditableImageForSend(file)) return;

    /**
     * Cópia de trabalho no teto de envio. A foto da galeria do celular tem
     * 12–48 MP: manter esse raster vivo fazia o editor abrir arrastando, os
     * filtros travarem e o export estourar memória (no iOS um canvas acima de
     * ~16 MP volta em branco). Daqui para frente tudo opera em ~2 MP — e o
     * upload cai de ~5 MB para algumas centenas de KB.
     * Foto vinda da câmera já nasce pequena: `prepareImageForSend` devolve o
     * próprio arquivo (`downscaled: false`), o ref fica nulo e o envio usa o
     * `pendingFile` — exatamente como antes.
     */
    import("./utils/imageCropExport.js")
      .then(({ prepareImageForSend }) => prepareImageForSend(file))
      .then((prepared) => {
        const stale = generation !== mediaPrepareGenerationRef.current;
        if (stale || !prepared?.downscaled) {
          if (prepared?.url) {
            try {
              URL.revokeObjectURL(prepared.url);
            } catch {
              /* ignore */
            }
          }
          return;
        }
        swapped = true;
        pendingWorkFileRef.current = prepared.file;
        // Só o preview troca: o `useEffect` de `pendingPreview` já revoga a URL
        // anterior (a crua), então não há o que limpar aqui.
        setPendingPreview(prepared.url);
        rawUrl = null;
      })
      .catch(() => {
        /* fica com o arquivo original: o envio segue pelo caminho antigo */
      });
  }, [conversaId, showToast]);

  const handleBackToList = useCallback(() => {
    /* Mesmo comportamento do ESC: só fecha a seleção, sem alterar status/atendimento. */
    closeSelectedConversation({ preferHistoryBack: headerCompact });
  }, [headerCompact]);

  const handleHeaderAvatarError = useCallback(() => {
    setAvatarImgError(true);
  }, []);

  const handleOpenProdutosPanel = useCallback(() => {
    setShowProdutosPanel(true);
  }, []);

  const handleOpenOrcamentoDrawer = useCallback(() => {
    setShowOrcamentoDrawer(true);
  }, []);

  const handleOpenClienteSide = useCallback(() => {
    setShowClienteSide(true);
  }, []);

  const loadMoreScrollRef = useRef({ top: 0, height: 0 });
  const loadMoreAnchorRef = useRef(null);
  const loadMorePrevSeparatorCountRef = useRef(0);
  const scrollEndTimerRef = useRef(0);

  const captureLoadMoreAnchor = useCallback(() => {
    loadMorePrevSeparatorCountRef.current = mensagensComSeparadoresRef.current.length;
    const el = messagesContainerRef.current;
    if (el) {
      /* Fallback capturado mesmo quando há âncora virtual. Assim uma troca
         estática→virtual no mobile ainda consegue preservar a posição. */
      loadMoreScrollRef.current = { top: el.scrollTop, height: el.scrollHeight };
    }
    const anchor = virtualThreadRef.current?.getScrollAnchor?.();
    if (anchor) {
      loadMoreAnchorRef.current = anchor;
    }
  }, []);

  const tryLoadOlderMessages = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el || el.scrollTop >= 140) return;
    const st = useConversaStore.getState();
    if (!st.hasMore || st.loadingMore || !st.cursor || st.conversa?.mensagens_bloqueadas) return;
    captureLoadMoreAnchor();
    st.loadMore();
  }, [captureLoadMoreAnchor]);

  const releaseStickToBottom = useCallback(() => {
    shouldStickToBottomRef.current = false;
  }, []);

  const lockUserScroll = useCallback(() => {
    userScrollLockRef.current = true;
    window.clearTimeout(userScrollUnlockTimerRef.current);
  }, []);

  const scheduleUserScrollUnlock = useCallback((delayMs = 160) => {
    if (jumpHoldRef.current) return;
    window.clearTimeout(userScrollUnlockTimerRef.current);
    userScrollUnlockTimerRef.current = window.setTimeout(() => {
      if (jumpHoldRef.current) return;
      userScrollLockRef.current = false;
      const el = messagesContainerRef.current;
      if (el) {
        shouldStickToBottomRef.current = isNearBottom(el, 120);
      }
    }, delayMs);
  }, []);

  /*
   * NÃO mexer em `prevLastMsgKeyRecentRef` aqui: quem o mantém é só o efeito, que o põe
   * sempre na chave corrente. Zerá-lo tornaria "não há anterior" indistinguível de "chegou
   * mensagem nova" e o efeito contaria +1 ao correr outra vez sem mensagem nenhuma.
   */
  const resetScrollRecentNovas = useCallback(() => {
    if (scrollRecentNovasRef.current === 0) return;
    scrollRecentNovasRef.current = 0;
    setScrollRecentNovas(0);
  }, []);

  const bumpScrollRecentNovas = useCallback(() => {
    const next = Math.min(scrollRecentNovasRef.current + 1, 99);
    if (next === scrollRecentNovasRef.current) return;
    scrollRecentNovasRef.current = next;
    setScrollRecentNovas(next);
  }, []);

  /** Mostra/esconde o botão "ir para recentes" só quando o valor muda (evita re-render por scroll). */
  const syncScrollToRecentVisibility = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const next = !isNearBottom(el, 120);
    if (scrollToRecentVisibleRef.current !== next) {
      scrollToRecentVisibleRef.current = next;
      setShowScrollToRecent(next);
      // Voltar ao fim (por snap ou por scroll) zera o contador: já viu o que chegou.
      if (!next) resetScrollRecentNovas();
    }
  }, [resetScrollRecentNovas]);

  /**
   * Impede o snap ao fim durante o posicionamento numa mensagem antiga.
   * Cada chamada renova a janela: paginar o histórico pode levar mais do que
   * um frame, e o ajuste de altura do virtualizer acontece depois do scroll.
   */
  const armThreadJump = useCallback(() => {
    jumpHoldRef.current = true;
    shouldStickToBottomRef.current = false;
    userScrollLockRef.current = true;
    window.clearTimeout(userScrollUnlockTimerRef.current);
    window.clearTimeout(jumpHoldTimerRef.current);
    jumpHoldTimerRef.current = window.setTimeout(() => {
      jumpHoldRef.current = false;
      userScrollLockRef.current = false;
      const el = messagesContainerRef.current;
      if (el) shouldStickToBottomRef.current = isNearBottom(el, 120);
      syncScrollToRecentVisibility();
    }, 900);
  }, [syncScrollToRecentVisibility]);

  const cancelThreadJump = useCallback(() => {
    if (!jumpHoldRef.current) return;
    jumpHoldRef.current = false;
    window.clearTimeout(jumpHoldTimerRef.current);
  }, []);

  const handleScrollToRecent = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    // Ação deliberada do utilizador: reancora ao fim e desbloqueia o snap automático.
    cancelThreadJump();
    userScrollLockRef.current = false;
    window.clearTimeout(userScrollUnlockTimerRef.current);
    shouldStickToBottomRef.current = true;
    virtualThreadRef.current?.cancelProgrammaticScroll?.();
    smoothScrollCancelRef.current?.();
    /* Deslize suave até ao fim; ao terminar, um snap seco confirma o pixel final
       (linhas medidas no último frame). Wheel/touch para cima aborta (lock). */
    smoothScrollCancelRef.current = smoothScrollThreadToBottom(el, {
      canContinue: () => !userScrollLockRef.current,
      onDone: (completed) => {
        smoothScrollCancelRef.current = null;
        if (!completed || userScrollLockRef.current) return;
        shouldStickToBottomRef.current = true;
        snapThreadToBottom(messagesContainerRef.current, virtualThreadRef, {
          min: true,
          canSnap: () => !userScrollLockRef.current,
        });
      },
    });
    scrollToRecentVisibleRef.current = false;
    setShowScrollToRecent(false);
    resetScrollRecentNovas();
  }, [cancelThreadJump, resetScrollRecentNovas]);

  /**
   * Ao iniciar/parar a gravação, a barra do composer troca de altura (linha de digitação <->
   * barra de gravação) e, no mobile, o teclado fecha — a altura da lista muda e, como o container
   * tem overflow-anchor:none, o browser mantém o scrollTop e a tela "pula". Se o utilizador já
   * estava no fim (caso típico: acabou de enviar áudios), reancora ao fim ao longo da transição
   * (snaps instantâneos escalonados) para a tela ficar fixa nas últimas mensagens, sem pulo.
   * Se estiver a ler histórico, não faz nada (não o puxa para baixo).
   */
  const handleRecordingStateChange = useCallback((recording) => {
    /* Só quando a gravação de fato começa/para (25/11/2026). O hook da gravação avisa também ao
       montar o composer (`false` → `false`): no celular o composer remonta a cada abertura e os
       3 snaps secos (rAF, 120ms, 280ms) cortavam o deslize de "mensagem nova" — 30px de salto
       logo depois de a conversa aparecer. */
    if (!!recording === recordingActiveRef.current) return;
    recordingActiveRef.current = !!recording;
    if (recordingSnapCleanupRef.current) {
      recordingSnapCleanupRef.current();
      recordingSnapCleanupRef.current = null;
    }
    const el = messagesContainerRef.current;
    if (!el) return;
    if (userScrollLockRef.current) return;
    if (!isNearBottom(el, 200)) return;
    shouldStickToBottomRef.current = true;
    const snap = () => {
      if (userScrollLockRef.current) return;
      snapThreadToBottom(messagesContainerRef.current, virtualThreadRef, {
        min: true,
        canSnap: () => !userScrollLockRef.current,
      });
    };
    snap();
    const raf = requestAnimationFrame(snap);
    const t1 = window.setTimeout(snap, 120);
    const t2 = window.setTimeout(snap, 280);
    recordingSnapCleanupRef.current = () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, []);

  // Uma troca rápida de conversa não pode deixar os snaps da gravação anterior atuarem
  // sobre o novo thread. A mesma limpeza cobre o desmonte da tela.
  useEffect(() => {
    return () => {
      smoothScrollCancelRef.current?.();
      smoothScrollCancelRef.current = null;
      recordingSnapCleanupRef.current?.();
      recordingSnapCleanupRef.current = null;
      recordingActiveRef.current = false;
    };
  }, [conversaId]);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const prevTop = messagesLastScrollTopRef.current;
    /*
     * Um scroll para cima não prova intenção do utilizador: o virtualizer também
     * altera scrollTop durante medições. Só bloqueamos a âncora quando wheel/touch
     * já marcou uma interação humana, evitando confundir correção interna com gesto.
     */
    if (top < prevTop - 1 && userScrollLockRef.current) {
      shouldStickToBottomRef.current = false;
      /* Atendente subiu para ler: foto que decodificar agora troca de forma na hora (a âncora do
         virtualizer compensa salto instantâneo, não 400ms de remedições). */
      el.removeAttribute("data-media-glide");
      if (!jumpHoldRef.current) {
        cancelOpenSnapPendingRef.current?.();
        scheduleUserScrollUnlock(headerCompact ? 320 : 240);
      }
    } else if (!jumpHoldRef.current && isNearBottom(el, 120)) {
      shouldStickToBottomRef.current = true;
    }
    messagesLastScrollTopRef.current = top;
    syncScrollToRecentVisibility();

    window.clearTimeout(scrollEndTimerRef.current);
    scrollEndTimerRef.current = window.setTimeout(
      tryLoadOlderMessages,
      headerCompact ? 200 : 140
    );
  }, [tryLoadOlderMessages, headerCompact, lockUserScroll, scheduleUserScrollUnlock]);

  useLayoutEffect(() => {
    messagesLastScrollTopRef.current = 0;
    userScrollLockRef.current = false;
    jumpHoldRef.current = false;
    userInterruptedOpenSnapRef.current = false;
    window.clearTimeout(userScrollUnlockTimerRef.current);
    window.clearTimeout(jumpHoldTimerRef.current);
    // Ao trocar de conversa, esconde o botão de recentes (abre sempre ancorado ao fim).
    scrollToRecentVisibleRef.current = false;
    setShowScrollToRecent(false);
    resetScrollRecentNovas();
    return () => {
      jumpHoldRef.current = false;
      window.clearTimeout(jumpHoldTimerRef.current);
    };
  }, [scrollThreadId, resetScrollRecentNovas]);

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    el.addEventListener("scroll", handleMessagesScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", handleMessagesScroll);
      window.clearTimeout(scrollEndTimerRef.current);
    };
  }, [handleMessagesScroll, conversaId]);

  // Reavalia o botão "ir para recentes" quando chega mensagem nova: mostra se o utilizador está
  // lendo histórico; esconde se o snap automático o manteve no fim. rAF lê a posição pós-layout.
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      syncScrollToRecentVisibility();
      /*
       * Conta a mensagem só depois do sync: é ele que decide se o utilizador ficou longe do
       * fim. Guarda a chave para não contar outra vez quando o efeito voltar a correr por
       * `loading`.
       */
      const mudou = Boolean(lastMsgKey) && lastMsgKey !== prevLastMsgKeyRecentRef.current;
      prevLastMsgKeyRecentRef.current = lastMsgKey;
      if (!mudou || !scrollToRecentVisibleRef.current) return;
      /*
       * Durante a abertura o snap ainda está a acomodar, e o sync pode ver "longe do fim"
       * por um frame — contar aí punha "1 nova" ao abrir a conversa.
       */
      if (threadOpeningRef.current) return;
      /*
       * Mensagem minha não é "nova": o atendente acabou de a escrever. `useAutoScroll` não
       * a leva ao fim quando ele está a ler histórico (o lock de scroll vence), por isso o
       * botão continua visível e sem este corte o balão dizia "1 nova" para a própria
       * mensagem. Mesma expressão do `fromMe` do `useAutoScroll`, para os dois concordarem.
       */
      const m = lastMsgForRecentRef.current;
      const minha =
        isOutgoingMessage(m) ||
        m?.fromMe === true ||
        (myUserId != null && m?.autor_usuario_id != null && String(m.autor_usuario_id) === String(myUserId));
      if (minha) return;
      bumpScrollRecentNovas();
    });
    return () => cancelAnimationFrame(id);
  }, [lastMsgKey, loading, myUserId, syncScrollToRecentVisibility, bumpScrollRecentNovas]);

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    let touchStartY = 0;
    let touchActive = false;

    /* Gesto humano: encerra qualquer scroll programático (scrollToIndex do virtualizer,
       deslize "ir para recentes") para nada puxar a tela contra o dedo/roda. */
    const stopProgrammatic = () => {
      virtualThreadRef.current?.cancelProgrammaticScroll?.();
      if (smoothScrollCancelRef.current) {
        smoothScrollCancelRef.current();
        smoothScrollCancelRef.current = null;
      }
    };
    const onTouchStart = (e) => {
      touchActive = true;
      stopProgrammatic();
      userInterruptedOpenSnapRef.current = true;
      touchStartY = e.touches?.[0]?.clientY ?? 0;
      cancelThreadJump();
      lockUserScroll();
      releaseStickToBottom();
      cancelOpenSnapPendingRef.current?.();
    };
    const onTouchMove = (e) => {
      if (!touchActive) return;
      lockUserScroll();
      const y = e.touches?.[0]?.clientY ?? 0;
      if (Math.abs(touchStartY - y) > 4) releaseStickToBottom();
    };
    const onTouchEnd = () => {
      touchActive = false;
      const el = messagesContainerRef.current;
      if (el) {
        shouldStickToBottomRef.current = isNearBottom(el, 120);
      }
      scheduleUserScrollUnlock(headerCompact ? 200 : 160);
    };
    const onWheel = (e) => {
      if (e.deltaY < 0) stopProgrammatic();
      if (e.deltaY < 0) {
        userInterruptedOpenSnapRef.current = true;
        cancelThreadJump();
        lockUserScroll();
        releaseStickToBottom();
        cancelOpenSnapPendingRef.current?.();
        scheduleUserScrollUnlock(180);
      }
    };
    const onPointerDown = (e) => {
      const isTouchPointer = !e.pointerType || e.pointerType === "touch";
      const isScrollbarPointer = e.pointerType === "mouse" && e.target === el;
      if (!isTouchPointer && !isScrollbarPointer) return;
      stopProgrammatic();
      userInterruptedOpenSnapRef.current = true;
      cancelThreadJump();
      lockUserScroll();
      releaseStickToBottom();
      cancelOpenSnapPendingRef.current?.();
      if (isScrollbarPointer) scheduleUserScrollUnlock(240);
    };
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("wheel", onWheel);
      window.clearTimeout(userScrollUnlockTimerRef.current);
    };
  }, [scrollThreadId, releaseStickToBottom, lockUserScroll, scheduleUserScrollUnlock, cancelThreadJump]);

  /*
   * Reancoragem após carregar histórico antigo. Corre em `useLayoutEffect` e sem esperar
   * frames: o lote anterior é prepended no mesmo commit em que `loadingMore` volta a false,
   * e o antigo `rAF(rAF(restore))` deixava 2 frames pintados com o histórico já inserido mas
   * o scroll ainda na posição velha — era esse o salto ao chegar ao topo da conversa.
   * O reajuste tardio (rAF) continua, agora só para acomodar a remedição do virtualizer.
   */
  useLayoutEffect(() => {
    if (loadingMore) return undefined;
    const anchor = loadMoreAnchorRef.current;
    const fallback = loadMoreScrollRef.current;
    const hadCapture =
      anchor != null || (fallback.top !== 0 && fallback.height !== 0);
    if (!hadCapture) return undefined;

    /* Lê o valor do render atual: o ref homónimo só é atualizado num layout effect posterior. */
    const prepended =
      mensagensComSeparadores.length - loadMorePrevSeparatorCountRef.current;
    const el = messagesContainerRef.current;

    const applyAnchor = () => {
      let restored = false;
      if (anchor && prepended > 0 && virtualThreadRef.current?.restoreAfterPrepend) {
        restored = virtualThreadRef.current.restoreAfterPrepend(anchor, prepended) === true;
      }
      if (!restored && el && fallback.height > 0) {
        const diff = el.scrollHeight - fallback.height;
        if (diff > 0) el.scrollTop = fallback.top + diff;
      }
    };

    lockUserScroll();
    applyAnchor();
    loadMoreAnchorRef.current = null;
    loadMoreScrollRef.current = { top: 0, height: 0 };
    scheduleUserScrollUnlock(headerCompact ? 280 : 220);
  }, [loadingMore]);

  /** Mesma estratégia do scroll ao topo: grava âncora antes do `loadMore` para restaurar posição após o lote. */
  const handleLoadOlderMessagesClick = useCallback(() => {
    const st = useConversaStore.getState();
    if (!st.hasMore || st.loadingMore || !st.cursor || st.conversa?.mensagens_bloqueadas) return;
    captureLoadMoreAnchor();
    st.loadAllMessages?.();
  }, [captureLoadMoreAnchor]);

  const handleDropFile = useCallback(
    (file, opts = {}) => {
      if (!file) return;
      openMediaSendPreview(file, opts);
    },
    [openMediaSendPreview]
  );

  const garantirConversaAbertaParaEnvio = useCallback(async () => {
    const atual = useConversaStore.getState().conversa;
    const alvo = atual && String(atual.id) === String(conversaId) ? atual : conversa;
    if (!isClosedAttendance(alvo)) return true;
    try {
      await reabrirConversa(conversaId, { paraEnviar: true });
      reabertaParaEnvioRef.current = conversaId;
      return true;
    } catch (e) {
      showToast({
        type: "error",
        title: "Erro ao reabrir",
        message: e?.response?.data?.error || e?.message || "Tente novamente.",
      });
      return false;
    }
  }, [conversaId, conversa, reabrirConversa, showToast]);

  /**
   * Contato aberto pela busca + envio: sai da pesquisa e mostra a Minha fila com a conversa
   * no topo (fluxo do WhatsApp). Marcos seguros por caso:
   * - já é minha (responsável/co-atendente/grupo fixado): troca no próprio clique — o envio
   *   não muda o dono, então não há o que esperar;
   * - encerrada: troca quando o reabrir confirma;
   * - livre: troca quando o servidor aceita o envio (o auto-assumir já gravou).
   * Envio que falha antes do marco mantém a busca (a conversa não passou a ser minha).
   */
  const beginSearchResultSendTransition = useCallback(() => {
    if (!isChatListSearchActive()) return null;
    const source = resolveConversaParaMinhaFila(conversaId, fromChat || conversa || null);
    const isGroupSource = isGroupConversation(source);
    const shouldMove = shouldMoveSearchedConversationToMinhaFila(source, user, {
      searchActive: true,
      isGroup: isGroupSource,
    });
    if (!shouldMove) return null;

    let completed = false;
    const complete = () => {
      if (completed) return;
      completed = true;
      requestMinhaFilaAposEnvioDaBusca(conversaId);
    };
    const jaNaMinhaFila =
      (isGroupSource && source?.fixada === true) ||
      (!isGroupSource && isConversaJaVinculadaAoUsuario(source, user));
    if (jaNaMinhaFila) {
      // Depois do trecho síncrono do envio (bolha otimista já na thread e no card).
      queueMicrotask(complete);
    }
    return {
      afterConversationReady: isClosedAttendance(source) ? complete : null,
      afterSendAccepted: complete,
    };
  }, [conversa, conversaId, fromChat, user]);

  const { lerCitacao, consumirCitacao, devolverCitacao } = useMediaReplyQuote({
    conversaId,
    replyTo,
    setReplyTo,
    nome,
    chat: fromChat ?? conversa,
    composerRef,
  });

  const {
    handleEnviarArquivo,
    handleFileInputChange,
    handleCameraInputChange,
    handleFototecaInputChange,
    handleIncomingFiles,
    handleDocumentInputChange,
    handleConfirmSendFile,
    handleConfirmSendImageMobile,
    sendStickerFile,
    handleStickerInputChange,
  } = useConversationOutboundMedia({
    conversaId,
    conversa,
    user,
    podeEnviar,
    showToast,
    debugMessageBoundary,
    clearPending,
    garantirConversaAbertaParaEnvio,
    focusMessageInput,
    reconciliarMensagem,
    marcarMensagemTempErro,
    marcarMensagemEnvioIncerto,
    applyOutboundSendFailure,
    removerMensagemTemp,
    appendOutgoingOptimisticMessage,
    applyOutgoingStatusOptimistic,
    scheduleArquivoSendConsistencyCheck,
    setSendingTracked,
    refresh,
    handleDropFile,
    composerRef,
    arquivoEnvioInFlightRef,
    audioRetryFilesRef,
    enviarAudioQueueRef,
    shouldStickToBottomRef,
    pendingFile,
    pendingPreview,
    pendingCaption,
    pendingSendOptions,
    pendingConversaIdRef,
    pendingWorkFileRef,
    confirmSendLockRef,
    beginSearchResultSendTransition,
    lerCitacao,
    consumirCitacao,
  });

  const { dropActive, fileDropHandlers } = useConversationFileDrop({
    enabled: Boolean(conversaId) && !mediaViewer,
    onFiles: handleIncomingFiles,
  });
  /* Colar arquivo no campo: identidade estável (o composer é memo) sempre chamando a versão atual. */
  const handleIncomingFilesRef = useRef(handleIncomingFiles);
  handleIncomingFilesRef.current = handleIncomingFiles;
  const handlePasteFiles = useCallback((files) => handleIncomingFilesRef.current?.(files), []);

  const enviarTextoEmAndamentoRef = useRef(false);
  const enviarTextoQueueRef = useRef(Promise.resolve());
  // Mantém a mesma chave idempotente somente para uma nova tentativa explícita do mesmo texto.
  // É memória local de transporte; não altera interface, bolhas, ícones ou fluxos de mídia.
  const manualTextRetryRef = useRef(null);

  const handleEnviar = useCallback(async (forcedText) => {
    if (editingMessageRef.current && handleSaveEditRef.current) {
      return handleSaveEditRef.current(forcedText);
    }
    if (!conversaId) return;
    if (!podeEnviar) {
      showToast({
        type: "warning",
        title: "Conversa não assumida",
        message: "Clique em Assumir para enviar mensagens.",
      });
      return;
    }

    const forcedLooksLikeEvent =
      forcedText &&
      typeof forcedText === "object" &&
      ("nativeEvent" in forcedText || "preventDefault" in forcedText || "currentTarget" in forcedText);
    const t = safeString(forcedLooksLikeEvent ? undefined : forcedText).trim();
    if (!t) return;
    const searchResultSendTransition = beginSearchResultSendTransition();
    /*
     * Reabrir pelo envio (16/11/2026): antes o `await garantirConversaAbertaParaEnvio()`
     * corria AQUI, antes da bolha e fora da fila. (1) Enter apagava o campo e nenhuma bolha
     * aparecia durante a ida ao servidor. (2) O reabrir já marca a conversa como aberta de
     * forma otimista, então uma 2.ª mensagem enviada nessa janela pulava o reabrir e entrava
     * PRIMEIRO na fila — o cliente recebia a msg2 antes da msg1. Agora a bolha nasce já e o
     * reabrir é o 1.º passo do `runSend`, dentro da fila serializada: a ordem é a do Enter.
     */
    const precisaReabrir = (() => {
      const atual = useConversaStore.getState().conversa;
      const alvo = atual && String(atual.id) === String(conversaId) ? atual : conversa;
      return isClosedAttendance(alvo);
    })();
    const socket = getSocket();
    if (socket?.connected) socket.emit("typing_stop", { conversa_id: conversaId });
    const chatParaNome = fromChat ?? conversa;
    const replyMeta = buildReplyMetaForPersist(replyTo, nome, chatParaNome);
    const retryCandidate = manualTextRetryRef.current;
    let isManualRetry =
      retryCandidate &&
      String(retryCandidate.conversaId) === String(conversaId) &&
      retryCandidate.texto === t;
    if (isManualRetry) {
      // Só é "nova tentativa da mesma mensagem" se a anterior AINDA não teve desfecho. Se ela
      // já foi confirmada por fora (socket ou fila automática) e o atendente manda o mesmo
      // texto de novo ("ok"… "ok"), é uma mensagem NOVA: reaproveitar o id antigo fazia o
      // backend responder "já existe" e a segunda sumia sem erro e sem ser enviada.
      const anterior = (useConversaStore.getState().mensagens || []).find(
        (m) => String(m?.tempId ?? m?.client_temp_id ?? "") === String(retryCandidate.tempId)
      );
      if (anterior) {
        const stAnterior = String(anterior.status_mensagem ?? anterior.status ?? "").toLowerCase();
        const semDesfecho =
          anterior.id == null ||
          anterior.envio_erro === true ||
          anterior.envio_incerto === true ||
          anterior.aguardando_conexao === true ||
          ["erro", "error", "failed", "falhou", "blocked", "status_indefinido", "aguardando_conexao"].includes(stAnterior);
        if (!semDesfecho) isManualRetry = false;
      }
    }
    if (retryCandidate && !isManualRetry) manualTextRetryRef.current = null;

    const optimisticMsg = buildOptimisticOutgoingMessage({
      conversaId,
      texto: t,
      replyMeta: replyMeta || undefined,
      ...(isManualRetry ? { tempId: retryCandidate.tempId } : {}),
    });
    const tempId = optimisticMsg.tempId;
    let revertOutgoingStatus = applyOutgoingStatusOptimistic();
    const revertModoSimples = appendOutgoingOptimisticMessage(optimisticMsg);
    setReplyTo(null);

    // Grava a intenção de envio ANTES do POST. Até aqui a mensagem só era persistida depois de
    // uma falha: um F5, o fechamento da aba ou o encerramento do app com o POST em andamento
    // (ou com a mensagem ainda na fila atrás de outra) a perdia sem deixar rastro. "Em voo" =
    // o envio ao vivo tem prioridade; se a aba morrer, a fila assume com o MESMO id (o backend
    // deduplica). O item sai da fila na resposta, de sucesso ou de recusa definitiva.
    const gravarIntencaoEmVoo = () =>
      enqueueOutboxText({
        conversaId,
        texto: t,
        tempId,
        replyMeta: replyMeta || null,
        criadoEm: optimisticMsg.criado_em,
        modo: OUTBOX_MODO_INCERTO,
        emVooMs: OUTBOX_EM_VOO_MS,
      });
    // Conversa encerrada: a intenção só é gravada depois de o reabrir confirmar (dentro do
    // runSend). Gravada antes, um F5 durante o reabrir deixava a fila offline a mandar a
    // mensagem para uma conversa que continuava encerrada.
    if (!isBrowserOffline() && !precisaReabrir) gravarIntencaoEmVoo();

    /* O reabrir falhou: desfaz a bolha e devolve o texto, como o fluxo antigo fazia antes de
       pintar a bolha. Se já há texto no campo (outra mensagem que falhou antes), acrescenta
       numa linha nova para não perder nenhuma e manter a ordem. */
    const desfazerEnvioPorFalhaAoReabrir = () => {
      removeFromOutbox(tempId);
      revertModoSimples?.();
      revertOutgoingStatus?.();
      useConversaStore.getState().removerMensagemTemp?.(tempId);
      if (String(useConversaStore.getState().selectedId) === String(conversaId)) {
        const draftAtual = String(composerRef.current?.getText?.() ?? "");
        composerRef.current?.setText?.(draftAtual.trim() ? `${draftAtual}\n${t}` : t);
        if (replyTo) setReplyTo(replyTo);
      }
    };

    const enfileirarOffline = () => {
      enqueueOutboxText({
        conversaId,
        texto: t,
        tempId,
        replyMeta: replyMeta || null,
        criadoEm: optimisticMsg.criado_em,
      });
      marcarMensagemAguardandoConexao(tempId);
      const toastKey = `out-${tempId}-offline`;
      if (shouldShowOutboundToast(toastKey)) {
        showToast({
          type: "warning",
          title: "Aguardando conexão",
          message: "A mensagem ficará visível e será enviada automaticamente quando a internet voltar.",
        });
      }
      // Preserva o tempId para retry manual do mesmo texto, se o usuario insistir.
      manualTextRetryRef.current = { conversaId, texto: t, tempId };
      // Arma o backoff do auto-flush: "Network Error" com navigator.onLine=true (backend
      // fora do ar) não dispara o evento `online` — sem isto a fila esperava para sempre.
      pokeOutboxAutoFlush("envio_offline");
    };

    const runSend = async () => {
      let envioFalhou = false;
      enviarTextoEmAndamentoRef.current = true;
      setSendingTracked(true);
      try {
        // 1.º passo, dentro da fila: garante a conversa aberta (reabre se estiver encerrada).
        // Antes do teste de offline de propósito: sem rede o reabrir falha e a mensagem volta
        // ao campo, exatamente como antes — nunca vai para a fila offline de conversa fechada.
        const conversaAberta = await garantirConversaAbertaParaEnvio();
        if (!conversaAberta) {
          envioFalhou = true;
          desfazerEnvioPorFalhaAoReabrir();
          return;
        }
        searchResultSendTransition?.afterConversationReady?.();
        // Encerrada: no clique o status otimista não se aplicava (conversa ainda fechada).
        // Reaberta agora, aplica — senão o card mostrava "Em atendimento" até o realtime
        // trocar para "Aguardando cliente".
        if (precisaReabrir && !revertOutgoingStatus) {
          revertOutgoingStatus = applyOutgoingStatusOptimistic();
        }

        // Sem internet: bolha ja esta na tela; persiste e espera reconexao.
        // Nao chama a API (evitaria timeout longo) e nao marca erro.
        if (isBrowserOffline()) {
          enfileirarOffline();
          return;
        }

        // Renova a janela "em voo": a mensagem pode ter esperado na fila atrás de outro envio.
        gravarIntencaoEmVoo();
        const res = await enviarMensagem(
          conversaId,
          t,
          replyMeta || undefined,
          tempId,
          { retryManual: !!isManualRetry }
        );
        // Se chegou resposta, nao ha pendencia offline deste tempId.
        removeFromOutbox(tempId);
        const resMsgId = res?.mensagem?.id ?? res?.id;
        const realMsg = normalizeTextSendApiToMessage(res, conversaId);
        if (realMsg) {
          reconciliarMensagem(tempId, realMsg);
        }
        if (res?.mensagem?.id && replyMeta) {
          saveReplyMeta(conversaId, res.mensagem.id, replyMeta);
        }
        if (res?.ok === false && (resMsgId == null || resMsgId === "")) {
          marcarMensagemTempErro(tempId);
        }
        // HTTP 200 com falha DEFINITIVA no corpo (status erro/blocked + motivo): sem este
        // aviso a falha era silenciosa — a bolha mudava de ícone mas nada explicava o porquê.
        // Falha transitória (status pending) segue sem toast: o retry automático resolve.
        const resStatusFinal = String(res?.status ?? res?.mensagem?.status ?? "").toLowerCase();
        if (resStatusFinal === "erro" || resStatusFinal === "failed" || resStatusFinal === "blocked") {
          showToast({
            type: "error",
            title: resStatusFinal === "blocked" ? "Envio bloqueado" : "Falha ao enviar",
            message: String(res?.motivo || "A mensagem não foi enviada ao WhatsApp. Use o Reenviar na bolha."),
          });
        }
        manualTextRetryRef.current = null;
        searchResultSendTransition?.afterSendAccepted?.();
      } catch (err) {
        envioFalhou = true;
        console.error("Erro ao enviar mensagem:", err);
        const classifiedEarly = classifyOutboundAxiosError(err);
        // Offline puro: a mensagem nunca chegou ao backend. Persistir e manter relogio.
        // Nao reverter status otimista da conversa nem tratar como "incerto".
        if (classifiedEarly.kind === OUTBOUND_ERROR_KIND.OFFLINE || isBrowserOffline()) {
          enfileirarOffline();
          focusMessageInput();
          return;
        }

        revertModoSimples?.();
        revertOutgoingStatus?.();
        const is403 = err?.response?.status === 403;
        const failureData = err?.response?.data;
        const persistedFailure = normalizeTextSendApiToMessage(failureData, conversaId);
        if (persistedFailure) {
          reconciliarMensagem(tempId, persistedFailure);
        }
        const classified = applyOutboundSendFailure(tempId, err, {
          toastTitle: "Falha ao enviar",
          mensagemId: failureData?.id ?? persistedFailure?.id ?? null,
        });
        // Falha INCERTA (timeout/5xx/429/sem resposta): além do estado "verificando…",
        // PERSISTE a intenção na outbox (modo incerto) — antes, um F5 aqui perdia a
        // mensagem em silêncio. O reenvio automático usa o MESMO client_temp_id; se o
        // backend já tinha recebido, responde `deduplicated` — nunca duplica no cliente.
        if (classified.uncertain && failureData?.id == null) {
          enqueueOutboxText({
            conversaId,
            texto: t,
            tempId,
            replyMeta: replyMeta || null,
            criadoEm: optimisticMsg.criado_em,
            modo: OUTBOX_MODO_INCERTO,
          });
          // Agendado (não imediato): o servidor pode estar lento — o 1º retry respeita o
          // backoff (~15s + jitter) e o Retry-After de um 429, quando presente.
          scheduleOutboxAutoFlush(classified.retryAfterMs ?? null);
        } else {
          // Recusa definitiva (ou falha já registrada no servidor): nada a reenviar pela fila.
          removeFromOutbox(tempId);
        }
        // Timeout/rede: preserva client_temp_id para reconciliar sem duplicar.
        // Falha confirmada: mesmo texto no próximo clique reutiliza o tempId — inclusive a recusa
        // definitiva SEM id (o texto volta ao campo): antes o Enter criava uma 2.ª bolha e a
        // conversa ficava com a mesma frase duas vezes, uma com "!" e outra enviada (26/11/2026).
        if (!is403) {
          manualTextRetryRef.current = {
            conversaId,
            texto: t,
            tempId,
          };
        } else if (manualTextRetryRef.current?.tempId === tempId) {
          manualTextRetryRef.current = null;
        }
        // Restaura o texto no composer SOMENTE se estiver vazio — se o atendente já
        // continuou digitando um novo rascunho, não sobrescrever/misturar com o texto
        // que falhou (ele fica preservado na bolha de erro, com botão de retry).
        // E somente se ESTA conversa ainda estiver aberta: o composer é compartilhado entre
        // conversas, então devolver o texto depois de o atendente trocar de conversa colocava a
        // mensagem (e a citação) de um cliente no campo de digitação de outro.
        const mesmaConversaAberta =
          String(useConversaStore.getState().selectedId) === String(conversaId);
        let textoDevolvido = false;
        if (!classified.uncertain && mesmaConversaAberta) {
          const draftAtual = String(composerRef.current?.getText?.() ?? "").trim();
          if (!draftAtual) {
            composerRef.current?.setText?.(t);
            textoDevolvido = true;
          }
          // A citação volta junto com o texto, nunca sozinha: com o atendente já digitando
          // outra mensagem, ela grudava no rascunho novo e a próxima mensagem saía citando a
          // mensagem errada (27/11/2026).
          if (replyTo && textoDevolvido) setReplyTo(replyTo);
        }
        // Cursor no fim SÓ quando o texto voltou ao campo: com o atendente já digitando outro
        // rascunho, mover o cursor jogava a próxima tecla para o fim do texto (27/11/2026).
        focusMessageInput(textoDevolvido ? { caretEnd: true } : undefined);
      } finally {
        enviarTextoEmAndamentoRef.current = false;
        setSendingTracked(false);
      }
      if (!envioFalhou) {
        focusMessageInput();
      }
    };

    enviarTextoQueueRef.current = enviarTextoQueueRef.current
      .catch(() => {})
      .then(runSend);
    await enviarTextoQueueRef.current;
  }, [
    conversaId,
    replyTo,
    showToast,
    appendOutgoingOptimisticMessage,
    applyOutgoingStatusOptimistic,
    reconciliarMensagem,
    marcarMensagemTempErro,
    marcarMensagemAguardandoConexao,
    applyOutboundSendFailure,
    nome,
    conversa,
    fromChat,
    podeEnviar,
    garantirConversaAbertaParaEnvio,
    beginSearchResultSendTransition,
    focusMessageInput,
    setSendingTracked,
  ]);

  const {
    pixModalOpen,
    setPixModalOpen,
    pixConfigLoading,
    pixConfigSaving,
    pixActionBusy,
    pixTipoChave,
    setPixTipoChave,
    pixChave,
    setPixChave,
    pixNomeRecebedor,
    setPixNomeRecebedor,
    pixMensagemPadrao,
    setPixMensagemPadrao,
    fetchPixConfigIfNeeded,
    handleSalvarPixConfig,
    handlePixMenuClick,
  } = usePixConfig({
    conversaId,
    sending,
    podeEnviar,
    showToast,
    handleEnviar,
    composerRef,
  });

  const handleThreadReaction = useCallback(
    (msg, reaction) => {
      handleSendReaction(msg, reaction);
      if (compactMessageUx && selectMode && msg?.id && selectedMsgIds?.[String(msg.id)]) {
        exitSelectMode();
      }
    },
    [compactMessageUx, exitSelectMode, handleSendReaction, selectMode, selectedMsgIds]
  );

  const handleThreadRemoveReaction = useCallback(
    (msg) => {
      handleRemoveReaction(msg);
      if (compactMessageUx && selectMode && msg?.id && selectedMsgIds?.[String(msg.id)]) {
        exitSelectMode();
      }
    },
    [compactMessageUx, exitSelectMode, handleRemoveReaction, selectMode, selectedMsgIds]
  );

  const {
    forwardOpen,
    forwardMsgs,
    forwardQuery,
    setForwardQuery,
    forwardSending,
    forwardCandidates,
    forwardGrupos,
    forwardGruposLoading,
    forwardClientes,
    forwardClientesLoading,
    forwardColaboradoresFiltered,
    forwardColaboradoresLoading,
    forwardSelectedConversaIds,
    forwardSelectedClienteIds,
    forwardMax10Msg,
    forwardMultiProgress,
    forwardPreviewLabel,
    closeForward,
    openForwardFromSelection,
    toggleForwardConversaSelect,
    toggleForwardClienteSelect,
    confirmForwardToCliente,
    confirmForwardTo,
    confirmForwardToColaborador,
    confirmForwardToMany,
    confirmForwardToSelected,
  } = useForwardFlow({
    conversa,
    conversaId,
    user,
    showToast,
    exitSelectMode,
  });

  const handleReplyAction = useCallback((msg) => {
    if (editingMessageRef.current) {
      exitEditMode();
    }
    /*
     * Deslizar para responder na última mensagem (27/11/2026): o gesto segura a trava de
     * scroll do toque, então a barra de resposta encolhia a thread sem reancorar e a mensagem
     * citada ficava atrás da barra. Quem estava no fim continua no fim (um snap após o commit).
     */
    const threadEl = messagesContainerRef.current;
    const estavaNoFim = !!threadEl && isNearBottom(threadEl, 120);
    setReplyTo(msg || null);
    focusMessageInput();
    if (estavaNoFim) {
      requestAnimationFrame(() => {
        const c = messagesContainerRef.current;
        if (!c) return;
        shouldStickToBottomRef.current = true;
        snapThreadToBottom(c, virtualThreadRef, { min: true, followUpFrame: false });
      });
    }
  }, [exitEditMode, focusMessageInput]);

  const handleEditAction = useCallback((msg) => {
    if (!msg?.id) return;
    // Segunda barreira da janela de 15 min (a primeira e o proprio item do menu, recalculado
    // na abertura). Cobre o menu que ficou aberto na virada do prazo: sem isto o atendente
    // entrava em edicao, redigitava o texto inteiro e so no "salvar" descobria que nao dava
    // mais — perdendo o que escreveu e o rascunho que estava no composer.
    if (!isInternalNoteEditTipo(msg)) {
      const criadoMs = parseCriadoEmMs(msg?.criado_em);
      const expirou = !Number.isFinite(criadoMs) || Date.now() - criadoMs >= EDIT_WINDOW_MS;
      if (expirou) {
        showToast({
          type: "info",
          title: "Prazo de edição encerrado",
          message: "O WhatsApp só permite editar mensagens enviadas há menos de 15 minutos.",
        });
        return;
      }
    }
    if (composerRef.current?.isRecording?.()) {
      composerRef.current?.cancelRecording?.();
    }
    composerRef.current?.closePanels?.();
    setReplyTo(null);
    if (!editDraftBackupRef.current) {
      editDraftBackupRef.current = {
        conversaId,
        text: String(composerRef.current?.getText?.() ?? ""),
      };
    }
    setEditingMessage(msg);
    composerRef.current?.setText?.(getEditableComposerText(msg));
    focusMessageInput({ force: true, caretEnd: true });
  }, [conversaId, focusMessageInput, showToast]);

  const handleSaveEdit = useCallback(async (forcedText) => {
    const msg = editingMessageRef.current;
    if (!conversaId || !msg?.id) return;

    const forcedLooksLikeEvent =
      forcedText &&
      typeof forcedText === "object" &&
      ("nativeEvent" in forcedText || "preventDefault" in forcedText || "currentTarget" in forcedText);
    const nextTexto = safeString(forcedLooksLikeEvent ? undefined : forcedText).trim();
    const allowEmpty = isMediaCaptionEditTipo(msg.tipo);
    if (!allowEmpty && !nextTexto) {
      showToast({
        type: "warning",
        title: "Texto vazio",
        message: "Digite o texto da mensagem para salvar a edição.",
      });
      return;
    }

    const maxLen = isInternalNoteEditTipo(msg)
      ? INTERNAL_NOTE_MAX_LEN
      : allowEmpty
        ? CAPTION_EDIT_MAX_LEN
        : TEXT_EDIT_MAX_LEN;
    if (nextTexto.length > maxLen) {
      showToast({
        type: "warning",
        title: "Texto longo demais",
        message: `O texto excede ${maxLen} caracteres.`,
      });
      return;
    }

    const store = useConversaStore.getState();
    const current =
      (store.mensagens || []).find((m) => m?.id != null && String(m.id) === String(msg.id)) || msg;
    const prevTexto = current?.texto;
    const prevConteudo = current?.conteudo;
    const prevEditado = current?.editado === true || current?.editada === true;
    const prevEditadaEm = current?.editada_em ?? null;

    const optimisticPartial = {
      texto: nextTexto,
      conteudo: nextTexto,
      editado: true,
      editada: true,
      // Sem `editada_em` aqui, a assinatura visual da linha (messageRowVisualSignature) podia
      // nao mudar numa SEGUNDA edicao de texto longo: ela trunca o texto em 512 caracteres, e
      // os flags ja estavam ligados. A bolha so repintava quando a resposta chegava. Com o
      // carimbo, toda edicao muda a assinatura e pinta na hora; o rollback no catch restaura
      // o valor anterior.
      editada_em: new Date().toISOString(),
    };
    store.patchMensagem(msg.id, optimisticPartial, { conversa_id: conversaId, preserveOrder: true });

    const row = getChatByIdFromStore(conversaId);
    const um = row?.ultima_mensagem;
    const editedLast = !!(um && String(um.id) === String(msg.id));
    if (editedLast) {
      useChatStore.getState().setUltimaMensagem(conversaId, {
        ...um,
        texto: nextTexto,
        conteudo: nextTexto,
        editado: true,
        editada: true,
      });
    }

    setEditSaving(true);
    /* O utilizador pode trocar de conversa durante o PATCH. A troca já limpou a edição e
       restaurou o rascunho da conversa nova; mexer no composer depois disso apagava o
       rascunho DELA (e o foco forçado abria o teclado no mobile). */
    const aindaNestaConversa = () =>
      String(useConversaStore.getState().selectedId ?? "") === String(conversaId ?? "");
    try {
      const res = await editarMensagem(conversaId, msg.id, { texto: nextTexto });
      const saved = res?.mensagem;
      if (saved) {
        useConversaStore.getState().patchMensagem(
          msg.id,
          {
            texto: saved.texto ?? nextTexto,
            conteudo: saved.conteudo ?? saved.texto ?? nextTexto,
            editado: true,
            editada: true,
            editada_em: saved.editada_em ?? new Date().toISOString(),
          },
          { conversa_id: conversaId, preserveOrder: true }
        );
      }
      if (res?.ultima_mensagem) {
        useChatStore.getState().setUltimaMensagem(conversaId, res.ultima_mensagem);
      }
      if (aindaNestaConversa()) {
        setEditingMessage(null);
        restoreComposerDraftAfterEdit();
      }
    } catch (e) {
      console.error("Erro ao editar mensagem:", e);
      useConversaStore.getState().patchMensagem(
        msg.id,
        {
          texto: prevTexto,
          conteudo: prevConteudo,
          editado: prevEditado,
          editada: prevEditado,
          editada_em: prevEditadaEm,
        },
        { conversa_id: conversaId, preserveOrder: true }
      );
      if (editedLast && um) {
        useChatStore.getState().setUltimaMensagem(conversaId, um);
      }
      const apiMsg = e?.response?.data?.error;
      showToast({
        type: "error",
        title: "Falha ao editar",
        message: apiMsg || "Não foi possível editar a mensagem.",
      });
      if (aindaNestaConversa()) focusMessageInput({ force: true });
    } finally {
      setEditSaving(false);
    }
  }, [conversaId, focusMessageInput, restoreComposerDraftAfterEdit, showToast]);

  handleSaveEditRef.current = handleSaveEdit;

  const handleInfoAction = useCallback((msg) => {
    if (!msg) return;
    setMsgInfo(msg);
    setMsgInfoOpen(true);
  }, []);

  const handleCopyResult = useCallback((ok) => {
    showToast(
      ok
        ? { type: "success", variant: "snack", title: "Mensagem copiada" }
        : { type: "error", title: "Falha ao copiar", message: "Não foi possível copiar. Tente novamente." }
    );
  }, [showToast]);

  const handleForwardAction = useCallback((msg) => {
    if (!msg?.id || msg.apagada_para_todos || isInternalNoteEditTipo(msg)) {
      if (msg?.apagada_para_todos) {
        showToast({
          type: "info",
          title: "Não disponível",
          message: "Não é possível encaminhar uma mensagem apagada.",
        });
      } else if (isInternalNoteEditTipo(msg)) {
        showToast({
          type: "info",
          title: "Não disponível",
          message: "Notas internas não podem ser encaminhadas.",
        });
      }
      return;
    }
    // Estilo WhatsApp: entra no modo de seleção com a mensagem já marcada, para o
    // usuário poder marcar outras. A seta na barra inferior abre o seletor de destinos.
    startSelect(msg);
    setForwardSelectIntent(true);
  }, [showToast, startSelect, setForwardSelectIntent]);

  const handleForwardFromMediaViewer = useCallback(() => {
    const msg = mediaViewer?.sourceMsg;
    closeMediaViewer();
    if (!msg?.id || msg.apagada_para_todos) return;
    handleForwardAction(msg);
  }, [mediaViewer, closeMediaViewer, handleForwardAction]);

  const handleForwardAdvance = useCallback(() => {
    // Lê a lista na hora do clique: `mensagens` nas deps recriava o callback a cada
    // mensagem nova e re-renderizava a barra de seleção (memo) sem necessidade.
    openForwardFromSelection(orderedSelectedIds, useConversaStore.getState().mensagens);
  }, [openForwardFromSelection, orderedSelectedIds]);

  /*
   * Confirmação dentro do app (26/11/2026) no lugar do `window.confirm` — a caixa cinza do
   * navegador ("127.0.0.1 diz…", com "(id 1023)" no texto) era o momento menos profissional do
   * fluxo. Promessa: os handlers seguem lineares (`if (!(await askConfirm(...))) return`).
   */
  const [confirmReq, setConfirmReq] = useState(null);
  const confirmReqRef = useRef(null);
  confirmReqRef.current = confirmReq;
  const askConfirm = useCallback(
    (opts) =>
      new Promise((resolve) => {
        confirmReqRef.current?.resolve?.(false);
        setConfirmReq({ ...opts, resolve });
      }),
    []
  );
  const settleConfirm = useCallback((value) => {
    const req = confirmReqRef.current;
    if (!req) return;
    confirmReqRef.current = null;
    setConfirmReq(null);
    req.resolve(value);
  }, []);
  useEffect(() => {
    /* Trocou de conversa com a confirmação aberta: responde "não". */
    settleConfirm(false);
  }, [conversaId, settleConfirm]);

  const handleDeleteForMe = useCallback(
    async (msg) => {
      if (!conversaId || !msg?.id) return;
      const preview = snippetFromMsg(msg).slice(0, 120);
      const isMedia = isRichMediaMessage(msg);
      const ok = await askConfirm({
        title: isMedia ? "Apagar mídia para você?" : "Apagar mensagem para você?",
        confirmLabel: "Apagar para mim",
        preview: preview || (isMedia ? "(mídia)" : "(sem texto)"),
        body: isMedia
          ? "Ela some só da sua visualização: continua para os outros atendentes, no servidor e no WhatsApp."
          : "Ela some só da sua visualização. Os outros atendentes continuam vendo.",
      });
      if (!ok) return;
      try {
        await excluirMensagem(conversaId, msg.id, { scope: "me" });
        removerMensagem(msg.id);
        showToast({ type: "success", title: "Apagada para mim", message: "A mensagem foi removida da sua visualização." });
      } catch (e) {
        console.error("Erro ao apagar pra mim:", e);
        showToast({ type: "error", title: "Falha ao apagar", message: e.response?.data?.error || "Não foi possível apagar a mensagem." });
      }
    },
    [askConfirm, conversaId, showToast, removerMensagem]
  );

  const handleDeleteForEveryone = useCallback(
    async (msg) => {
      if (!conversaId || msg?.apagada_para_todos) return;
      const mid = msg?.id;
      if (mid == null || String(mid).trim() === "") {
        showToast({
          type: "warning",
          title: "Aguarde confirmação",
          message: "Só é possível apagar para todos depois que a mensagem for confirmada pelo servidor.",
        });
        return;
      }
      if (!msg?.whatsapp_id) {
        showToast({
          type: "warning",
          title: "Aguarde a confirmação",
          message: "Só é possível apagar para todos depois que o WhatsApp confirmar a mensagem.",
        });
        return;
      }
      // regra: "para todos" somente para mensagens enviadas por mim
      const souAutor =
        (msg?.autor_usuario_id != null && String(msg.autor_usuario_id) === String(myUserId)) ||
        (msg?.autor_usuario_id == null && isOutgoingMessage(msg));
      if (!myUserId || !souAutor) {
        showToast({
          type: "info",
          title: "Somente suas mensagens",
          message: "Você só pode apagar para todos mensagens enviadas por você.",
        });
        return;
      }
      const preview = snippetFromMsg(msg).slice(0, 120);
      const isMedia = isRichMediaMessage(msg);
      const ok = await askConfirm({
        title: isMedia ? "Apagar mídia para todos?" : "Apagar mensagem para todos?",
        confirmLabel: "Apagar para todos",
        preview: preview || (isMedia ? "(mídia)" : "(sem texto)"),
        body: "Some do WhatsApp do contato. Aqui no painel fica um aviso de que você a apagou.",
      });
      if (!ok) return;
      try {
        const res = await excluirMensagem(conversaId, mid);
        const apagada = res?.mensagem || {};
        marcarMensagemApagadaParaTodos(mid, {
          euQueApaguei: true,
          apagada_em: apagada.apagada_em ?? null,
          apagada_por_usuario_id: apagada.apagada_por_usuario_id ?? myUserId ?? null,
          apagada_por_nome: apagada.apagada_por_nome ?? null,
        });
        showToast({
          type: "success",
          title: "Apagada para todos",
          message: "Removida no WhatsApp do contato. Aqui o histórico mostra que você a apagou.",
        });
      } catch (e) {
        console.error("Erro ao excluir mensagem:", e);
        const apiMsg = e?.response?.data?.error;
        showToast({
          type: "error",
          title: "Falha ao apagar",
          message: apiMsg || "Não foi possível apagar a mensagem.",
        });
      }
    },
    [askConfirm, conversaId, myUserId, showToast, marcarMensagemApagadaParaTodos]
  );

  /*
   * Apagar em lote (26/11/2026): antes eram pedidos um a um, a bolha só saía quando o socket
   * avisava (sem socket, ficava na tela com o toast "Apagadas") e o toast dizia
   * "mensagem(ns) removida(s)". Agora: 3 em paralelo, cada bolha sai assim que o servidor
   * confirma, contagem real, e as que falharem continuam selecionadas.
   */
  const [deleteSelectedBusy, setDeleteSelectedBusy] = useState(false);
  const handleDeleteSelected = useCallback(async () => {
    if (!conversaId || deleteSelectedBusy) return;
    const ids = Array.from(selectedSet);
    if (ids.length === 0) return;
    const n = ids.length;
    const ok = await askConfirm({
      title: `Apagar ${n} ${n === 1 ? "mensagem" : "mensagens"} para você?`,
      confirmLabel: "Apagar para mim",
      body:
        n === 1
          ? "Ela some só da sua visualização. Os outros atendentes continuam vendo."
          : "Elas somem só da sua visualização. Os outros atendentes continuam vendo.",
    });
    if (!ok) return;
    setDeleteSelectedBusy(true);
    const okIds = [];
    const failIds = [];
    try {
      for (let i = 0; i < ids.length; i += 3) {
        const lote = ids.slice(i, i + 3);
        // eslint-disable-next-line no-await-in-loop
        const res = await Promise.allSettled(
          lote.map((id) => excluirMensagem(conversaId, id, { scope: "me" }))
        );
        res.forEach((r, j) => {
          const id = lote[j];
          if (r.status === "fulfilled") {
            okIds.push(id);
            removerMensagem(id);
          } else {
            console.error("Erro ao excluir selecionada:", r.reason);
            failIds.push(id);
          }
        });
      }
    } finally {
      setDeleteSelectedBusy(false);
    }
    if (!failIds.length) {
      showToast({
        type: "success",
        variant: "snack",
        title: `${okIds.length} ${okIds.length === 1 ? "mensagem apagada" : "mensagens apagadas"}`,
      });
      exitSelectMode();
      return;
    }
    deselectIds(okIds);
    showToast({
      type: "error",
      title: okIds.length
        ? `${okIds.length} ${okIds.length === 1 ? "apagada" : "apagadas"}, ${failIds.length} ${failIds.length === 1 ? "falhou" : "falharam"}`
        : "Não foi possível apagar",
      message: "As que falharam continuam selecionadas. Tente de novo.",
    });
  }, [askConfirm, conversaId, deleteSelectedBusy, deselectIds, exitSelectMode, removerMensagem, selectedSet, showToast]);

  /*
   * Copiar várias (26/11/2026): trecho da conversa no formato do WhatsApp
   * "[26/11 13:20] Autor: texto", sempre no fuso da empresa. Mídia sem legenda vira "[foto]" etc.
   */
  const handleCopySelected = useCallback(async () => {
    const ids = new Set(orderedSelectedIds.map(String));
    if (!ids.size) return;
    const lista = (useConversaStore.getState().mensagens || [])
      .filter((m) => m?.id != null && ids.has(String(m.id)))
      .sort((a, b) => new Date(a?.criado_em || 0) - new Date(b?.criado_em || 0));
    const nomeContato = String(nome || "").trim() || "Contato";
    const linhas = lista.map((m) => {
      const d = new Date(m?.criado_em || 0);
      const quando = [formatDiaCurtoEmpresa(d), formatHoraEmpresa(d)].filter(Boolean).join(" ");
      const autor = isOutgoingMessage(m)
        ? String(m?.usuario_nome || "").trim() || "Você"
        : String(m?.remetente_nome || "").trim() || String(m?.remetente_telefone || "").trim() || nomeContato;
      const texto = textoDaMensagemParaCopia(m);
      return `${quando ? `[${quando}] ` : ""}${autor}: ${texto}`;
    });
    if (!linhas.length) return;
    const okCopy = await copyTextToClipboard(linhas.join("\n"));
    if (okCopy) {
      showToast({
        type: "success",
        variant: "snack",
        title: `${linhas.length} ${linhas.length === 1 ? "mensagem copiada" : "mensagens copiadas"}`,
      });
      exitSelectMode();
    } else {
      showToast({ type: "error", title: "Falha ao copiar", message: "Não foi possível copiar. Tente novamente." });
    }
  }, [exitSelectMode, nome, orderedSelectedIds, showToast]);

  const flashMessageById = useCallback((msgId) => {
    if (!msgId) return;
    const escaped =
      typeof CSS !== "undefined" && CSS.escape
        ? CSS.escape(String(msgId))
        : String(msgId).replace(/"/g, '\\"');
    const el = document.querySelector(`[data-msg-id="${escaped}"]`);
    if (!el) return;
    el.classList.remove("highlight-reply");
    void el.offsetWidth;
    el.classList.add("highlight-reply");
    window.setTimeout(() => el.classList.remove("highlight-reply"), 1700);
  }, []);

  const scrollToMsg = useCallback((msgId, options = {}) => {
    if (!msgId) return;
    const scrollBehavior = options.behavior || (headerCompact ? "auto" : "smooth");
    armThreadJump();

    const alignAndFlash = (attempt) => {
      const list = mensagensComSeparadoresRef.current;
      const idx = list.findIndex((it) => it && it.__type === "msg" && String(it.id) === String(msgId));
      if (idx >= 0 && virtualThreadRef.current?.scrollToIndex) {
        virtualThreadRef.current.scrollToIndex(idx, { align: "center", behavior: scrollBehavior });
        /*
         * O virtualizer ainda estima linhas fora da tela. Um segundo salto no frame
         * seguinte corrige o offset depois que o lote novo entra na lista — sem isso
         * o primeiro cálculo cai no topo e o snap devolve ao fim.
         */
        if (scrollBehavior === "auto" && attempt < 1) {
          requestAnimationFrame(() => alignAndFlash(attempt + 1));
          return;
        }
        window.setTimeout(() => flashMessageById(msgId), scrollBehavior === "auto" ? 60 : 260);
        return;
      }
      const escaped =
        typeof CSS !== "undefined" && CSS.escape
          ? CSS.escape(String(msgId))
          : String(msgId).replace(/"/g, '\\"');
      const el = document.querySelector(`[data-msg-id="${escaped}"]`);
      if (el) {
        el.scrollIntoView?.({ behavior: scrollBehavior, block: "center" });
        window.setTimeout(() => flashMessageById(msgId), scrollBehavior === "auto" ? 60 : 260);
        return;
      }
      if (attempt < 8) requestAnimationFrame(() => alignAndFlash(attempt + 1));
    };

    alignAndFlash(0);
  }, [armThreadJump, flashMessageById, headerCompact]);

  const {
    messageSearchOpen,
    setMessageSearchOpen,
    openMessageSearch,
    closeMessageSearch,
    handleSelectMessageSearchResult,
  } = useConversationSearch({
    conversaId,
    headerCompact,
    scrollToMsg,
    showToast,
    armThreadJump,
    prepareLoadOlder: captureLoadMoreAnchor,
  });

  const jumpToReply = useCallback((replyToId) => {
    const rid = safeString(replyToId);
    if (!rid) return;

    // Lê a lista atual da store no momento do clique. Com `mensagens` nas deps, as bolhas
    // guardavam um jumpToReply com lista DESATUALIZADA (threadRowPropsAreEqual não compara
    // callbacks) — o salto falhava para mensagens carregadas depois via loadMore.
    const list = useConversaStore.getState().mensagens || [];
    const byWaId = list.find((m) => safeString(m?.whatsapp_id) && String(m.whatsapp_id) === rid);
    if (byWaId?.id) return scrollToMsg(byWaId.id);

    // fallback: se veio id numérico do banco
    if (/^\d{1,15}$/.test(rid)) return scrollToMsg(rid);

    showToast({
      type: "info",
      title: "Mensagem não encontrada",
      message: "A mensagem respondida não está carregada neste histórico.",
    });
  }, [scrollToMsg, showToast]);

  /** Fecha modal de encaminhar (se aberto) e sai do modo seleção — botão X estilo WhatsApp. */
  const dismissSelectionOverlay = useCallback(() => {
    closeForward();
    exitSelectMode();
  }, [closeForward, exitSelectMode]);

  const onEscape = useCallback(() => {
    /* Cascata: 1 overlay/menu por ESC; sem overlay, sai só da conversa (sem alterar status). */
    // Passos imperativos do Composer primeiro (checam e fecham no mesmo passo).
    if (composerRef.current?.isRecording?.()) {
      composerRef.current?.cancelRecording?.();
      return;
    }
    if (composerRef.current?.closePanels?.()) return;

    const handled = runFirstActiveEscape(
      buildEscapeEntries(
        {
          mediaViewer,
          pendingFile,
          shareContactOpen,
          shareLocationOpen,
          pollOpen,
          pixModalOpen,
          msgInfoOpen,
          showTransferirSetor,
          showOrcamentoDrawer,
          showProdutosPanel,
          showClienteSide,
          showTimeline,
          tagsOpen,
          forwardOpen,
          selectMode,
          replyTo,
          editingMessage,
          messageSearchOpen,
        },
        {
          closeMediaViewer,
          clearPending,
          closeShareContact: handleShareContactClose,
          closeShareLocation: handleShareLocationClose,
          closePoll,
          closePixModal: () => setPixModalOpen(false),
          closeMsgInfo: () => {
            setMsgInfoOpen(false);
            setMsgInfo(null);
          },
          closeTransferirSetor: () => setShowTransferirSetor(false),
          closeOrcamentoDrawer: () => setShowOrcamentoDrawer(false),
          closeProdutosPanel: () => setShowProdutosPanel(false),
          closeClienteSide: () => setShowClienteSide(false),
          closeTimeline: () => setShowTimeline(false),
          closeTags: () => setTagsOpen(false),
          closeForward,
          dismissSelectionOverlay,
          clearEdit: exitEditMode,
          clearReply: () => setReplyTo(null),
          closeMessageSearch: () => setMessageSearchOpen(false),
        }
      )
    );
    if (handled) return;

    closeSelectedConversation({ preferHistoryBack: headerCompact });
  }, [
    mediaViewer,
    closeMediaViewer,
    pendingFile,
    clearPending,
    shareContactOpen,
    handleShareContactClose,
    shareLocationOpen,
    handleShareLocationClose,
    pollOpen,
    closePoll,
    pixModalOpen,
    msgInfoOpen,
    showTransferirSetor,
    showOrcamentoDrawer,
    showProdutosPanel,
    showClienteSide,
    showTimeline,
    tagsOpen,
    forwardOpen,
    selectMode,
    closeForward,
    dismissSelectionOverlay,
    editingMessage,
    exitEditMode,
    replyTo,
    messageSearchOpen,
    setMessageSearchOpen,
    setShowTimeline,
    headerCompact,
  ]);

  /*
   * Lista de atalhos (tecla "?"). Fica fora da cadeia de `conversationEscapeOrder.js` de
   * propósito: o próprio overlay trata o Escape num listener de captura, por isso não é
   * preciso mexer numa ordem que tem teste dedicado.
   */
  const [atalhosOpen, setAtalhosOpen] = useState(false);
  const abrirAtalhos = useCallback(() => setAtalhosOpen(true), []);
  const fecharAtalhos = useCallback(() => setAtalhosOpen(false), []);

  useGlobalHotkeys({
    // Callback estável: a arrow inline re-registrava o listener global de keydown a cada render.
    onToggleTimeline: toggleTimeline,
    onFocusInput: focusMessageInput,
    onEscape,
    onOpenSearch: openMessageSearch,
    onShowShortcuts: abrirAtalhos,
    disabled: loading,
  });

  const contactConversationOpeningRef = useRef(false);
  const handleConversarContact = useCallback(
    async (meta) => {
      if (!meta?.telefone) {
        showToast({ type: "warning", title: "Telefone indisponível", message: "Este contato não possui número para iniciar conversa." });
        return;
      }
      if (contactConversationOpeningRef.current) return;
      contactConversationOpeningRef.current = true;
      try {
        const whatsappInstanceId = resolveWhatsappInstanceIdForSharedContact(
          meta,
          conversa,
          fromChat
        );
        const data = await abrirConversaPorTelefone(
          meta.nome || "Contato",
          meta.telefone,
          whatsappInstanceId
        );
        const conv = data?.conversa ?? conversaFromContatoResponse(data) ?? null;
        if (!conv?.id) throw new Error("Não foi possível abrir a conversa.");
        try { useChatStore.getState().addChat(conv); } catch {}
        // carregarConversa faz a troca atômica: sai da sala socket anterior, seleciona e carrega
        // a conversa nova. Chamar setSelectedId antes perdia o ID anterior e mantinha a sala antiga.
        await carregarConversa(conv.id);
        const openedState = useConversaStore.getState();
        if (String(openedState.selectedId ?? "") !== String(conv.id)) {
          throw new Error("A conversa foi localizada, mas não pôde ser exibida.");
        }
        if (openedState.loadError) throw new Error(openedState.loadError);
        showToast({ type: "success", title: "Conversa aberta", message: `Conversa com ${meta.nome || "contato"} iniciada.` });
      } catch (e) {
        console.error("Erro ao abrir conversa do contato:", e);
        showToast({
          type: "error",
          title: "Falha ao abrir conversa",
          message: e.response?.data?.error || e.response?.data?.erro || e.message || "Não foi possível abrir a conversa com este contato.",
        });
      } finally {
        contactConversationOpeningRef.current = false;
      }
    },
    [showToast, carregarConversa, conversa?.whatsapp_instance_id, fromChat?.whatsapp_instance_id]
  );

  useEffect(() => {
    clearPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversaId]);

  // tzVersion: trocar o estado da empresa muda o fuso dos separadores de data e de toda
  // hora da thread — sem a dependencia, o memo serviria os separadores do fuso antigo.
  const mensagensComSeparadores = useMemo(
    () =>
      buildMensagensComSeparadores(mensagens, isGroup, {
        /* Supervisor não vê o card escuro de "Movimentação interna" (admin continua vendo). */
        ocultarMovimentacoesInternas: userRole === "supervisor",
      }),
    [mensagens, isGroup, tzVersion, userRole]
  );
  useLayoutEffect(() => {
    mensagensComSeparadoresRef.current = mensagensComSeparadores;
  }, [mensagensComSeparadores]);

  useLayoutEffect(() => {
    if (!threadOpening || !openingThreadKey || loading || awaitingFresh) return undefined;
    /*
     * A máscara só cai quando o snap de abertura assenta (onOpenSnapReady).
     * Este timeout evita thread invisível se o snap não disparar. Conta só a partir de
     * quando há mensagens (`!loading`): contando desde o clique, uma API lenta gastava o
     * prazo no "Carregando…" e a máscara caía antes das fotos visíveis assentarem.
     * Na abertura pelo cache conta a partir da chegada da lista do servidor (ou do prazo
     * dela): antes disso o `setThreadOpening(false)` é ignorado e o timer não serviria.
     */
    const fallback = window.setTimeout(() => setThreadOpening(false), 1100);
    return () => window.clearTimeout(fallback);
  }, [threadOpening, openingThreadKey, loading, awaitingFresh, setThreadOpening]);

  /*
   * Janela de "deslize" da moldura de foto (19/11/2026). Com rede lenta a foto decodifica DEPOIS
   * de a conversa aparecer e a moldura trocava de quadrada para a forma real num frame (salto de
   * 80–100px). Nos primeiros segundos após a revelação, com o atendente no fim da conversa, essa
   * troca anima (CSS `[data-media-glide]`) e a thread acompanha. Fora daí — sob a máscara, ao
   * carregar histórico, depois de rolar para cima — continua instantânea, como sempre foi.
   * Atributo no DOM (não className/estado): não re-renderiza o coordenador e o React não o apaga.
   */
  const mediaGlideOpenedForKeyRef = useRef(null);
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return undefined;
    if (threadOpening || loading) {
      /* Nova abertura: a janela pode abrir de novo quando esta revelar. */
      if (threadOpening) mediaGlideOpenedForKeyRef.current = null;
      el.removeAttribute("data-media-glide");
      return undefined;
    }
    /*
     * A janela de MENSAGEM (`data-media-glide`, 3,5s: mensagem nova no fim desliza, a de outra
     * pessoa não força snap) abre UMA vez por revelação. Antes `loadingMore` estava nas deps: ao
     * terminar de carregar o histórico a janela reabria e as fotos do lote antigo deslizavam
     * enquanto o atendente lia — 364px de deriva medidos (thread-scroll-stability, 19/11/2026).
     * O deslize da MOLDURA de foto/vídeo deixou de depender desta janela (25/11/2026): ver
     * `data-frame-glide` abaixo e `markGlideEligibility` (mediaAspectRatio.js).
     */
    let timer = 0;
    if (mediaGlideOpenedForKeyRef.current !== openingThreadKey) {
      mediaGlideOpenedForKeyRef.current = openingThreadKey;
      el.setAttribute("data-media-glide", "1");
      timer = window.setTimeout(() => el.removeAttribute("data-media-glide"), 3500);
    }
    /* Conta as molduras a deslizar (durante TODA a revelação, não só nos 3,5s): só durante elas a
       remedição pequena reancora o fundo; no fim, um acerto final com o fundo ainda colado (os
       últimos pixels da curva). */
    const isGlide = (e) => e?.propertyName === "--wa-media-ar-anim";
    const onRun = (e) => {
      if (isGlide(e)) mediaGlideTargetsRef.current.add(e.target);
    };
    const onEnd = (e) => {
      if (!isGlide(e)) return;
      mediaGlideTargetsRef.current.delete(e.target);
      if (isMediaGlideActive()) return;
      if (userScrollLockRef.current || !shouldStickToBottomRef.current) return;
      /* Deslize de "mensagem nova" em curso: ele termina no fundo (e acerta com um snap mínimo).
         Um snap seco aqui o cortava no meio — 261px de salto medidos (25/11/2026). */
      if (smoothScrollCancelRef.current) return;
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (gap > 1) {
        snapThreadToBottom(el, virtualThreadRef, {
          followUpFrame: false,
          canSnap: () => !userScrollLockRef.current && shouldStickToBottomRef.current,
        });
      }
    };
    el.addEventListener("transitionrun", onRun);
    el.addEventListener("transitionend", onEnd);
    el.addEventListener("transitioncancel", onEnd);
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener("transitionrun", onRun);
      el.removeEventListener("transitionend", onEnd);
      el.removeEventListener("transitioncancel", onEnd);
      mediaGlideTargetsRef.current.clear();
      el.removeAttribute("data-media-glide");
    };
  }, [threadOpening, loading, openingThreadKey]);

  /* Carregar histórico fecha a janela de deslize de vez (não reabre ao terminar). */
  useEffect(() => {
    if (loadingMore) messagesContainerRef.current?.removeAttribute("data-media-glide");
  }, [loadingMore]);

  /*
   * Moldura de foto/vídeo pode deslizar enquanto a conversa está REVELADA (25/11/2026): fora da
   * máscara (nada anima sob ela), fora do carregamento e da paginação de histórico. A decisão por
   * moldura (visível + conversa colada ao fim) fica no `markGlideEligibility`. Antes era a
   * janela de 3,5s: foto que decodificava depois disso trocava de forma num frame (149–332px).
   * Layout effect: o atributo já vale no commit da revelação — com useEffect, uma foto que
   * decodificasse entre a revelação e o efeito passivo trocava de forma num frame.
   */
  useLayoutEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return undefined;
    if (threadOpening || loading || loadingMore) {
      el.removeAttribute("data-frame-glide");
      return undefined;
    }
    el.setAttribute("data-frame-glide", "1");
    return () => el.removeAttribute("data-frame-glide");
  }, [threadOpening, loading, loadingMore]);

  useEffect(() => {
    if (!import.meta?.env?.DEV) return;
    console.debug("[message-boundary] render_conversation", {
      conversa_id: conversaId,
      mensagens_filtradas: Array.isArray(mensagens) ? mensagens.length : 0,
    });
  }, [conversaId, mensagens.length]);

  const {
    showAssumeEmptyCta,
    showMarcarLidaModoSimplesBar,
    marcarLidaModoSimplesBusy,
    handleMarcarLidaModoSimples,
    assumeEmptyBusy,
    reopenClosedBusy,
    oldContactSyncBusy,
    showReopenClosedCta,
    showContactOldSyncCta,
    showLidPhoneMissingHint,
    showPuxarNovamenteCta,
    puxarNovamenteBusy,
    handleAssumeEmpty,
    handleReopenClosed,
    handlePuxarNovamente,
    handleCarregarMensagensAntigasContato,
  } = useConversationThreadActions({
    conversa,
    conversaId,
    isGroup,
    user,
    modoSimplesAtivo,
    conversaModoSimplesUi,
    isLidValue,
    assumirConversa,
    reabrirConversa,
    refresh,
    showToast,
  });

  const handleComposerAppendConsumed = useCallback(() => {
    clearComposerAppendQueue();
  }, [clearComposerAppendQueue]);

  const handleComposerCancelReply = useCallback(() => {
    if (editingMessageRef.current) {
      exitEditMode();
      return;
    }
    setReplyTo(null);
  }, [exitEditMode]);

  const handleComposerPasteImage = useCallback(
    (file) => handleDropFile(file),
    [handleDropFile]
  );

  /**
   * Bolha do áudio no INSTANTE do toque em "enviar", como no WhatsApp. Antes ela só aparecia
   * depois que o navegador finalizava o arquivo e lia a duração — no celular ~2 s de tela
   * parada. Nasce em estado "preparando" (duração do cronômetro) e o envio a completa no lugar.
   * tempId → { revert do modo simples, citação }, entregue ao envio para desfazer em caso de
   * falha e para o áudio sair citando a resposta que estava aberta no toque.
   */
  const audioPlaceholderRevertsRef = useRef(new Map());
  const handleComposerAudioPlaceholder = useCallback(
    ({ elapsedMs } = {}) => {
      if (!conversaId || !podeEnviar) return null;
      const citacao = lerCitacao();
      const base = buildOptimisticOutgoingMessage({
        conversaId,
        texto: "(áudio)",
        replyMeta: citacao?.meta || undefined,
      });
      const segundos = Number(elapsedMs);
      const placeholder = {
        ...base,
        tipo: "voice",
        texto: "(áudio)",
        conteudo: "(áudio)",
        ...(Number.isFinite(segundos) && segundos > 0
          ? { audio_duracao_sec: Math.max(1, Math.round(segundos / 1000)) }
          : {}),
        _audioPreparando: true,
      };
      const revert = appendOutgoingOptimisticMessage(placeholder);
      audioPlaceholderRevertsRef.current.set(placeholder.tempId, { revert, citacao });
      consumirCitacao(citacao);
      return placeholder.tempId;
    },
    [appendOutgoingOptimisticMessage, consumirCitacao, conversaId, lerCitacao, podeEnviar]
  );
  const handleComposerAudioPlaceholderDiscard = useCallback(
    (tempId) => {
      if (!tempId) return;
      const entrada = audioPlaceholderRevertsRef.current.get(tempId);
      audioPlaceholderRevertsRef.current.delete(tempId);
      removerMensagemTemp(tempId);
      try {
        entrada?.revert?.();
      } catch {
        /* ignore */
      }
      devolverCitacao(entrada?.citacao);
    },
    [devolverCitacao, removerMensagemTemp]
  );

  const handleComposerSendAudio = useCallback(
    (file, { placeholderTempId = null } = {}) => {
      const entrada = placeholderTempId
        ? audioPlaceholderRevertsRef.current.get(placeholderTempId) ?? null
        : null;
      if (placeholderTempId) audioPlaceholderRevertsRef.current.delete(placeholderTempId);
      return handleEnviarArquivo(file, {
        tipo: "voice",
        enqueueAudio: true,
        ...(placeholderTempId
          ? {
              placeholderTempId,
              placeholderRevert: entrada?.revert ?? null,
              // A bolha antecipada já consumiu a resposta: sem isto o envio leria a resposta
              // aberta AGORA (outra mensagem, ou nenhuma) e apagaria a citação da bolha.
              replyMeta: entrada?.citacao?.meta ?? null,
              onPlaceholderDescartado: () => devolverCitacao(entrada?.citacao),
            }
          : {}),
      });
    },
    [devolverCitacao, handleEnviarArquivo]
  );

  const handleAdicionarNotaInterna = useCallback(
    async (texto) => {
      if (!conversaId) return false;
      try {
        const response = await criarNotaInterna(conversaId, texto);
        // A resposta HTTP é a confirmação durável. Anexá-la também elimina a
        // dependência do socket para o próprio autor; o store faz UPSERT por id
        // caso o evento realtime tenha chegado primeiro.
        if (response?.nota) anexarMensagemImediata(response.nota);
        return true;
      } catch (e) {
        const dbg = e?.response?.data;
        console.error("[notaInterna] 500 debug:", dbg);
        showToast({
          type: "error",
          title: "Não foi possível salvar a nota",
          /* `_debug` traz código/mensagem do Postgres — só no console, nunca para o atendente. */
          message: dbg?.error && !/^\d{5}\b|duplicate key|violates|syntax error/i.test(String(dbg.error))
            ? String(dbg.error)
            : "Tente novamente em instantes.",
        });
        return false;
      }
    },
    [anexarMensagemImediata, conversaId, showToast]
  );

  /**
   * Reenvio manual seguro: reutiliza mensagem_id (texto ou mídia).
   * Não cria bolha/registro novos; CAS no backend impede clique duplo / dois atendentes.
   */
  const reenviarMensagemFalha = useCallback(
    async ({ mensagemId, tempId, kind } = {}) => {
      const mid = Number(mensagemId);
      if (!Number.isSafeInteger(mid) || mid <= 0 || !conversaId) {
        // Áudio recusado antes de ser salvo (sem id no servidor): reenvia o arquivo retido
        // nesta sessão com o MESMO tempId (o backend deduplica por client_temp_id).
        const retido = tempId ? audioRetryFilesRef.current.get(String(tempId)) : null;
        if (conversaId && retido?.file) {
          void handleEnviarArquivo(retido.file, {
            tipo: retido.tipo === "audio" ? "audio" : "voice",
            enqueueAudio: true,
            reuseTempId: String(tempId),
          });
          return;
        }
        /*
         * Foto/vídeo/arquivo recusado antes de ser salvo (26/11/2026): a cópia local (blob) ainda
         * está na bolha. Remonta o arquivo e reenvia com o MESMO tempId (o backend deduplica por
         * client_temp_id; handleEnviarArquivo troca a bolha antiga pela nova tentativa).
         */
        const msgLocal = tempId
          ? (useConversaStore.getState().mensagens || []).find(
              (m) => String(m?.tempId ?? m?.client_temp_id ?? "") === String(tempId)
            )
          : null;
        const blobUrl = String(msgLocal?._optimisticBlobUrl || "");
        if (conversaId && msgLocal && blobUrl.startsWith("blob:")) {
          /*
           * Um reenvio por bolha de cada vez (27/11/2026): clique duplo remontava um File novo a
           * cada clique (lastModified = agora ⇒ trava por arquivo não casava) e subia o arquivo
           * duas vezes com o mesmo client_temp_id. A trava vale até o envio terminar.
           */
          const lockKey = `local:${tempId}`;
          if (audioRetryRequestInFlightRef.current.has(lockKey)) return;
          audioRetryRequestInFlightRef.current.add(lockKey);
          let file = null;
          try {
            const blob = await fetch(blobUrl).then((r) => r.blob());
            const nome = String(msgLocal.nome_arquivo || "").trim() || "arquivo";
            const lastModified = Number(msgLocal.file_last_modified);
            file = new File([blob], nome, {
              type: blob.type || msgLocal.mime_type || "",
              ...(Number.isFinite(lastModified) && lastModified > 0 ? { lastModified } : {}),
            });
          } catch {
            file = null; /* blob revogado (F5 etc.): cai no aviso abaixo */
          }
          if (file) {
            // Legenda REAL (nunca o rótulo "(imagem)"/"(vídeo)"); figurinha volta como figurinha.
            const ehSticker = String(msgLocal.tipo || "").toLowerCase() === "sticker";
            const legenda = legendaParaReenvioLocal(msgLocal);
            try {
              await handleEnviarArquivo(file, {
                reuseTempId: String(tempId),
                ...(ehSticker ? { forceStickerType: true, waitSocketOnly: true } : {}),
                ...(!ehSticker && legenda ? { caption: legenda } : {}),
              });
            } finally {
              audioRetryRequestInFlightRef.current.delete(lockKey);
            }
            return;
          }
          audioRetryRequestInFlightRef.current.delete(lockKey);
        }
        showToast({
          type: "warning",
          title: "Não é possível reenviar",
          message: "Esta mensagem não foi salva no servidor.",
        });
        return;
      }

      const retryKey = String(mid);
      if (audioRetryRequestInFlightRef.current.has(retryKey)) return;
      audioRetryRequestInFlightRef.current.add(retryKey);

      const store = useConversaStore.getState();
      // forceStatus: sem ele o guard monotônico (pickHigherStatus) mantinha "erro" e a
      // bolha nem mostrava o relógio de reenvio.
      store.patchMensagem(
        mid,
        {
          status: "sending",
          status_mensagem: "sending",
          em_retry: true,
          envio_erro: false,
          envio_incerto: false,
          tempId: tempId || undefined,
        },
        { conversa_id: conversaId, forceStatus: true }
      );

      try {
        const isText = kind === "text";
        const data = isText
          ? await reenviarTextoFalha(conversaId, mid)
          : await reenviarMidiaFalha(conversaId, mid);

        const realMsg = data?.mensagem
          ? { ...data.mensagem, em_retry: false, envio_erro: false }
          : data?.id != null
            ? {
                id: data.id,
                status: data.status,
                status_mensagem: data.status_mensagem || data.status,
                whatsapp_id: data.whatsapp_id,
                client_temp_id: data.client_temp_id,
                em_retry: false,
                envio_erro: false,
              }
            : null;

        // Sucesso / already_sent: atualiza a mesma bolha. Sem toast verde — ticks bastam.
        if (data?.ok === false && !realMsg) {
          throw Object.assign(new Error(data?.error || data?.motivo || "Falha ao reenviar"), {
            response: { status: 502, data },
          });
        }

        if (realMsg && tempId) {
          // Linha vinda do servidor (GET) não tem tempId na bolha — a reconciliação por
          // tempId falha em silêncio. O patch por id abaixo cobre esse caso sempre.
          reconciliarMensagem(String(tempId), { ...realMsg, id: realMsg.id ?? mid });
        }
        if (realMsg?.id != null || mid) {
          store.patchMensagem(
            realMsg?.id ?? mid,
            {
              ...(realMsg || {}),
              status: realMsg?.status || data?.status || "sending",
              status_mensagem: realMsg?.status_mensagem || data?.status_mensagem || data?.status || "sending",
              em_retry: false,
              envio_erro: false,
            },
            { conversa_id: conversaId, forceStatus: true }
          );
        } else if (!realMsg) {
          await refresh({ silent: true });
        }
        if (tempId) audioRetryFilesRef.current.delete(String(tempId));
        if (data?.ok === false) {
          showToast({
            type: "error",
            title: "Falha ao reenviar",
            message: data?.error || data?.motivo || "Não foi possível reenviar.",
          });
        }
      } catch (err) {
        const httpSt = Number(err?.response?.status) || 0;
        const apiMsg = err?.response?.data?.error || err?.message || "Não foi possível reenviar.";
        // 409: outra tentativa em andamento ou já resolvida — não forçar erro local.
        if (httpSt === 409) {
          await refresh({ silent: true });
          showToast({
            type: "warning",
            title: "Reenvio em andamento",
            message: apiMsg,
          });
          return;
        }
        const bodyMsg = err?.response?.data?.mensagem;
        if (bodyMsg?.id != null) {
          store.patchMensagem(
            bodyMsg.id,
            { ...bodyMsg, status: "erro", status_mensagem: "erro", em_retry: false, envio_erro: true, erro_mensagem: apiMsg },
            { conversa_id: conversaId, forceStatus: true }
          );
        } else if (tempId) {
          marcarMensagemTempErro(String(tempId), { mensagem_id: mid, erro_mensagem: apiMsg });
          // Linha do servidor não tem tempId na bolha — garante o desbloqueio por id.
          store.patchMensagem(
            mid,
            { status: "erro", status_mensagem: "erro", em_retry: false, envio_erro: true, erro_mensagem: apiMsg },
            { conversa_id: conversaId, forceStatus: true }
          );
        } else {
          store.patchMensagem(
            mid,
            { status: "erro", status_mensagem: "erro", em_retry: false, envio_erro: true, erro_mensagem: apiMsg },
            { conversa_id: conversaId, forceStatus: true }
          );
        }
        showToast({
          type: "error",
          title: "Falha ao reenviar",
          message: apiMsg,
        });
      } finally {
        audioRetryRequestInFlightRef.current.delete(retryKey);
      }
    },
    [conversaId, handleEnviarArquivo, marcarMensagemTempErro, reconciliarMensagem, refresh, showToast]
  );

  /** Compat: áudio antigo chama o mesmo fluxo de mídia. */
  const reenviarAudioFalho = useCallback(
    (payload) => reenviarMensagemFalha({ ...payload, kind: "media" }),
    [reenviarMensagemFalha]
  );

  const handleComposerOpenPixConfig = useCallback(async () => {
    // Falhou ao ler a chave atual: não abre vazio (salvar apagaria a que existe). O aviso já saiu.
    const config = await fetchPixConfigIfNeeded();
    if (config === false || config === undefined) return;
    setPixModalOpen(true);
  }, [fetchPixConfigIfNeeded]);

  const handleCloseMsgInfo = useCallback(() => {
    setMsgInfoOpen(false);
    setMsgInfo(null);
  }, []);

  const handleClosePixModal = useCallback(() => {
    if (!pixConfigSaving) setPixModalOpen(false);
  }, [pixConfigSaving]);

  const mensagensBloqueadasHint = Boolean(conversa?.mensagens_bloqueadas);
  const atendimentoEncerradoHint = !modoSimplesAtivo && !isGroup && isClosedAttendance(conversa);
  const atendenteNomeHint = conversa?.atendente_nome ?? "";
  /* Durante o carregamento a máscara também vale se a lista já tem linhas (envio feito logo ao
     abrir, mensagem por socket, outbox): antes elas apareciam a 100%, sumiam quando a lista
     chegava e voltavam no fade — um pisca. O véu cobre a espera (25/11/2026). */
  const maskThreadOpening =
    threadOpening && (!loading || (Array.isArray(mensagens) && mensagens.length > 0));
  /* Co-atendente enquanto a lista de participantes carrega: ainda não se sabe se pode enviar.
     O composer não mostra a dica "Assuma…" nesse intervalo (evita aparecer e sumir). */
  const podeEnviarPendente =
    !podeEnviar &&
    !atendentesCarregados &&
    /* Só quem pode mesmo ser co-atendente (a linha/GET traz `participante_ativo`): supervisor e
       não participante veem a dica desde o 1.º paint, como antes (revisão 25/11/2026). */
    conversa?.participante_ativo === true &&
    conversa?.atendente_id != null &&
    conversa?.atendente_id !== "" &&
    String(conversa.atendente_id) !== String(user?.id ?? "") &&
    !isGroupConversation(conversa) &&
    !isClosedAttendance(conversa) &&
    !conversa?.mensagens_bloqueadas;

  /* Só tela cheia sem shell; com header da lista o thread mostra “Carregando mensagens…” inline. */
  if (!headerCompact && loading && !conversa) {
    return <ConversaLoadingScreen />;
  }

  if (!conversa) {
    if (selectedId && loadError) {
      return (
        <div className="wa-empty">
          <div className="wa-empty-card">
            <div className="wa-empty-title">Não foi possível abrir a conversa</div>
            <div className="wa-empty-sub">
              {loadError || "Selecione outra na lista ou tente novamente."}
            </div>
            <button
              type="button"
              className="wa-btn wa-btn-primary"
              style={{ marginTop: 12 }}
              onClick={() => carregarConversa(selectedId)}
            >
              Tentar novamente
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="wa-empty">
        <EmptyState
          title="Selecione uma conversa"
          description="Abra uma conversa na lista à esquerda para visualizar e responder às mensagens."
        />
      </div>
    );
  }

  return (
    <div
      ref={waShellRef}
      className={`wa-shell${selectMode ? " wa-shell--select" : ""}${dropActive ? " wa-shell--fileDrop" : ""}`}
      {...fileDropHandlers}
    >
        <ConversaDropOverlay open={dropActive} />

        <ConversaHeader
          headerRef={waHeaderRef}
          onBack={handleBackToList}
          isGroup={isGroup}
          headerCompact={headerCompact}
          headerAtendCompact={headerAtendCompact}
          headerCrmAtivoLayout={headerCrmAtivoLayout}
          nome={nome}
          avatar={avatar}
          avatarUrl={avatarUrl}
          showAvatarImg={showAvatarImg}
          onAvatarError={handleHeaderAvatarError}
          badge={badge}
          showPagamentoConcluidoBadge={showPagamentoConcluidoBadge}
          encerramentoAusenciaHint={encerramentoAusenciaHint}
          modoSimples={modoSimplesAtivo}
          setorAtual={setorAtual}
          podeTransferirSetor={podeTransferirSetor}
          onOpenTransferirSetor={handleOpenTransferirSetor}
          podeVerAtendentes={podeVerAtendentes}
          totalAtendentes={totalAtendentes}
          onOpenAtendentes={handleOpenAdicionarAtendente}
          isSomeoneTyping={isSomeoneTyping}
          contactPresenceLabel={
            !isSomeoneTyping && !isGroup ? contactPresenceFmt.text || null : null
          }
          contactPresenceAnimate={
            !isSomeoneTyping && Boolean(contactPresenceFmt.animate)
          }
          podeGerenciarTags={podeGerenciarTags}
          tagsOpen={tagsOpen}
          onToggleTagPanel={handleToggleTagPanel}
          conversaId={conversaId}
          showTimeline={showTimeline}
          onToggleTimeline={toggleTimeline}
          mostrarEnviarCrm={mostrarEnviarCrm}
          sendCrmRef={sendCrmRef}
          canConsultarProdutos={canConsultarProdutos}
          showProdutosPanel={showProdutosPanel}
          onOpenProdutosPanel={handleOpenProdutosPanel}
          canCriarOrcamentoWm={canCriarOrcamentoWm}
          onOpenOrcamentoDrawer={handleOpenOrcamentoDrawer}
          onOpenClienteSide={handleOpenClienteSide}
          onOpenMessageSearch={openMessageSearch}
          whatsappInstanceLabel={whatsappInstanceLabel}
          whatsappLabelsContext={whatsappLabelsContext}
          clienteSideOpen={showClienteSide}
          showToast={showToast}
        />

        <ConversaViewOverlays
          contactName={nome}
          toast={toast}
          onToastClose={closeToast}
          messageSearchOpen={messageSearchOpen}
          conversaId={conversaId}
          closeMessageSearch={closeMessageSearch}
          handleSelectMessageSearchResult={handleSelectMessageSearchResult}
          isGroup={isGroup}
          podeTransferirSetor={podeTransferirSetor}
          showTransferirSetor={showTransferirSetor}
          departamentos={departamentos}
          departamentosStatus={departamentosStatus}
          onRetryDepartamentos={carregarDepartamentos}
          conversa={conversa}
          transferirSetorLoading={transferirSetorLoading}
          setShowTransferirSetor={setShowTransferirSetor}
          handleTransferirSetor={handleTransferirSetor}
          handleRemoverSetor={handleRemoverSetor}
          atendentesModalOpen={atendentesModalOpen}
          atendentesParticipantes={atendentesParticipantes}
          atendentesCarregados={atendentesCarregados}
          atendentesErro={atendentesErro}
          atendentesEncerrada={isClosedAttendance(conversa)}
          meuUsuarioId={myUserId}
          meuPerfil={userRole}
          podeAdicionarAtendente={podeAdicionarAtendente}
          setAtendentesModalOpen={setAtendentesModalOpen}
          reloadAtendentes={reloadAtendentes}
          podeGerenciarTags={podeGerenciarTags}
          tagsOpen={tagsOpen}
          allTags={allTags}
          tagsLoading={tagsLoading}
          selectedTagIds={selectedTagIds}
          tagMutatingId={tagMutatingId}
          handleToggleTagPanel={handleToggleTagPanel}
          handleToggleTag={handleToggleTag}
          showClienteSide={showClienteSide}
          setShowClienteSide={setShowClienteSide}
          openMediaViewer={openMediaViewer}
          tags={tags}
          tempoSemResponder={tempoSemResponder}
          refresh={refresh}
          forwardOpen={forwardOpen}
          forwardMsgs={forwardMsgs}
          forwardPreviewLabel={forwardPreviewLabel}
          forwardQuery={forwardQuery}
          setForwardQuery={setForwardQuery}
          forwardSending={forwardSending}
          forwardSelectedConversaIds={forwardSelectedConversaIds}
          forwardSelectedClienteIds={forwardSelectedClienteIds}
          forwardMax10Msg={forwardMax10Msg}
          forwardMultiProgress={forwardMultiProgress}
          forwardColaboradoresLoading={forwardColaboradoresLoading}
          forwardColaboradoresFiltered={forwardColaboradoresFiltered}
          forwardCandidates={forwardCandidates}
          forwardGrupos={forwardGrupos}
          forwardGruposLoading={forwardGruposLoading}
          forwardClientesLoading={forwardClientesLoading}
          forwardClientes={forwardClientes}
          closeForward={closeForward}
          confirmForwardToColaborador={confirmForwardToColaborador}
          toggleForwardConversaSelect={toggleForwardConversaSelect}
          toggleForwardClienteSelect={toggleForwardClienteSelect}
          confirmForwardTo={confirmForwardTo}
          confirmForwardToCliente={confirmForwardToCliente}
          confirmForwardToMany={confirmForwardToMany}
          confirmForwardToSelected={confirmForwardToSelected}
          pixModalOpen={pixModalOpen}
          pixTipoChave={pixTipoChave}
          pixChave={pixChave}
          pixNomeRecebedor={pixNomeRecebedor}
          pixMensagemPadrao={pixMensagemPadrao}
          pixConfigSaving={pixConfigSaving}
          pixConfigLoading={pixConfigLoading}
          handleClosePixModal={handleClosePixModal}
          setPixTipoChave={setPixTipoChave}
          setPixChave={setPixChave}
          setPixNomeRecebedor={setPixNomeRecebedor}
          setPixMensagemPadrao={setPixMensagemPadrao}
          handleSalvarPixConfig={handleSalvarPixConfig}
          msgInfoOpen={msgInfoOpen}
          msgInfo={msgInfo}
          handleCloseMsgInfo={handleCloseMsgInfo}
          mediaViewer={mediaViewer}
          mediaPdfBlobUrl={mediaPdfBlobUrl}
          mediaPdfLoading={mediaPdfLoading}
          mediaPdfError={mediaPdfError}
          mediaPrintLoading={mediaPrintLoading}
          mediaDownloadLoading={mediaDownloadLoading}
          mediaViewerImgRef={mediaViewerImgRef}
          mediaViewerVideoRef={mediaViewerVideoRef}
          closeMediaViewer={closeMediaViewer}
          handleMediaViewerPrint={handleMediaViewerPrint}
          handleMediaViewerDownload={handleMediaViewerDownload}
          onForwardMedia={handleForwardFromMediaViewer}
          shareContactOpen={shareContactOpen}
          shareContactQuery={shareContactQuery}
          setShareContactQuery={setShareContactQuery}
          shareContactList={shareContactList}
          shareContactLoading={shareContactLoading}
          shareContactSending={shareContactSending}
          shareContactSelectedIds={shareContactSelectedIds}
          shareContactMax={shareContactMax}
          handleShareContactClose={handleShareContactClose}
          toggleShareContactSelect={toggleShareContactSelect}
          handleShareContactConfirm={handleShareContactConfirm}
          shareLocationOpen={shareLocationOpen}
          shareLocationGeoLoading={shareLocationGeoLoading}
          shareLocationGeoError={shareLocationGeoError}
          shareLocationLat={shareLocationLat}
          shareLocationLng={shareLocationLng}
          shareLocationNome={shareLocationNome}
          shareLocationEndereco={shareLocationEndereco}
          shareLocationSending={shareLocationSending}
          handleShareLocationClose={handleShareLocationClose}
          setShareLocationLat={setShareLocationLat}
          setShareLocationLng={setShareLocationLng}
          setShareLocationNome={setShareLocationNome}
          setShareLocationEndereco={setShareLocationEndereco}
          handleEnviarLocalizacao={handleEnviarLocalizacao}
          pollOpen={pollOpen}
          pollTitle={pollTitle}
          pollOptions={pollOptions}
          pollMulti={pollMulti}
          pollSending={pollSending}
          pollMaxOptions={pollMaxOptions}
          closePoll={closePoll}
          setPollTitle={setPollTitle}
          setOptionAt={setOptionAt}
          addOption={addOption}
          removeOption={removeOption}
          setPollMulti={setPollMulti}
          handleSendPoll={handleSendPoll}
          showProdutosPanel={showProdutosPanel}
          canConsultarProdutos={canConsultarProdutos}
          setShowProdutosPanel={setShowProdutosPanel}
          showOrcamentoDrawer={showOrcamentoDrawer}
          canCriarOrcamentoWm={canCriarOrcamentoWm}
          setShowOrcamentoDrawer={setShowOrcamentoDrawer}
          orcamentoCompanyId={user?.company_id}
          orcamentoUserId={user?.id}
          orcamentoClienteNomeSugerido={nome}
          canVerSyncProdutos={canVerSyncProdutos}
          canSincronizarProdutos={canSincronizarProdutos}
          showToast={showToast}
          queueComposerAppend={queueComposerAppend}
          onArquivosDoOrcamento={handleIncomingFiles}
          addToGroupModal={addToGroupModal}
          addToGroupGrupos={addToGroupGrupos}
          addToGroupLoading={addToGroupLoading}
          addToGroupSending={addToGroupSending}
          closeAddToGroupModal={closeAddToGroupModal}
          confirmAddToGroup={confirmAddToGroup}
          callModalOpen={callModalOpen}
          callDuration={callDuration}
          callSending={callSending}
          setCallModalOpen={setCallModalOpen}
          handleCallDurationChange={handleCallDurationChange}
          handleCallConfirm={handleCallConfirm}
          whatsappInstanceProvider={whatsappInstanceProvider}
        />

        {/* TIMELINE */}
        <ConversaTimelinePanel
          open={showTimeline}
          atendimentos={atendimentos}
          atendimentosLoading={atendimentosLoading}
          conversa={conversa}
          onClose={handleCloseTimeline}
        />

        {/* MENSAGENS */}
        <div
          ref={messagesContainerRef}
          className={[
            "wa-messages",
            selectMode ? "wa-messages--selectDim" : "",
            maskThreadOpening ? "wa-messages--opening" : "",
          ].filter(Boolean).join(" ")}
          role="log"
          aria-label="Mensagens"
        >
          {!selectMode && showMarcarLidaModoSimplesBar ? (
            <div className="wa-modoSimplesLidaBar">
              <button
                type="button"
                className="wa-modoSimplesLidaBar-btn"
                onClick={() => void handleMarcarLidaModoSimples()}
                disabled={marcarLidaModoSimplesBusy}
                aria-label="Marcar conversa como lida"
              >
                {marcarLidaModoSimplesBusy ? "Marcando…" : "Marcar como lida"}
              </button>
            </div>
          ) : null}
          {!selectMode && pinnedTop ? (
            <div
              className="wa-pinBar"
              role="button"
              tabIndex={0}
              title="Fixada só para você (neste navegador)"
              onClick={() => scrollToMsg(pinnedTop.id)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                scrollToMsg(pinnedTop.id);
              }}
            >
              <PinIcon size={15} className="wa-pinBar-ic" aria-hidden="true" strokeWidth={2.2} style={{ flex: "none" }} />
              <span className="wa-pinBar-text">Fixada: {snippetFromMsg(pinnedTop)}</span>
              <span className="wa-pinBar-hint">Ver</span>
            </div>
          ) : null}

          <ConversaThread
            virtualThreadRef={virtualThreadRef}
            messagesContainerRef={messagesContainerRef}
            scrollThreadId={scrollThreadId}
            conversaId={conversaId}
            headerCompact={headerCompact}
            mensagensComSeparadores={mensagensComSeparadores}
            mensagens={mensagens}
            loading={loading}
            suppressLoadingSkeleton={threadOpening && veilWanted}
            loadingMore={loadingMore}
            hasMore={hasMore}
            cursor={cursor}
            conversa={conversa}
            showAssumeEmptyCta={showAssumeEmptyCta}
            assumeEmptyBusy={assumeEmptyBusy}
            onAssumeEmpty={handleAssumeEmpty}
            showReopenClosedCta={showReopenClosedCta}
            reopenClosedBusy={reopenClosedBusy}
            onReopenClosed={handleReopenClosed}
            showPuxarNovamenteCta={showPuxarNovamenteCta}
            puxarNovamenteBusy={puxarNovamenteBusy}
            onPuxarNovamente={handlePuxarNovamente}
            showContactOldSyncCta={showContactOldSyncCta}
            showLidPhoneMissingHint={showLidPhoneMissingHint}
            contactOldSyncBusy={oldContactSyncBusy || loadingMore}
            onContactOldSync={handleCarregarMensagensAntigasContato}
            onLoadOlderMessagesClick={handleLoadOlderMessagesClick}
            onVirtualContentResize={snapIfStickBottom}
            BubbleComponent={Bubble}
            zapSeenMsgKeysRef={zapSeenMsgKeysRef}
            zapMsgsInitialPassRef={zapMsgsInitialPassRef}
            isGroup={isGroup}
            avatarUrl={avatarUrl}
            nome={nome}
            selectMode={selectMode}
            forwardSelectIntent={forwardSelectIntent}
            selectedSet={selectedSet}
            pinnedSet={pinnedSet}
            starredSet={starredSet}
            localReactions={localReactions}
            reactionLoading={reactionLoading}
            myUserId={myUserId}
            whatsappInstanceProvider={whatsappInstanceProvider}
            mostrarNomeAoCliente={user?.mostrar_nome_ao_cliente !== false}
            /* Sem `!selectMode` (26/11/2026): alternar o wrapper do gesto remontava TODAS as bolhas ao
               entrar/sair da seleção no celular (fotos redecodificavam, áudio parava). O gesto já
               fica bloqueado na seleção (`gestureBlocked` no ConversaBubbleShell). */
            swipeReplyEnabled={headerCompact}
            compactMessageUx={compactMessageUx}
            onToggleSelected={toggleSelected}
            onInfo={handleInfoAction}
            onReply={handleReplyAction}
            onCopy={handleCopyResult}
            onForward={handleForwardAction}
            onTogglePin={togglePin}
            onToggleStar={toggleStar}
            onStartSelect={startSelect}
            onDeleteForMe={handleDeleteForMe}
            onDeleteForEveryone={handleDeleteForEveryone}
            onEdit={handleEditAction}
            onJumpToReply={jumpToReply}
            onOpenMedia={openMediaViewer}
            onReenviarAudio={reenviarAudioFalho}
            onReenviarFalha={reenviarMensagemFalha}
            onReact={handleThreadReaction}
            onRemoveReaction={handleThreadRemoveReaction}
            onConversarContact={handleConversarContact}
            onAdicionarGrupoContact={handleAdicionarGrupoContact}
          />

          <div ref={bottomRef} />
        </div>

        {/* Véu da abertura: bolhas-fantasma enquanto a máscara esconde a thread (fade cruzado). */}
        <ThreadOpeningVeil active={threadOpening && veilWanted} targetRef={messagesContainerRef} />

        {/* Barra de seleção estilo WhatsApp — overlay fixo no rodapé (fora do scroll) */}
        <ConversaSelectionBar
          open={selectMode}
          forwardSelectIntent={forwardSelectIntent}
          compactMessageUx={compactMessageUx}
          selectedCount={selectedSet.size}
          forwardSending={forwardSending}
          onDismiss={dismissSelectionOverlay}
          onForward={handleForwardAdvance}
          onDelete={handleDeleteSelected}
          onCopy={handleCopySelected}
          deleteBusy={deleteSelectedBusy}
        />
        <ConfirmDialog
          open={Boolean(confirmReq)}
          danger
          title={confirmReq?.title || ""}
          confirmLabel={confirmReq?.confirmLabel || "Confirmar"}
          onCancel={() => settleConfirm(false)}
          onConfirm={() => settleConfirm(true)}
        >
          {confirmReq?.preview ? <p className="wa-confirmPreview">{confirmReq.preview}</p> : null}
          {confirmReq?.body ? <p className="wa-confirmBody">{confirmReq.body}</p> : null}
        </ConfirmDialog>

        <PendingMediaPreview
          pendingFile={pendingFile}
          pendingPreview={pendingPreview}
          pendingCaption={pendingCaption}
          onCaptionChange={setPendingCaption}
          sending={sending}
          headerCompact={headerCompact}
          rootRef={mediaPreviewRootRef}
          captionRef={pendingCaptionRef}
          onCancel={clearPending}
          onConfirmSendFile={handleConfirmSendFile}
          onConfirmSendImageMobile={handleConfirmSendImageMobile}
          replyPreview={replyTo && !editingMessage ? replyBarPreview : null}
        />

        <ConversaComposer
          ref={composerRef}
          conversaId={conversaId}
          departamentoId={conversa?.departamento_id ?? null}
          scrollThreadId={scrollThreadId}
          loading={loading}
          sending={sending || editSaving}
          podeEnviar={podeEnviar}
          podeEnviarPendente={podeEnviarPendente}
          autoAssumirHint={!modoSimplesAtivo && conversaElegivelAutoAssumir}
          mensagensBloqueadasHint={mensagensBloqueadasHint}
          atendimentoEncerradoHint={atendimentoEncerradoHint}
          atendenteNomeHint={atendenteNomeHint}
          headerCompact={headerCompact}
          composerEnterInsertsNewline={composerEnterInsertsNewline}
          autocorrectToggleInMenu={autocorrectToggleInMenu}
          user={user}
          replyBarPreview={replyBarPreview}
          onCancelReply={handleComposerCancelReply}
          onSendMessage={handleEnviar}
          editMode={Boolean(editingMessage)}
          editAllowEmpty={isMediaCaptionEditTipo(editingMessage?.tipo)}
          editMaxLength={
            isInternalNoteEditTipo(editingMessage)
              ? INTERNAL_NOTE_MAX_LEN
              : isMediaCaptionEditTipo(editingMessage?.tipo)
                ? CAPTION_EDIT_MAX_LEN
                : TEXT_EDIT_MAX_LEN
          }
          onSaveEdit={handleSaveEdit}
          onSendAudioFile={handleComposerSendAudio}
          onAudioPlaceholder={handleComposerAudioPlaceholder}
          onAudioPlaceholderDiscard={handleComposerAudioPlaceholderDiscard}
          onPasteImageFile={handleComposerPasteImage}
          onPasteFiles={handlePasteFiles}
          onFileInputChange={handleFileInputChange}
          onFototecaInputChange={handleFototecaInputChange}
          onDocumentInputChange={handleDocumentInputChange}
          onCameraInputChange={handleCameraInputChange}
          onCameraCaptureFile={handleDropFile}
          onStickerInputChange={handleStickerInputChange}
          onSendStickerFile={sendStickerFile}
          onPixMenuClick={handlePixMenuClick}
          onOpenPixConfig={handleComposerOpenPixConfig}
          onShareContact={openShareContact}
          onShareLocation={openShareLocation}
          onOpenPoll={openPoll}
          onOpenCatalog={openCatalog}
          pixActionBusy={pixActionBusy}
          pixConfigLoading={pixConfigLoading}
          appendTextQueue={composerAppendQueue}
          onAppendConsumed={handleComposerAppendConsumed}
          onAppendTextApplied={handleComposerAppendApplied}
          onTextMetrics={handleComposerTextMetrics}
          showScrollToRecent={showScrollToRecent}
          scrollRecentNovas={scrollRecentNovas}
          onScrollToRecent={handleScrollToRecent}
          onRecordingStateChange={handleRecordingStateChange}
          clearTyping={clearTyping}
          showToast={showToast}
          podeAnotar={podeAnotar}
          onSendInternalNote={handleAdicionarNotaInterna}
        />

        {catalogOpen && (
          <Suspense fallback={null}>
            <CatalogPickerModal
              open={catalogOpen}
              products={catalogProducts}
              loading={catalogLoading}
              error={catalogError}
              sending={catalogSending}
              sendProgress={catalogSendProgress}
              sendingCatalog={sendingCatalog}
              onClose={closeCatalog}
              onReload={reloadCatalog}
              onSendProducts={sendCatalogProducts}
              onSendCatalogLink={sendCatalogLink}
            />
          </Suspense>
        )}

        {atalhosOpen ? (
          <Suspense fallback={null}>
            <ShortcutsOverlay open onClose={fecharAtalhos} />
          </Suspense>
        ) : null}

    </div>
  );
}

/** Gate leve: não monta o painel pesado durante loading (crítico no mobile + aba Todas). */
export default function ConversaView() {
  // `hasConversa` booleano em vez do objeto: o gate só precisa saber se existe —
  // assinar o objeto re-renderizava o wrapper a cada patchConversa.
  const { loading, selectedId, hasConversa, hasMensagens, loadError, carregarConversa } = useConversaStore(
    (s) => ({
      loading: s.loading,
      selectedId: s.selectedId,
      hasConversa: !!s.conversa,
      hasMensagens: (s.mensagens?.length || 0) > 0,
      loadError: s.loadError,
      carregarConversa: s.carregarConversa,
    }),
    shallow
  );
  const headerCompact = useMatchMedia("(max-width: 640px)");

  if (headerCompact && (selectedId == null || selectedId === "")) {
    return null;
  }

  /*
   * Falha ao abrir: o store guarda a "casca" da conversa (vinda da lista), então no desktop o
   * ramo `!conversa` do corpo nunca mostrava o erro — aparecia "Sem mensagens salvas ainda",
   * como se a conversa fosse vazia (29/11/2026). Desktop mostra o mesmo cartão quando não há
   * nenhuma mensagem para exibir; com mensagens em cache, o thread continua legível.
   */
  if (selectedId && loadError && !loading && (headerCompact || !hasMensagens)) {
      return (
      <div className="wa-empty">
        <div className="wa-empty-card">
          <div className="wa-empty-title">Não foi possível abrir a conversa</div>
          <div className="wa-empty-sub">
            {loadError || "Selecione outra na lista ou tente novamente."}
          </div>
          <button
            type="button"
            className="wa-btn wa-btn-primary"
            style={{ marginTop: 12 }}
            onClick={() => carregarConversa(selectedId)}
          >
            Tentar novamente
          </button>
        </div>
      </div>
      );
  }

  /* conversa já vem da lista no carregarConversa — monta o painel e mostra "Carregando mensagens…" no thread. */
  if (headerCompact && loading && !hasConversa) {
    return <ConversaLoadingScreen />;
  }

  return <ConversaViewBody />;
}
