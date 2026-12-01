import { ehMensagemRespostaAusencia } from "../utils/respostaAusencia.js"
import { io } from "socket.io-client"
import { useChatStore, getChatByIdFromStore, getChatsByIdIndex } from "../chats/chatsStore"
import { contactIdentitiesConflict } from "../chats/chatContactIdentity"
import { preserveNewerOptimisticMembership } from "../chats/chatListRowAtendimento"
import {
  normalizeMensagemStatusKey,
  ultimaMensagemRefsEqual,
} from "../chats/chatListStoreCompare"
import { useConversaStore } from "../conversa/conversaStore"
import { useNotificationStore } from "../notifications/notificationStore"
import { shouldNotifyIncomingMessage } from "../notifications/chatNotificationService"
import { notifyIncomingDesktopMessage } from "../notifications/desktopNotificationService"
import { hasActivePushSubscription } from "../push/webPushClient"
import { shouldDeferLocalNotificationToWebPush } from "../push/pushPlatform"
import { getApiBaseUrl } from "../api/baseUrl"
import { fetchChatById, fetchUnreadSnapshot } from "../chats/chatService"
import { createInFlightDeduper } from "../runtime/dedupeInFlight"
import { cardEsperaAMensagem, combinarCardComEventos, criarRegistroDeEventosDoCard, preservarPreviaPendente } from "./cardRealtimePolicy.js"
import {
  novoLoteAtualizarConversa,
  acumularAtualizarConversa,
  decidirAtualizarConversa,
  deveResyncListaAposAcessoNegado,
  criarBuscadorDeCardComRefazer,
} from "./atualizarConversaPolicy.js"
import { createUnreadSnapshotSync } from "../chats/unreadSnapshotSync"
import { removeChatIdFromFilterRowCaches, clearChatListRowsFilterSessionCache } from "../chats/chatListSidebarCache"
import { buildChatListFiltersScopeKey } from "../chats/chatListFiltersData"
import { createReconnectRecovery } from "./reconnectRecovery"
import { useConnectionStore } from "./connectionStore"
import { useComunidadesStore } from "../comunidades/comunidadesStore"
import { useInternalChatNotifyStore } from "../internal-chat/internalChatNotifyStore"
import { useHelpDeskNotifyStore } from "../helpdesk/helpDeskNotifyStore"
import {
  conversaPertenceAMinhaFila,
  getAdminAtendenteFilterScope,
  shouldBlockHiddenClosedReinsert,
  shouldInsertChatRowInActiveList,
  shouldRemoveChatFromViewerList,
  buildActiveChatListViewFromStore,
} from "../chats/chatListQueryHelpers"
import { applySetorPayloadToChatRow, viewerCanSeeConversationRow } from "../conversa/utils/conversaAccessHelpers"
import { presenceMatchesConversa } from "../conversa/utils/contactPresenceFormat"
import { closeSelectedConversation } from "../atendimento/closeSelectedConversation"
import { SOCKET_EVENTS } from "./events"
import {
  enqueueStatusMensagemEvent,
  flushStatusMensagemBatch,
  resetStatusMensagemBatch,
  resolveCardStatusFromMsg,
} from "./statusMensagemBatch"
import { getStatusAtendimentoEffective, isClosedAttendance } from "../utils/conversaUtils"
import { registrarLimpezaDeSessao } from "../runtime/sessionRuntime.js"

/** Janela em que uma ação otimista de status (assumir/envio) prevalece sobre um GET de reconciliação. */
const OTIMISTA_STATUS_JANELA_MS = 15000

const TYPING_EXPIRY_MS = 5000
const typingExpiryTimers = new Map()
// Expira "digitando/gravando" do contato caso o Whapi não envie "paused"
const CONTACT_TYPING_EXPIRY_MS = 10000
const contactPresenceExpiryTimers = new Map()
let unreadSnapshotSync = null
let unsubscribeUnreadChanges = null
let reconnectRecovery = null
const FILTER_CACHE_EVENTS = new Set([
  "nova_mensagem", "mensagem_interna_atendimento", "nova_conversa", "mensagens_lidas",
  "mensagem_excluida", "mensagem_editada", "mensagem_oculta", "conversa_atualizada",
  "atualizar_conversa", "conversa_apagada", "conversa_transferida", "conversa_atribuida",
  "conversa_encerrada", "conversa_reaberta", "conversa_prefs_atualizada",
  "tag_adicionada", "tag_removida", "contato_atualizado", "zapi_sync_contatos",
  "whatsapp_sync_mensagens_antigas",
])
const BULK_FILTER_CACHE_EVENTS = new Set([
  "zapi_sync_contatos",
  "whatsapp_sync_mensagens_antigas",
])

function extractPayloadConversaId(payload) {
  if (!payload || typeof payload !== "object") return null
  const raw = payload.conversa_id ?? payload.conversaId ?? payload.chat_id ?? payload.conversa?.id
  if (raw == null || String(raw).trim() === "") return null
  return raw
}

function invalidateActiveFilterCaches(event, payload) {
  const user = getCurrentUserSnapshot()
  if (!user) return
  const scopeKey = buildChatListFiltersScopeKey(user)
  if (BULK_FILTER_CACHE_EVENTS.has(event)) {
    clearChatListRowsFilterSessionCache(scopeKey)
    return
  }
  const chatId = extractPayloadConversaId(payload)
  if (chatId == null) return
  removeChatIdFromFilterRowCaches(scopeKey, chatId)
}

/** Evita som duplo: após transferência, o destinatário ouve o som de handoff e suprime o beep de nova_mensagem uma vez. */
const suppressDefaultMessageSoundUntil = new Map()
const SUPPRESS_SOUND_TTL_MS = 20_000

/** @param {string|number|null|undefined} conversaId */
function markSuppressNovaMensagemSound(conversaId) {
  if (conversaId == null || conversaId === "") return
  const now = Date.now()
  // Higiene: transferência sem mensagem seguinte deixava a entrada até o logout.
  for (const [key, exp] of suppressDefaultMessageSoundUntil) {
    if (exp <= now) suppressDefaultMessageSoundUntil.delete(key)
  }
  suppressDefaultMessageSoundUntil.set(String(conversaId), now + SUPPRESS_SOUND_TTL_MS)
}

/**
 * Se ainda válido, remove a marca e retorna true (consumir som padrão de nova_mensagem).
 * @param {string|number|null|undefined} conversaId
 */
function consumeSuppressNovaMensagemSound(conversaId) {
  if (conversaId == null || conversaId === "") return false
  const key = String(conversaId)
  const exp = suppressDefaultMessageSoundUntil.get(key)
  if (exp == null) return false
  if (Date.now() > exp) {
    suppressDefaultMessageSoundUntil.delete(key)
    return false
  }
  suppressDefaultMessageSoundUntil.delete(key)
  return true
}

function applyDocumentTitle(unreadTotal) {
  if (typeof document === "undefined") return
  const base = "ZapERP — Atendimento inteligente"
  const total = (Number(unreadTotal) || 0) + useInternalChatNotifyStore.getState().getTotal() +
    (Number(useHelpDeskNotifyStore.getState().unreadTotal) || 0)
  document.title = total > 0 ? `(${total}) ${base}` : base
}

let documentTitlePending = false
function updateDocumentTitleFromChats() {
  if (typeof document === "undefined") return
  if (documentTitlePending) return
  documentTitlePending = true
  const flush = () => {
    documentTitlePending = false
    const total = Number(useChatStore.getState().unreadTotal) || 0
    applyDocumentTitle(total)
  }
  // rAF não roda com a aba oculta — justamente quando o "(N)" no título mais importa.
  // Em background usamos setTimeout (o navegador pode limitar a ~1/s, suficiente para o título).
  if (document.visibilityState === "hidden") {
    setTimeout(flush, 100)
  } else {
    requestAnimationFrame(flush)
  }
}

/**
 * Conversa apagada ou unificada (merge LID→telefone / duplicatas).
 * Com `merged_into`, redireciona a thread aberta para o ID canônico (evita 404 / histórico “sumido”).
 */
function handleConversaRemovidaOuMesclada(payload = {}) {
  const cid = payload?.id ?? payload?.conversa_id
  if (cid == null || cid === "") return
  const mergedIntoRaw = payload?.merged_into ?? payload?.mergedInto ?? null
  const mergedInto =
    mergedIntoRaw != null && String(mergedIntoRaw).trim() !== ""
      ? Number(mergedIntoRaw)
      : null
  const hasCanonical =
    Number.isFinite(mergedInto) && mergedInto > 0 && String(mergedInto) !== String(cid)

  useChatStore.getState().removeChat(cid)
  const convStore = useConversaStore.getState()
  if (String(convStore.selectedId || "") !== String(cid)) {
    if (hasCanonical) {
      useChatStore.getState().requestChatListResync?.({ force: true })
    }
    return
  }

  if (hasCanonical) {
    convStore.setSelectedId(mergedInto)
    void convStore.carregarConversa?.(mergedInto)
    useNotificationStore.getState().showToast?.({
      type: "info",
      title: "Conversa unificada",
      message: "Este contato foi unificado. Abrindo o histórico completo.",
    })
    useChatStore.getState().requestChatListResync?.({ force: true })
    return
  }

  convStore.setSelectedId(null)
  useConversaStore.setState({
    conversa: null,
    mensagens: [],
    tags: [],
  })

  /* A thread aberta sumiu sem o atendente ter feito nada: foi apagada no WhatsApp (celular).
     Sem este aviso a tela parece ter dado erro. Só para quem estava com ela aberta. */
  const origem = String(payload?.origem || "")
  if (origem === "whatsapp" || origem === "reconciliacao") {
    useNotificationStore.getState().showToast?.({
      type: "info",
      title: "Conversa apagada no WhatsApp",
      message: "Esta conversa foi apagada no WhatsApp e saiu da lista.",
    })
  }
}

/**
 * Inbound: o backend retoma de `aguardando_cliente` → `em_atendimento` (manual) sem exigir refetch.
 * Aplica otimista na lista e no detalhe; alinha com `conversa_atualizada` se o backend emitir em seguida.
 * @param {string|number} conversaId
 * @param {any} msg
 */
function applyRetomadaSeAguardandoPorMensagemRecebida(conversaId, msg) {
  if (conversaId == null || conversaId === "") return
  if (isEmpresaModoSimplesAtivoCliente()) return
  if (msg?.fromMe) return
  const d = String(msg?.direcao || "").toLowerCase()
  if (d === "out" || d === "outbound" || d === "enviada" || d === "enviado") return
  if (d && d !== "in" && d !== "inbound" && d !== "recebida") return

  const convStore = useConversaStore.getState()
  const chatStore = useChatStore.getState()
  const row = getChatByIdFromStore(conversaId, chatStore.chats)
  const aberto = convStore.selectedId && String(convStore.selectedId) === String(conversaId)
  const openConv = aberto ? convStore.conversa : null

  const rowStatus = row ? getStatusAtendimentoEffective(row) : ""
  const openStatus = openConv ? getStatusAtendimentoEffective(openConv) : ""
  const rowAguarda =
    row &&
    (rowStatus === "aguardando_cliente" ||
      (rowStatus === "em_atendimento" && row?.aguardando_cliente_desde != null))
  const openAguarda =
    openConv &&
    (openStatus === "aguardando_cliente" ||
      (openStatus === "em_atendimento" && openConv?.aguardando_cliente_desde != null))
  if (!rowAguarda && !openAguarda) return

  const patch = {
    id: conversaId,
    status_atendimento: "em_atendimento",
    status_atendimento_real: "em_atendimento",
    aguardando_cliente_desde: null,
  }
  if (row) chatStore.updateChat(patch)
  if (aberto) convStore.patchConversa(patch)
  chatStore.requestChatListResync()
}

// Som de notificação: tenta arquivo MP3, fallback para beep via Web Audio API
function playNotificationSound() {
  playFallbackBeep()
}

/** Mapeamento soundId (payload ui.soundId) → URL em /public */
const NOTIFICATION_SOUND_URL_BY_ID = {}

/**
 * @param {string} [soundId]
 */
function playNotificationSoundById(soundId) {
  const id = String(soundId || "").trim()
  const url = id ? NOTIFICATION_SOUND_URL_BY_ID[id] : null
  if (!url) {
    playNotificationSound()
    return
  }
  try {
    const audio = new Audio(url)
    audio.volume = 0.65
    audio.play().catch(() => playNotificationSound())
  } catch (_) {
    playNotificationSound()
  }
}

/** Um único AudioContext reutilizado: criar um novo a cada beep (centenas por plantão) vaza
 * threads/buffers de áudio — contexto "running" não é coletado pelo GC. */
let beepAudioCtx = null
function playFallbackBeep() {
  try {
    if (!beepAudioCtx || beepAudioCtx.state === "closed") {
      beepAudioCtx = new (window.AudioContext || window.webkitAudioContext)()
    }
    const ctx = beepAudioCtx
    if (ctx.state === "suspended") ctx.resume().catch(() => {})
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.frequency.value = 880
    osc.type = "sine"
    gain.gain.setValueAtTime(0.3, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.15)
    osc.onended = () => {
      try {
        osc.disconnect()
        gain.disconnect()
      } catch (_) {}
    }
    osc.start(ctx.currentTime)
    osc.stop(ctx.currentTime + 0.15)
  } catch (_) {}
}

function getChatDisplayName(conversaId) {
  const c = getChatByIdFromStore(conversaId)
  if (!c) return "Nova mensagem"
  // Grupos: nome_grupo tem prioridade
  const jid = c.remoteJid ?? c.telefone ?? c.phone ?? ""
  if (String(jid).endsWith("@g.us") || c.is_group || c.isGroup) {
    const gn = c?.nome_grupo ?? c?.contato_nome ?? c?.nome ?? ""
    if (String(gn || "").trim() && !String(gn).toLowerCase().startsWith("lid:")) return String(gn).trim()
  }
  const nome = c?.contato_nome || c?.nome || c?.cliente?.nome || c?.telefone
  return nome || "Nova mensagem"
}

function canNotifyByConversationOwnership(chat, currentUserId) {
  if (!chat || typeof chat !== "object") return false
  const status = getStatusAtendimentoEffective(chat)
  // Sem status na lista ainda (ex.: primeira mensagem antes do merge com o servidor): não bloquear alerta.
  if (!status) return true
  if (status === "aberta") return true
  if (status === "em_atendimento" || status === "aguardando_cliente") {
    if (currentUserId == null) return false
    return String(chat?.atendente_id ?? "") === String(currentUserId)
  }
  return false
}

/**
 * Cache do snapshot de auth: o JSON só é re-parseado quando a STRING do localStorage muda.
 * Todo handler de socket (inclusive onAny) consulta company_id/user — sem cache, cada evento
 * em rajada (status_mensagem/nova_mensagem) pagava um JSON.parse do objeto de auth inteiro.
 */
let authSnapshotCache = { raw: null, user: null }

function getCurrentUserSnapshot() {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem("zap_erp_auth") : null
    if (!raw) {
      if (authSnapshotCache.raw !== null) authSnapshotCache = { raw: null, user: null }
      return null
    }
    if (authSnapshotCache.raw === raw) return authSnapshotCache.user
    const parsed = JSON.parse(raw)
    authSnapshotCache = { raw, user: parsed?.user || null }
    return authSnapshotCache.user
  } catch {
    return null
  }
}

/** Multi-tenant: company_id do usuário logado (evita circular com authStore) */
function getCurrentCompanyId() {
  const u = getCurrentUserSnapshot()
  return u?.company_id ?? u?.empresa_id ?? null
}

/** ID do usuário logado (string) para comparar com payloads do socket */
function getCurrentUserId() {
  const u = getCurrentUserSnapshot()
  const id = u?.id ?? u?.usuario_id
  return id != null && id !== "" ? String(id) : null
}

function getActiveChatListView() {
  return buildActiveChatListViewFromStore(useChatStore.getState(), getCurrentUserSnapshot())
}

/** Sai da lista visível. Fecha a thread só se o setor ficou inacessível (não ao mudar de aba). */
function dropChatFromViewerListIfNeeded(chatStore, row, id) {
  const view = getActiveChatListView()
  if (!shouldRemoveChatFromViewerList(row, view)) return false
  chatStore.removeChat(id)
  chatStore.emitChatListOptimisticMutation({
    id,
    removeFromMinhaFila: true,
    row,
    patch: row,
  })
  if (!viewerCanSeeConversationRow(row, view.user)) {
    if (String(useConversaStore.getState().selectedId) === String(id)) {
      closeSelectedConversation()
    }
  }
  return true
}

function getCurrentUserRole() {
  const u = getCurrentUserSnapshot()
  return String(u?.role || u?.perfil || "").toLowerCase()
}

function isEmpresaModoSimplesAtivoCliente() {
  return getCurrentUserSnapshot()?.atendimento_modo_simples === true
}

/**
 * Atualização otimista do modo simples ao receber nova_mensagem — evita janela morta
 * entre nova_mensagem e conversa_atualizada (ex.: após marcar como lida).
 */
function resolveOptimisticModoSimplesAguardando(msg) {
  if (!isEmpresaModoSimplesAtivoCliente() || !msg) return null
  const dir = String(msg?.direcao || "").toLowerCase().trim()
  const isOut =
    msg?.fromMe === true ||
    dir === "out" ||
    dir === "outbound" ||
    dir === "enviada" ||
    dir === "enviado"
  if (!isOut) return "atendente"
  const autorId =
    msg?.autor_usuario_id ??
    msg?.usuario_id ??
    msg?.user_id ??
    msg?.autor_id
  if (autorId != null && String(autorId).trim() !== "") return "cliente"
  const tempId = msg?.client_temp_id ?? msg?.clientTempId ?? msg?.temp_id
  if (tempId != null && String(tempId).trim() !== "") return "cliente"
  return null
}

function buildModoSimplesOptimisticPatch(msg) {
  // Resposta automática de ausência (Smart Status) não passa a vez para o cliente.
  if (ehMensagemRespostaAusencia(msg)) return null
  const aguardando = resolveOptimisticModoSimplesAguardando(msg)
  if (!aguardando) return null
  return {
    modo_simples_aguardando: aguardando,
    atendimento_modo_simples: true,
  }
}

function applyModoSimplesOptimisticFromMessage(conversaId, msg) {
  const patch = buildModoSimplesOptimisticPatch(msg)
  if (!patch) return null
  const convStore = useConversaStore.getState()
  if (convStore.selectedId && String(convStore.selectedId) === String(conversaId)) {
    convStore.patchConversa({ id: conversaId, ...patch })
  }
  return patch
}

function canViewInternalAttendanceMessage() {
  const role = getCurrentUserRole()
  return role === "admin" || role === "administrador" || role === "supervisor"
}

/** Ignora evento se payload.company_id não bater com o do usuário (multi-tenant) */
function shouldIgnoreByCompany(payload) {
  const payloadCompany = payload?.company_id ?? payload?.empresa_id
  if (payloadCompany == null) return false
  const myCompany = getCurrentCompanyId()
  if (myCompany == null) return false
  return String(payloadCompany) !== String(myCompany)
}

/**
 * Normaliza payload de `nova_mensagem` para reduzir perdas de renderização quando o backend
 * usa aliases diferentes (chat_id/id/body/message/type/from_me).
 * Mantém compatibilidade total com o formato atual.
 * @param {any} raw
 */
function normalizeNovaMensagemPayload(raw) {
  if (!raw || typeof raw !== "object") return raw
  const nested = raw?.data && typeof raw.data === "object" ? raw.data : null
  const normalized = nested ? { ...raw, ...nested } : { ...raw }

  // conversa_id deve vir como ID real da conversa, ainda que em aliases do backend.
  // Não inferir por `id`, `chat_id`, telefone ou conversa aberta.
  const conversaId =
    normalized.conversa_id ??
    normalized.id_conversa ??
    normalized.conversation_id ??
    normalized.conversationId ??
    normalized.conversa?.id ??
    normalized.chat?.id ??
    null
  if (conversaId != null && conversaId !== "") normalized.conversa_id = conversaId

  // Texto pode vir em campos alternativos para mensagens inbound.
  const texto = normalized.texto ?? normalized.conteudo ?? normalized.body ?? normalized.message ?? normalized.text ?? normalized.caption
  if (texto != null && String(texto).trim() !== "") {
    if (normalized.texto == null || String(normalized.texto).trim() === "") normalized.texto = texto
    if (normalized.conteudo == null || String(normalized.conteudo).trim() === "") normalized.conteudo = texto
  }

  // Direção/autor pode vir como from_me/isFromMe; sem direção a UI pode classificar errado.
  const fromMeRaw = normalized.fromMe ?? normalized.from_me ?? normalized.isFromMe ?? normalized.is_from_me
  const fromMe =
    fromMeRaw === true ||
    fromMeRaw === 1 ||
    String(fromMeRaw).toLowerCase() === "true"
  const dirRaw = String(normalized?.direcao ?? "").trim()
  if (!dirRaw) normalized.direcao = fromMe ? "out" : "in"

  // Tipo pode vir como `type`/`messageType`.
  if (!normalized.tipo) {
    const t = String(normalized.type ?? normalized.messageType ?? "").toLowerCase().trim()
    if (t) {
      if (t === "image") normalized.tipo = "imagem"
      else if (t === "video") normalized.tipo = "video"
      else if (t === "document" || t === "file") normalized.tipo = "arquivo"
      else if (t === "audio") normalized.tipo = "audio"
      else if (t === "voice") normalized.tipo = "voice"
      else if (t === "ptt") normalized.tipo = "ptt"
      else if (t === "sticker") normalized.tipo = "sticker"
      else if (t === "location") normalized.tipo = "location"
      else if (t === "contact") normalized.tipo = "contact"
      else normalized.tipo = t
    }
  }

  const idMissing = normalized.id == null || String(normalized.id).trim() === ""
  if (idMissing) {
    const mid =
      normalized.mensagem_id ?? normalized.message_id ?? normalized.messageId ?? normalized.msg_id
    if (mid != null && String(mid).trim() !== "") normalized.id = mid
  }

  const waMissing = normalized.whatsapp_id == null || String(normalized.whatsapp_id).trim() === ""
  if (waMissing) {
    const wa = normalized.wamid ?? normalized.wa_message_id ?? normalized.whatsapp_message_id
    if (wa != null && String(wa).trim() !== "") normalized.whatsapp_id = wa
  }

  if (
    normalized.conversa_id != null &&
    normalized.id != null &&
    String(normalized.id).trim() !== "" &&
    String(normalized.id) === String(normalized.conversa_id)
  ) {
    delete normalized.id
  }

  const clientTempId =
    normalized.client_temp_id ?? normalized.clientTempId ?? normalized.temp_id ?? null
  if (clientTempId != null && String(clientTempId).trim() !== "") {
    normalized.client_temp_id = String(clientTempId).trim()
  }

  return normalized
}

/**
 * Encerrada/reaberta podem vir como `{ conversa: {...}, lista_realtime }`.
 * @param {unknown} payload
 */
function unwrapSocketChatPayload(payload) {
  if (!payload || typeof payload !== "object") return payload
  const conv = /** @type {any} */ (payload).conversa
  if (conv && typeof conv === "object" && (conv.id != null || conv.conversa_id != null)) {
    const cid = conv.id ?? conv.conversa_id
    return {
      ...conv,
      id: cid,
      company_id: conv.company_id ?? payload.company_id ?? conv.empresa_id ?? payload.empresa_id,
      empresa_id: conv.empresa_id ?? payload.empresa_id ?? conv.company_id ?? payload.company_id,
      lista_realtime: /** @type {any} */ (payload).lista_realtime ?? conv.lista_realtime,
    }
  }
  return payload
}

/**
 * Mudanças que exigem alinhar lista lateral + aba Minha fila com GET /chats.
 * @param {unknown} payload
 */
function payloadImpactaListaLateral(payload) {
  if (!payload || typeof payload !== "object") return false
  const lr = /** @type {any} */ (payload).lista_realtime
  if (lr && lr.minha_fila === true) return true
  if (lr && lr.campanhas === true) return true
  if (lr && typeof lr === "object") {
    const m = lr.motivo ?? lr.motivo_lista ?? lr.motivos
    if (
      m === "manual_aguardando_cliente" ||
      m === "manual_retomar_em_atendimento"
    )
      return true
    if (
      Array.isArray(m) &&
      m.some(
        (x) =>
          x === "manual_aguardando_cliente" ||
          x === "manual_retomar_em_atendimento"
      )
    )
      return true
  }
  if (Object.prototype.hasOwnProperty.call(payload, "status_atendimento")) return true
  if (Object.prototype.hasOwnProperty.call(payload, "status_atendimento_real")) return true
  if (Object.prototype.hasOwnProperty.call(payload, "atendente_id")) return true
  if (Object.prototype.hasOwnProperty.call(payload, "departamento_id")) return true
  if (Object.prototype.hasOwnProperty.call(payload, "aguardando_cliente_desde")) return true
  if (Object.prototype.hasOwnProperty.call(payload, "aguardando_resposta_campanha")) return true
  if (Object.prototype.hasOwnProperty.call(payload, "modo_simples_aguardando")) return true
  return false
}

/** GET /chats ainda necessário mesmo se o merge local não alterou o card (ex.: Minha fila). */
function payloadForcaResyncLista(payload) {
  const lr = /** @type {any} */ (payload)?.lista_realtime
  return !!(lr && (lr.minha_fila === true || lr.campanhas === true))
}

/**
 * Pede GET /chats quando fila/setor/atendente exige alinhar lista + Minha fila.
 * @returns {boolean} true se requestChatListResync foi chamado
 */
function requestChatListResyncIfLateralImpact(payload, listRowChanged, opts = {}) {
  if (!payloadImpactaListaLateral(payload)) return false
  const membership =
    Object.prototype.hasOwnProperty.call(payload, "status_atendimento") ||
    Object.prototype.hasOwnProperty.call(payload, "status_atendimento_real") ||
    Object.prototype.hasOwnProperty.call(payload, "atendente_id") ||
    Object.prototype.hasOwnProperty.call(payload, "departamento_id")
  if (
    listRowChanged === false &&
    !payloadForcaResyncLista(payload) &&
    !membership &&
    opts.force !== true
  ) {
    return false
  }
  useChatStore.getState().requestChatListResync({
    force: opts.force === true,
    chatId: extractPayloadConversaId(payload),
  })
  return true
}

function isGroupPayload(payload) {
  const tipo = String(payload?.tipo || "").toLowerCase()
  return payload?.is_group === true || tipo === "grupo" || String(payload?.telefone || "").includes("@g.us")
}

function shouldBeInMinhaFilaForCurrentUser(payload) {
  if (!payload || isGroupPayload(payload)) return false
  return conversaPertenceAMinhaFila(payload, getCurrentUserId())
}

function maybeRestoreMinhaFilaRow(chat, opts = {}) {
  if (!chat?.id) return
  if (shouldBlockHiddenClosedReinsert(useChatStore.getState().chatListHiddenClosed, chat)) return
  if (!shouldBeInMinhaFilaForCurrentUser(chat)) return
  useChatStore.getState().emitChatListOptimisticMutation({
    id: chat.id,
    restoreMinhaFila: true,
    bumpStatusChips: opts.bumpStatusChips === true,
    row: chat,
  })
}

function buildModoSimplesListRowFromPayload(payload, id) {
  if (!payload || id == null || id === "") return null
  const preview = payload.ultima_mensagem_preview ?? payload.ultima_mensagem ?? null
  const row = {
    id,
    contato_nome: payload.contato_nome ?? payload.nome_contato_cache ?? undefined,
    foto_perfil: payload.foto_perfil ?? undefined,
    ultima_mensagem: preview ?? undefined,
    ultima_mensagem_preview: preview ?? undefined,
    ultima_atividade: payload.ultima_atividade ?? preview?.criado_em ?? undefined,
    telefone: payload.telefone ?? undefined,
    cliente_id: payload.cliente_id ?? undefined,
    status_atendimento: payload.status_atendimento ?? undefined,
    unread_count: payload.unread_count ?? undefined,
    atendimento_modo_simples: payload.atendimento_modo_simples === true ? true : undefined,
  }
  if ("modo_simples_aguardando" in payload) row.modo_simples_aguardando = payload.modo_simples_aguardando
  if ("lida" in payload) row.lida = payload.lida
  if ("tem_novas_mensagens" in payload) row.tem_novas_mensagens = payload.tem_novas_mensagens
  if (!preview && !("modo_simples_aguardando" in payload)) return null
  return row
}

function upsertModoSimplesListRowFromPayload(chatStore, payload, id) {
  if (!isEmpresaModoSimplesAtivoCliente() || !payloadImpactaListaLateral(payload)) return false
  if (getChatByIdFromStore(id, chatStore.chats)) return false
  // Não inventar row a partir do payload — só após GET autorizado (escopo setor/atendente).
  void addChatIfAuthorized(chatStore, id, payload)
  return false
}

/**
 * Adiciona conversa à lista somente se o backend autorizar (GET /chats/:id).
 * Evita vazamento visual entre setores via socket.
 *
 * O guard "já está no store" é avaliado ANTES do await, então dois eventos de socket da mesma
 * conversa separados por poucos ms passavam os dois e disparavam dois GET idênticos. Medido em
 * produção (13/10/2026): o mesmo detalhe buscado a 5 ms de distância, ~400-700 ms cada. Atinge
 * toda conversa fora das 80 já carregadas — ou seja, a maioria. Compartilhar a requisição em
 * voo resolve sem mudar semântica: o GET é idempotente e quem espera recebe o mesmo resultado.
 */
const dedupeAddChat = createInFlightDeduper()
/** Eventos que chegaram antes/durante o GET do card — entram por cima dele (cardRealtimePolicy). */
const eventosDoCard = criarRegistroDeEventosDoCard()

async function addChatIfAuthorized(chatStore, conversaId, evento = null) {
  if (conversaId == null || conversaId === "") return false
  if (getChatByIdFromStore(conversaId, chatStore.chats)) return false
  eventosDoCard.adicionar(conversaId, evento)

  return dedupeAddChat(conversaId, async () => {
    try {
      // Modo leve: é um card da lista, não a abertura da thread (ver chatService.fetchChatById).
      const data = await fetchChatById(conversaId, { lista: true })
      const recebido = data?.conversa ?? data
      if (!recebido?.id) return false
      const eventos = eventosDoCard.retirar(conversaId)
      const chat = combinarCardComEventos(recebido, eventos)
      const latestStore = useChatStore.getState()
      if (getChatByIdFromStore(chat.id, latestStore.chats)) {
        latestStore.updateChat(chat)
        maybeRestoreMinhaFilaRow(chat)
        return true
      }
      if (cardEsperaAMensagem(chat, eventos)) return false
      if (!shouldInsertChatRowInActiveList(chat, getActiveChatListView())) {
        // Fora da aba visível: só o chip "Minha fila" acompanha (o card não é pintado aqui).
        maybeRestoreMinhaFilaRow(chat)
        return false
      }
      if (latestStore.addChat(chat) === false) return false
      maybeRestoreMinhaFilaRow(chat, { bumpStatusChips: true })
      return true
    } catch (_) {
      return false
    } finally {
      eventosDoCard.retirar(conversaId)
    }
  })
}

function emitMinhaFilaOptimisticMutation(rawPayload, opts = {}) {
  const payload = unwrapSocketChatPayload(rawPayload)
  const id = payload?.id ?? payload?.conversa_id
  if (id == null || id === "") return
  if (!payloadImpactaListaLateral(payload)) return

  const myId = getCurrentUserId()
  const lr = payload?.lista_realtime && typeof payload.lista_realtime === "object" ? payload.lista_realtime : null
  const motivo = String(lr?.motivo ?? payload?.motivo ?? "")
  const patch = {
    ...payload,
    id,
    ui_status_optimistic_at: Date.now(),
  }
  if (
    !patch.status_atendimento &&
    lr?.minha_fila === true &&
    (motivo === "recebeu_transferencia" || motivo === "transferencia_recebida") &&
    myId != null
  ) {
    patch.status_atendimento = "em_atendimento"
    patch.status_atendimento_real = "em_atendimento"
    patch.atendente_id = myId
  }
  const chatStore = useChatStore.getState()
  const existingRow = getChatByIdFromStore(id, chatStore.chats)
  const decisionRow = existingRow ? { ...existingRow, ...patch } : patch
  const inMinhaFila = shouldBeInMinhaFilaForCurrentUser(decisionRow)
  const closed = isClosedAttendance(decisionRow)
  const wasClosed = existingRow ? isClosedAttendance(existingRow) : false
  const statusKnown = Boolean(getStatusAtendimentoEffective(decisionRow))
  // Guarda anti-"reabre sozinho": um evento GENÉRICO de sincronização (conversa_atualizada /
  // atualizar_conversa) que chega com status aberto logo após um encerramento local NÃO pode
  // reabrir a conversa na Minha fila. Só eventos AUTORITATIVOS (conversa_reaberta / transferência /
  // atribuição — via patchEverywhere, que passa authoritativeReopen:true) ou o botão Reabrir podem
  // desfazer o encerramento. Enquanto o tombstone de encerramento (chatListHiddenClosed) estiver
  // ativo, ignoramos a reabertura para não anular o tombstone nem carimbar ui_status_optimistic_at.
  const wouldReopen = !closed && wasClosed && inMinhaFila
  if (wouldReopen && opts.authoritativeReopen !== true) {
    const tomb = chatStore.chatListHiddenClosed?.[String(id)]
    const closeTombstoneActive = !!tomb && Number(tomb.expiresAt || 0) > Date.now()
    if (closeTombstoneActive) return
  }
  // `conversa_reaberta` só existe quando o banco passou de encerrada para aberta: derruba a trava de
  // encerramento mesmo com o card já fora da lista. Sem isto, o cliente que respondia até 90 s
  // depois de a conversa ser finalizada não aparecia para quem finalizou.
  const tombEncerramento = chatStore.chatListHiddenClosed?.[String(id)]
  const reabreEncerradaRecente =
    opts.reabertura === true && !closed && !existingRow && Number(tombEncerramento?.expiresAt || 0) > Date.now()
  useChatStore.getState().emitChatListOptimisticMutation({
    id,
    patch,
    previousRow: existingRow || null,
    type: closed
      ? "encerrar_conversa"
      : (wasClosed && inMinhaFila) || reabreEncerradaRecente
        ? "reabrir_conversa"
        : undefined,
    removeFromMinhaFila: statusKnown && !inMinhaFila,
    // Conversa fora da lista NÃO entra pelo payload do evento (linha parcial = card "Sem mensagens"
    // com data de criação e sem foto). Quem insere é o addChatIfAuthorized, com o card do GET.
    restoreMinhaFila: inMinhaFila && (Boolean(existingRow) || opts.linhaCompleta === true),
    bumpStatusChips: inMinhaFila && !existingRow && !closed,
    row: decisionRow,
  })
}

function getMessagesScrollMetrics() {
  if (typeof document === "undefined") return null
  const container = document.querySelector(".wa-messages")
  if (!container) return null
  return {
    scrollTop: Number(container.scrollTop || 0),
    scrollHeight: Number(container.scrollHeight || 0),
    clientHeight: Number(container.clientHeight || 0),
  }
}

function logSocketConversaDebug(eventName, payload) {
  const selectedId = useConversaStore.getState().selectedId
  const payloadId = payload?.id ?? payload?.conversa_id ?? null
  if (selectedId == null || payloadId == null) return
  if (String(selectedId) !== String(payloadId)) return
  if (!import.meta.env.DEV) return
  console.debug(`[scroll-debug] socket:${eventName}`, {
    conversaId: payloadId,
    metrics: getMessagesScrollMetrics(),
  })
}

function logSocketMessageBoundary(eventName, payload) {
  if (!import.meta?.env?.DEV) return
  console.debug(`[message-boundary] socket:${eventName}`, {
    conversa_id: payload?.conversa_id ?? payload?.id_conversa ?? payload?.conversation_id,
    atendimento_id: payload?.atendimento_id,
    cliente_id: payload?.cliente_id,
    phone: payload?.phone ?? payload?.telefone ?? payload?.remetente_telefone ?? payload?.chatId,
    message_id: payload?.id ?? payload?.mensagem_id ?? payload?.message_id ?? payload?.whatsapp_id,
    selected_conversation_id: useConversaStore.getState().selectedId,
  })
}

let socket = null
let pushProbeCache = { at: 0, value: false }
/** Ref para idempotência de join — evita joins duplicados ao reconectar ou trocar conversa */
let currentConversationId = null
let socketAwakeListenersBound = false
let onWindowFocusReconnect = null
let onWindowOnlineReconnect = null
let onWindowPageShowReconnect = null
let onWindowPageHideDisconnect = null
let onVisibilityReconnect = null

function tryReconnectSocket(reason) {
  if (!socket) return
  if (socket.connected || socket.active) return
  try {
    socket.connect()
    if (import.meta.env.DEV) {
      console.debug("[socket] reconnect trigger:", reason)
    }
  } catch (_) {}
}

async function shouldSkipLocalIncomingNotification() {
  if (typeof document === "undefined") return false
  if (document.visibilityState === "visible") return false
  // Desktop: sempre tentar Notification API em segundo plano (comportamento tipo WhatsApp Web).
  // Evita depender só do Web Push no PC, onde o alerta nativo costuma ser o que o utilizador espera.
  if (!shouldDeferLocalNotificationToWebPush()) return false
  const now = Date.now()
  if (now - pushProbeCache.at < 10_000) return pushProbeCache.value
  const active = await hasActivePushSubscription()
  pushProbeCache = { at: now, value: active }
  return active
}

function bindSocketAwakeListeners() {
  if (socketAwakeListenersBound) return
  socketAwakeListenersBound = true
  if (typeof window === "undefined" || typeof document === "undefined") return

  onWindowFocusReconnect = () => tryReconnectSocket("window_focus")
  onWindowOnlineReconnect = () => tryReconnectSocket("online")
  onWindowPageShowReconnect = () => tryReconnectSocket("pageshow")
  onWindowPageHideDisconnect = () => {
    currentConversationId = null
    try {
      socket?.disconnect()
    } catch (_) {}
  }
  onVisibilityReconnect = () => {
    if (document.visibilityState === "visible") tryReconnectSocket("visibility_visible")
  }

  window.addEventListener("focus", onWindowFocusReconnect)
  window.addEventListener("online", onWindowOnlineReconnect)
  window.addEventListener("pageshow", onWindowPageShowReconnect)
  window.addEventListener("pagehide", onWindowPageHideDisconnect)
  document.addEventListener("visibilitychange", onVisibilityReconnect)
}

function unbindSocketAwakeListeners() {
  if (typeof window === "undefined" || typeof document === "undefined") return
  if (onWindowFocusReconnect) window.removeEventListener("focus", onWindowFocusReconnect)
  if (onWindowOnlineReconnect) window.removeEventListener("online", onWindowOnlineReconnect)
  if (onWindowPageShowReconnect) window.removeEventListener("pageshow", onWindowPageShowReconnect)
  if (onWindowPageHideDisconnect) window.removeEventListener("pagehide", onWindowPageHideDisconnect)
  if (onVisibilityReconnect) document.removeEventListener("visibilitychange", onVisibilityReconnect)
  onWindowFocusReconnect = null
  onWindowOnlineReconnect = null
  onWindowPageShowReconnect = null
  onWindowPageHideDisconnect = null
  onVisibilityReconnect = null
}

/** Emite leave da sala atual. Sempre usar antes de join em outra conversa. */
export function leaveConversa(id) {
  if (!id) return
  const s = String(id)
  if (currentConversationId === s) currentConversationId = null
  try {
    if (socket) socket.emit("leave_conversa", id)
  } catch (_) {}
}

/** Join idempotente: só emite se ainda não está na sala X. */
export function joinConversaIfNeeded(id) {
  if (!socket || !id) return
  const s = String(id)
  if (currentConversationId === s) return
  currentConversationId = s
  socket.emit("join_conversa", id)
}

/** Aplica um ou mais eventos status_mensagem (conversa aberta + preview da lista). */
function applyStatusMensagemEvent(events) {
  const list = Array.isArray(events) ? events : events ? [events] : []
  if (list.length === 0) return

  const convStore = useConversaStore.getState()
  const selectedId = convStore.selectedId
  const threadPatches = []

  for (const evt of list) {
    if (!evt) continue
    const { mensagem_id, conversa_id, status: s, whatsapp_id, em_retry, entregue_em, lida_em } = evt
    const partial = { status_mensagem: s, status: s }
    if (whatsapp_id) partial.whatsapp_id = whatsapp_id
    if (em_retry != null) partial.em_retry = em_retry
    // Horário de entrega/leitura (F9 do doc 33): o backend só manda no ACK que acabou de
    // gravá-lo, então nunca sobrescreve um horário já conhecido com nulo.
    if (entregue_em) partial.entregue_em = entregue_em
    if (lida_em) partial.lida_em = lida_em

    if (selectedId != null && conversa_id && String(conversa_id) === String(selectedId)) {
      threadPatches.push({
        mensagemId: mensagem_id,
        partial,
        opts: { conversa_id, whatsapp_id },
      })
    }

    if (!conversa_id) continue
    const cur = getChatByIdFromStore(conversa_id)
    if (!cur) continue
    const u = cur?.ultima_mensagem
    const msgs = cur?.mensagens || cur?.messages || []
    const lastFromArray = Array.isArray(msgs) && msgs.length > 0 ? msgs[msgs.length - 1] : null
    const matchById = (m) => mensagem_id && String(m?.id) === String(mensagem_id)
    const matchByWa = (m) => whatsapp_id && String(m?.whatsapp_id) === String(whatsapp_id)
    const match = (m) => m && (matchById(m) || matchByWa(m))

    let targetMsg = null
    if (u && match(u)) targetMsg = u
    else if (lastFromArray && match(lastFromArray)) targetMsg = lastFromArray
    if (!targetMsg) continue

    // Guarda monotônica no card da lista (F6 do doc 33).
    // A bolha da thread passa por pickHigherStatus no conversaStore; o card não passava por
    // nada: fora da janela de 75ms da fila, um evento fora de ordem rebaixava o tique aqui
    // (✓✓ azul voltava a ✓✓) e as duas telas ficavam discordando até o próximo evento ou F5.
    const statusCard = resolveCardStatusFromMsg(targetMsg, s)
    const nextUm = { ...targetMsg, status_mensagem: statusCard, status: statusCard }
    if (whatsapp_id) nextUm.whatsapp_id = whatsapp_id
    if (em_retry != null) nextUm.em_retry = em_retry
    // Os marcos de horário iam só para a thread. O tique do card lê-os pela mesma regra
    // (`utils/messageTicks.js`): sem isto, um ACK que traz `lida_em` com o status preso
    // virava ✓✓ azul na bolha e continuava ✓ no card.
    if (entregue_em) nextUm.entregue_em = entregue_em
    if (lida_em) nextUm.lida_em = lida_em
    if (
      ultimaMensagemRefsEqual(targetMsg, nextUm) &&
      normalizeMensagemStatusKey(targetMsg) === normalizeMensagemStatusKey(nextUm)
    ) {
      continue
    }
    useChatStore.getState().setUltimaMensagem(conversa_id, nextUm)
  }

  if (threadPatches.length === 1) {
    const p = threadPatches[0]
    convStore.patchMensagem(p.mensagemId, p.partial, p.opts)
  } else if (threadPatches.length > 1) {
    convStore.patchMensagensBatch(threadPatches)
  }
}

export function initSocket(token) {
  if (socket) {
    const currentToken = socket.auth?.token
    if (currentToken === token) return socket
    disconnectSocket()
  }

  const base = getApiBaseUrl()

  socket = io(base, {
    auth: { token },
    transports: ["websocket", "polling"],
    reconnectionDelay: 500,
    reconnectionDelayMax: 3000,
  })

  if (import.meta.env.DEV) {
    socket.on("connect", () => {
      if (import.meta.env.DEV) console.debug("Socket conectado:", socket.id)
    })
    socket.on("disconnect", () => {
      if (import.meta.env.DEV) console.debug("Socket desconectado")
    })
  }

  resetStatusMensagemBatch()

  unreadSnapshotSync = createUnreadSnapshotSync({
    fetchSnapshot: fetchUnreadSnapshot,
    getStore: useChatStore.getState,
    onApplied: updateDocumentTitleFromChats,
    // 1s (default 180ms): sob tráfego constante o GET /chats/counts?unread=1 saía quase
    // contínuo. O snapshot é reconciliação absoluta — 1s de coalescência não perde nada.
    delayMs: 1000,
  })
  unsubscribeUnreadChanges = useChatStore.subscribe((state, prev) => {
    if (state.unreadRevision !== prev.unreadRevision) unreadSnapshotSync?.request()
    if (state.unreadTotal !== prev.unreadTotal) updateDocumentTitleFromChats()
  })
  unreadSnapshotSync.request({ immediate: true })
  reconnectRecovery = createReconnectRecovery({
    recover: async () => {
      unreadSnapshotSync?.request({ immediate: true })
      useChatStore.getState().requestChatListResync?.({ force: true })
      // Lê a seleção ao executar: não reabre uma conversa trocada/fechada na espera.
      const current = useConversaStore.getState()
      if (current.selectedId) await current.refresh?.({ silent: true })
    },
  })

  // Mudanças de acesso/status e leituras em outro dispositivo reconciliam o mesmo escopo.
  socket.onAny((event, payload) => {
    if (shouldIgnoreByCompany(payload)) return
    if (FILTER_CACHE_EVENTS.has(event)) invalidateActiveFilterCaches(event, payload)
    if (["nova_mensagem", "nova_conversa", "mensagens_lidas", "mensagem_excluida",
      "conversa_atualizada", "atualizar_conversa", "conversa_apagada", "conversa_transferida",
      "conversa_atribuida", "conversa_encerrada", "conversa_reaberta"].includes(event)) {
      unreadSnapshotSync?.request()
    }
  })

  // Listeners idempotentes: remove antes de registrar (evita duplicar ao re-init)
  const off = (ev) => { try { socket?.off(ev) } catch (_) {} }
  off("typing_start")
  off("typing_stop")
  off("presenca_contato")
  off("tag_adicionada")
  off("tag_removida")
  off("nova_conversa")
  off("acesso_numeros_atualizado")
  off(SOCKET_EVENTS.MENSAGEM_INTERNA_ATENDIMENTO)
  off(SOCKET_EVENTS.NOVA_MENSAGEM)
  off("mensagem_excluida")
  off("mensagem_editada")
  off("mensagem_apagada_cliente")
  off("mensagem_oculta")
  off("status_mensagem")
  off("mensagens_lidas")
  off("alerta_sem_resposta")
  off("alerta_sem_resposta_evento")
  off("aguardando_cliente_prazo_vencido")
  off("zapi_sync_contatos")
  off("whatsapp_sync_mensagens_antigas")
  off("conversa_atualizada")
  off("conversa_prefs_atualizada")
  off("conversa_apagada")
  off("conversa_encerrada")
  off(SOCKET_EVENTS.CONVERSA_TRANSFERIDA)
  off("conversa_reaberta")
  off(SOCKET_EVENTS.CONVERSA_ATRIBUIDA)
  off("atualizar_conversa")
  off("contato_atualizado")
  off("comunidade_operacao_atualizada")
  off("comunidade_operacao_concluida")
  off("comunidade_operacao_pausada")
  off("comunidade_item_atualizado")
  off("comunidade_atualizada")

  let hadFirstConnect = false
  socket.on("connect", () => {
    currentConversationId = null
    const companyId = getCurrentCompanyId()
    if (companyId != null) {
      try {
        socket.emit("join_empresa", { company_id: companyId, empresa_id: companyId })
      } catch (_) {}
    }
    const convId = useConversaStore.getState().selectedId
    if (convId) {
      joinConversaIfNeeded(convId)
    }
    // Recovery só a partir da 2ª conexão: na 1ª (login/F5) o boot HTTP já busca lista,
    // counts e thread — o request aqui só duplicava esses GETs logo após o load inicial.
    if (hadFirstConnect) {
      reconnectRecovery?.request()
      // Socket voltou = backend acessível: descarrega a outbox offline/incerta agora
      // (o auto-flush global escuta este evento; senão esperaria o próximo backoff).
      try {
        window.dispatchEvent(new Event("zap:socket:reconnect"))
      } catch (_) {}
    }
    hadFirstConnect = true
    updateDocumentTitleFromChats()
    // Só estado para a UI (ConnectionStatusBanner). Não dispara GET nem toca em stores de domínio.
    try { useConnectionStore.getState().marcarConectado() } catch (_) {}
  })
  socket.on("disconnect", () => {
    reconnectRecovery?.suspend()
    try { useConnectionStore.getState().marcarDesconectado() } catch (_) {}
  })

  /* ===========================
     INDICADOR DE DIGITAÇÃO
  =========================== */
  socket.on("typing_start", (payload = {}) => {
    const { conversa_id, usuario_id, nome } = payload
    if (!conversa_id) return
    if (shouldIgnoreByCompany(payload)) return
    const _cid = String(conversa_id)
    useConversaStore.getState().setTyping(conversa_id, { usuario_id, nome })
    if (typingExpiryTimers.has(_cid)) clearTimeout(typingExpiryTimers.get(_cid))
    typingExpiryTimers.set(_cid, setTimeout(() => {
      typingExpiryTimers.delete(_cid)
      useConversaStore.getState().clearTyping(conversa_id)
    }, TYPING_EXPIRY_MS))
  })

  socket.on("typing_stop", (payload = {}) => {
    const { conversa_id } = payload
    if (!conversa_id) return
    if (shouldIgnoreByCompany(payload)) return
    const _cid = String(conversa_id)
    if (typingExpiryTimers.has(_cid)) {
      clearTimeout(typingExpiryTimers.get(_cid))
      typingExpiryTimers.delete(_cid)
    }
    useConversaStore.getState().clearTyping(conversa_id)
  })

  /* ===========================
     PRESENÇA DO CONTATO (Whapi)
  =========================== */
  socket.on("presenca_contato", (payload = {}) => {
    if (shouldIgnoreByCompany(payload)) return
    const convStore = useConversaStore.getState()
    const selectedId = convStore.selectedId
    if (selectedId == null || selectedId === "") return
    const conversa = convStore.conversa
    if (!conversa || String(conversa.id) !== String(selectedId)) return
    if (!presenceMatchesConversa(payload, conversa)) return
    const _sid = String(selectedId)
    const status = String(payload.status ?? "").toLowerCase()
    convStore.setContactPresence(selectedId, {
      status: payload.status ?? null,
      last_seen: payload.last_seen ?? null,
      entry_id: payload.chat_id ?? payload.entry_id ?? null,
      source: "socket",
    })
    // Timer de expiração: se o Whapi não enviar "paused" quando o cliente para de digitar,
    // limpamos automaticamente após CONTACT_TYPING_EXPIRY_MS
    if (contactPresenceExpiryTimers.has(_sid)) {
      clearTimeout(contactPresenceExpiryTimers.get(_sid))
      contactPresenceExpiryTimers.delete(_sid)
    }
    if (status === "typing" || status === "recording") {
      contactPresenceExpiryTimers.set(_sid, setTimeout(() => {
        contactPresenceExpiryTimers.delete(_sid)
        useConversaStore.getState().clearContactPresence(_sid)
      }, CONTACT_TYPING_EXPIRY_MS))
    }
  })

  /* ===========================
     TAGS
  =========================== */
  socket.on("tag_adicionada", (payload = {}) => {
    const { conversa_id, tag } = payload
    if (!conversa_id) return
    if (shouldIgnoreByCompany(payload)) return

    useChatStore.getState().adicionarTag(conversa_id, tag)

    const convStore = useConversaStore.getState()
    if (String(convStore.selectedId) === String(conversa_id)) {
      const currentTags = convStore.tags || []
      const nextTags = currentTags.some((t) => String(t.id) === String(tag?.id))
        ? currentTags
        : [...currentTags, tag]
      convStore.setTags(nextTags)
    }
  })

  socket.on("tag_removida", (payload = {}) => {
    const { conversa_id, tag_id } = payload
    if (!conversa_id || !tag_id) return
    if (shouldIgnoreByCompany(payload)) return

    useChatStore.getState().removerTag(conversa_id, tag_id)

    const convStore = useConversaStore.getState()
    if (String(convStore.selectedId) === String(conversa_id)) {
      convStore.setTags((convStore.tags || []).filter(t => String(t.id) !== String(tag_id)))
    }
  })

  /* Comunidades — progresso da fila de participantes (módulo admin; store atualizado só se montado) */
  const onComunidadeEvent = (event) => (payload = {}) => {
    if (shouldIgnoreByCompany(payload)) return
    try { useComunidadesStore.getState().applyRealtime(event, payload) } catch (_) {}
  }
  socket.on("comunidade_operacao_atualizada", onComunidadeEvent("comunidade_operacao_atualizada"))
  socket.on("comunidade_operacao_concluida", onComunidadeEvent("comunidade_operacao_concluida"))
  socket.on("comunidade_operacao_pausada", onComunidadeEvent("comunidade_operacao_pausada"))
  socket.on("comunidade_item_atualizado", onComunidadeEvent("comunidade_item_atualizado"))
  socket.on("comunidade_atualizada", onComunidadeEvent("comunidade_atualizada"))

  /* Nova conversa criada (ex.: primeira mensagem via webhook) — só adiciona se API autorizar */
  socket.on("nova_conversa", (payload) => {
    if (!payload?.id) return
    if (shouldIgnoreByCompany(payload)) return
    // Com a prévia (contato novo escreveu), o card nasce com a mensagem em vez de "Sem mensagens".
    void addChatIfAuthorized(useChatStore.getState(), payload.id, payload.ultima_mensagem_preview ? payload : null)
  })

  socket.on("acesso_numeros_atualizado", (payload = {}) => {
    if (shouldIgnoreByCompany(payload)) return
    const store = useChatStore.getState()
    if (payload.sem_restricao !== true && Array.isArray(payload.whatsapp_instance_ids)) {
      const allow = new Set(payload.whatsapp_instance_ids.map((id) => Number(id)))
      const chats = Array.isArray(store.chats) ? store.chats : []
      const next = chats.filter((chat) => {
        const instanceId = Number(chat?.whatsapp_instance_id ?? chat?.whatsappInstanceId)
        return Number.isFinite(instanceId) && instanceId > 0 && allow.has(instanceId)
      })
      if (next.length !== chats.length) store.setChats(next)
      const conv = useConversaStore.getState()
      const openRow = chats.find((chat) => String(chat?.id) === String(conv.selectedId))
      const openInstanceId = Number(conv.conversa?.whatsapp_instance_id ?? openRow?.whatsapp_instance_id ?? openRow?.whatsappInstanceId)
      if (conv.selectedId && Number.isFinite(openInstanceId) && openInstanceId > 0 && !allow.has(openInstanceId)) {
        closeSelectedConversation()
      }
    }
    clearChatListRowsFilterSessionCache()
    store.requestChatListResync({ force: true })
  })

  socket.on(SOCKET_EVENTS.MENSAGEM_INTERNA_ATENDIMENTO, (rawMsg) => {
    const msg = normalizeNovaMensagemPayload(rawMsg)
    const conversaId = msg?.conversa_id
    if (!conversaId) return
    if (shouldIgnoreByCompany(msg)) return

    // Nota interna: qualquer membro da equipe pode ver
    // Movimentação interna: só admin e supervisor
    const isNote = String(msg?.tipo || "").toLowerCase() === "internal_note"
    if (!isNote && !canViewInternalAttendanceMessage()) return

    const convStore = useConversaStore.getState()
    if (!convStore.selectedId || String(convStore.selectedId) !== String(conversaId)) return
    if (convStore.conversa?.mensagens_bloqueadas && String(convStore.conversa?.id) === String(conversaId)) return
    convStore.anexarMensagem(msg)
  })

  /* ===========================
     🔥 NOVA MENSAGEM (COM SOM + BADGE) — de-dup por whatsapp_id
  =========================== */
  socket.on(SOCKET_EVENTS.NOVA_MENSAGEM, (rawMsg) => {
    let msg = normalizeNovaMensagemPayload(rawMsg)
    logSocketMessageBoundary(SOCKET_EVENTS.NOVA_MENSAGEM, msg)
    const conversaId = msg?.conversa_id
    if (!conversaId) return
    if (shouldIgnoreByCompany(msg)) return

    const chatStore = useChatStore.getState()
    const convStore = useConversaStore.getState()
    const jaNaLista = !!getChatByIdFromStore(conversaId, chatStore.chats)

    /* Não fazer early-return por "jaExiste": anexarMensagem faz UPSERT — merge status/whatsapp_id se já existir */

    // Nome/foto do contato só em mensagem recebida de conversa individual.
    // Outbound e grupo trazem a identidade de quem enviou, não a do dono do card.
    const isOutbound = msg?.direcao === "out" || msg?.fromMe
    const isGroupMsg = msg?.isGroup || msg?.is_group || String(msg?.chatId ?? msg?.remoteJid ?? "").endsWith("@g.us")
    // Outbound e grupo: chatName/senderPhoto são de quem enviou (atendente ou participante),
    // não do contato dono do card. Não copiar essa identidade para a conversa.
    const nomeContato = isOutbound || isGroupMsg
      ? null
      : (msg.chatName && String(msg.chatName).trim() && String(msg.chatName).trim() !== "name")
        ? String(msg.chatName).trim()
        : (msg.senderName && String(msg.senderName).trim() && String(msg.senderName).trim() !== "name")
          ? String(msg.senderName).trim()
          : null
    const fotoContato = !isOutbound && !isGroupMsg && (msg.senderPhoto && String(msg.senderPhoto).trim().startsWith("http"))
      ? String(msg.senderPhoto).trim()
      : null
    const msgIdentity = {
      cliente_id: msg?.cliente_id,
      telefone: msg?.telefone || msg?.phone || msg?.remetente_telefone,
    }

    if (!jaNaLista) {
      // Não adicionar row inventada pelo socket — fetch autorizado (setor/atendente).
      // Preview/unread/bump só aplicam se a conversa já estiver na lista (setUltimaMensagemEBump no-op se idx<0).
      void addChatIfAuthorized(chatStore, conversaId, { ultima_mensagem_preview: msg }).then((added) => {
        if (!added) return
        const store = useChatStore.getState()
        if (typeof store.setUltimaMensagemEBump === "function") {
          store.setUltimaMensagemEBump(conversaId, msg)
        }
        // O snapshot autorizado reconcilia unread, inclusive fora da aba visível.
        updateDocumentTitleFromChats()
      })
    } else {
      // Só preenche quando vazio — e nunca com a identidade de outro telefone/cliente.
      const rowAtual = getChatByIdFromStore(conversaId, chatStore.chats)
      const identidadeMsgConflita = rowAtual && contactIdentitiesConflict(rowAtual, msgIdentity)
      if ((nomeContato || fotoContato) && !identidadeMsgConflita) {
        chatStore.updateChatContato(conversaId, {
          contato_nome: nomeContato || undefined,
          foto_perfil: fotoContato || undefined
        })
      }
      // Grupos: preencher nome_grupo quando vier na mensagem e o chat ainda não tiver
      const isGroup = isGroupMsg
      if (isGroup && nomeContato && String(nomeContato).trim() && String(nomeContato).toLowerCase() !== "name") {
        const c = getChatByIdFromStore(conversaId, chatStore.chats)
        const nomeGrupoAtual = c?.nome_grupo
        if (!nomeGrupoAtual || !String(nomeGrupoAtual).trim() || String(nomeGrupoAtual).toLowerCase().startsWith("lid:")) {
          chatStore.updateChat({ id: conversaId, nome_grupo: nomeContato.trim(), is_group: true })
        }
      }
    }

    const modoSimplesRowPatch = applyModoSimplesOptimisticFromMessage(conversaId, msg)

    if (typeof chatStore.setUltimaMensagemEBump === "function") {
      chatStore.setUltimaMensagemEBump(conversaId, msg, modoSimplesRowPatch)
    } else {
      chatStore.setUltimaMensagem(conversaId, msg)
      if (modoSimplesRowPatch) chatStore.updateChat({ id: conversaId, ...modoSimplesRowPatch })
      chatStore.bumpChatToTop(conversaId)
    }

    applyRetomadaSeAguardandoPorMensagemRecebida(conversaId, msg)

    const isAberta =
      convStore.selectedId &&
      String(convStore.selectedId) === String(conversaId)

    const notificationDecision = shouldNotifyIncomingMessage({
      msg,
      selectedConversationId: convStore.selectedId,
      currentPathname: typeof window !== "undefined" ? window.location?.pathname : "",
    })
    const chatAtual = getChatByIdFromStore(conversaId)
    const myUserId = getCurrentUserId()
    const canNotifyForThisConversation = canNotifyByConversationOwnership(chatAtual, myUserId)
    if (notificationDecision.notify && canNotifyForThisConversation) {
      const contato = getChatDisplayName(conversaId)
      const avatarUrl =
        chatAtual?.foto_perfil ||
        chatAtual?.foto_grupo ||
        chatAtual?.foto_perfil_contato_cache ||
        msg?.senderPhoto ||
        msg?.photo ||
        null
      const suppressPing = consumeSuppressNovaMensagemSound(conversaId)
      if (!suppressPing) {
        playNotificationSound()
      }
      void (async () => {
        if (await shouldSkipLocalIncomingNotification()) return
        await notifyIncomingDesktopMessage({
          msg,
          contatoNome: contato,
          avatarUrl,
        })
      })().catch(() => {})
    }

    /* ----------------------------------
       🔔 Atualizações de contador/título somente se conversa NÃO aberta
       incUnread só para direcao 'in' (mensagem recebida)
    ---------------------------------- */
    if (!isAberta) {
      // Contagem absoluta do servidor: não incrementa IDs ainda não autorizados,
      // nem soma duas vezes um evento recebido por salas/reconexões diferentes.
      updateDocumentTitleFromChats()
      return
    }

    /* ----------------------------------
       conversa aberta → anexar msg e limpar indicador de digitação
       Ignora quando mensagens_bloqueadas (conversa assumida por outro atendente)
    ---------------------------------- */
    const convAberta = convStore.conversa
    if (convAberta?.mensagens_bloqueadas && String(convAberta?.id) === String(conversaId)) {
      return
    }
    convStore.clearTyping(conversaId)
    convStore.anexarMensagem(msg)
    if (!msg.fromMe && msg.direcao === "in" && !isEmpresaModoSimplesAtivoCliente()) {
      try {
        socket.emit("marcar_conversa_lida", { conversa_id: conversaId })
      } catch (_) {}
    }
  })

  /* ===========================
     🗑️ MENSAGEM EXCLUÍDA (realtime)
  =========================== */
  socket.on("mensagem_excluida", (payload = {}) => {
    const { conversa_id, mensagem_id, ultima_mensagem } = payload
    if (!conversa_id || !mensagem_id) return
    if (shouldIgnoreByCompany(payload)) return

    const chatStore = useChatStore.getState()
    // Só mexe no preview se o backend mandou um: `setUltimaMensagem(id, null)` LIMPA o preview
    // do card. A revogação vinda do webhook da Whapi (mensagem apagada pelo celular do
    // atendente) não recalcula a última mensagem — e não precisa, a linha continua na conversa.
    if (ultima_mensagem) chatStore.setUltimaMensagem(conversa_id, ultima_mensagem)

    const convStore = useConversaStore.getState()
    if (convStore.selectedId && String(convStore.selectedId) === String(conversa_id)) {
      convStore.marcarMensagemApagadaParaTodos(mensagem_id, {
        apagada_em: payload.apagada_em ?? null,
        apagada_por_usuario_id: payload.apagada_por_usuario_id ?? null,
        apagada_por_nome: payload.apagada_por_nome ?? null,
      })
    }
  })

  /* ===========================
     ✏️ MENSAGEM EDITADA (WhatsApp)
     Atualiza texto/legenda pelo id — nunca remove, reordena ou mexe no scroll
  =========================== */
  socket.on("mensagem_editada", (payload = {}) => {
    if (shouldIgnoreByCompany(payload)) return
    const mensagemId = payload.id ?? payload.mensagem_id
    const conversa_id = payload.conversa_id
    if (mensagemId == null || mensagemId === "" || !conversa_id) return

    if (payload.ultima_mensagem) {
      useChatStore.getState().setUltimaMensagem(conversa_id, payload.ultima_mensagem)
    }

    const convStore = useConversaStore.getState()
    if (!convStore.selectedId || String(convStore.selectedId) !== String(conversa_id)) return

    const texto = payload.texto ?? payload.conteudo
    const markEdited = payload.editada === true || payload.editado === true
    const partial = {}
    if (markEdited) {
      partial.editado = true
      partial.editada = true
      partial.editada_em = payload.editada_em ?? null
    }
    if (texto != null) {
      partial.texto = texto
      partial.conteudo = payload.conteudo ?? payload.texto ?? texto
    }
    if (payload.reply_meta && typeof payload.reply_meta === "object") {
      partial.reply_meta = payload.reply_meta
    }
    if (Object.keys(partial).length === 0) return
    convStore.patchMensagem(mensagemId, partial, { conversa_id, preserveOrder: true })
  })

  /* ===========================
     🚫 CLIENTE APAGOU "para todos" (realtime)
     Mantém a mensagem original visível; liga apenas o aviso discreto.
  =========================== */
  socket.on("mensagem_apagada_cliente", (payload = {}) => {
    const { conversa_id, mensagem_id } = payload
    if (!conversa_id || !mensagem_id) return
    if (shouldIgnoreByCompany(payload)) return
    const convStore = useConversaStore.getState()
    if (convStore.selectedId && String(convStore.selectedId) === String(conversa_id)) {
      convStore.marcarMensagemApagadaPeloCliente(mensagem_id, {
        apagada_pelo_cliente_em: payload.apagada_pelo_cliente_em ?? null,
      })
    }
  })

  /* Mensagem ocultada "pra mim" (somente usuário) */
  socket.on("mensagem_oculta", (payload = {}) => {
    const { conversa_id, mensagem_id } = payload
    if (!conversa_id || !mensagem_id) return
    if (shouldIgnoreByCompany(payload)) return
    const convStore = useConversaStore.getState()
    if (convStore.selectedId && String(convStore.selectedId) === String(conversa_id)) {
      convStore.removerMensagem(mensagem_id)
    }
  })

  /* ===========================
     ✅ STATUS DA MENSAGEM (Z-API) — fallback por whatsapp_id
     Sincroniza ticks em tempo real: conversa aberta + lista de chats
     Rajadas: fila 75ms + dedupe por mensagem (ver statusMensagemBatch.js)
  =========================== */
  socket.on("status_mensagem", (payload) => {
    enqueueStatusMensagemEvent(payload, applyStatusMensagemEvent, shouldIgnoreByCompany)
  })

  /* ===========================
     MENSAGENS LIDAS (igual WhatsApp: ao abrir a conversa marca como lida e remove notificação)
  =========================== */
  socket.on("mensagens_lidas", (payload = {}) => {
    const { conversa_id } = payload
    if (!conversa_id) return
    if (shouldIgnoreByCompany(payload)) return
    useChatStore.getState().setUnread(conversa_id, 0)
     // Limpa badges e flags de novas mensagens após o backend marcar como lida
    useChatStore.getState().updateChat({
      id: conversa_id,
      tem_novas_mensagens: false,
      tem_novas_mensagens_em_atendimento: false,
      lida: true,
      unread_count: 0,
    })
    updateDocumentTitleFromChats()
  })

  const alertaSemRespostaDedup = new Map()
  const ALERTA_SEM_RESPOSTA_DEDUP_MS = 8_000

  function shouldSkipDuplicateAlertaSemResposta(payload) {
    const key = `${payload?.conversa_id ?? ""}:${payload?.tipo ?? ""}:${payload?.nivel ?? ""}`
    const now = Date.now()
    const exp = alertaSemRespostaDedup.get(key)
    if (exp != null && now < exp) return true
    alertaSemRespostaDedup.set(key, now + ALERTA_SEM_RESPOSTA_DEDUP_MS)
    return false
  }

  function handleAlertaSemResposta(payload = {}, channel = "direto") {
    if (!payload?.conversa_id) return
    if (shouldIgnoreByCompany(payload)) return

    const myId = getCurrentUserId()
    const atendenteId =
      payload?.atendente_id != null && String(payload.atendente_id).trim() !== ""
        ? String(payload.atendente_id)
        : null
    // Backend emite `alerta_sem_resposta` na sala do atendente e `alerta_sem_resposta_evento` na empresa.
    if (channel === "evento" && atendenteId && myId && atendenteId === myId) return
    if (shouldSkipDuplicateAlertaSemResposta(payload)) return

    const tipo = String(payload.tipo || "")
    const isCritical = payload.nivel === "critico" || tipo === "alerta_critico"
    const isManager = payload.nivel === "gestor" || tipo === "gestor_notificado"
    playNotificationSound()
    useNotificationStore.getState().showToast({
      type: isCritical ? "warning" : "info",
      title: isManager ? "Gestor notificado" : (isCritical ? "Alerta critico" : "Atendimento sem resposta"),
      message: payload.mensagem || "Uma conversa esta aguardando resposta.",
      actionLabel: "Abrir",
      onAction: () => {
        if (typeof window !== "undefined") {
          window.location.href = `/atendimento?conversa=${encodeURIComponent(payload.conversa_id)}`
        }
      },
    })
  }

  socket.on("alerta_sem_resposta", (payload = {}) => handleAlertaSemResposta(payload, "direto"))
  socket.on("alerta_sem_resposta_evento", (payload = {}) => handleAlertaSemResposta(payload, "evento"))

  // Alarme "Aguardar cliente" venceu: card + som para o atendente responsável.
  socket.on("aguardando_cliente_prazo_vencido", (payload = {}) => {
    if (shouldIgnoreByCompany(payload)) return
    if (!payload?.conversa_id) return
    const critico = payload.nivel === "sem_resposta"
    const contato = String(payload.contato || "").trim()
    playNotificationSound()
    useNotificationStore.getState().showToast({
      type: critico ? "warning" : "info",
      title: critico ? "Cliente sem resposta" : "Prazo de espera vencido",
      message: contato
        ? `${contato} não respondeu no prazo definido.`
        : "O cliente não respondeu no prazo definido.",
      actionLabel: "Abrir",
      onAction: () => {
        if (typeof window !== "undefined") {
          window.location.href = `/atendimento?conversa=${encodeURIComponent(payload.conversa_id)}`
        }
      },
    })
  })

  /* ===========================
     Z-API: SYNC DE CONTATOS FINALIZADO (auto)
     Toast apenas no início da sessão (primeira sincronização após conectar)
  =========================== */
  let syncToastJaMostradoNestaSessao = false
  socket.on("zapi_sync_contatos", (payload) => {
    try {
      const p = payload || {}
      if (shouldIgnoreByCompany(p)) return
      const total = p.total_contatos ?? 0
      const criados = p.criados ?? 0
      const atualizados = p.atualizados ?? 0
      if (!p.running && (!syncToastJaMostradoNestaSessao || p.tipo === 'sync_contatos')) {
        syncToastJaMostradoNestaSessao = true
        useNotificationStore.getState().showToast({
          type: p.ok === false ? "error" : "success",
          title: "UltraMSG",
          message: p.ok === false ? (p.error || 'Falha ao sincronizar contatos.') : `Contatos sincronizados: ${total} (${criados} novos, ${atualizados} atualizados).`,
        })
      }
    } catch (_) {}

    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      try {
        window.dispatchEvent(new CustomEvent("zapi_sync_contatos", { detail: payload }))
      } catch (_) {}
    }
  })

  socket.on("whatsapp_sync_mensagens_antigas", (payload) => {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      try {
        window.dispatchEvent(new CustomEvent("whatsapp_sync_mensagens_antigas", { detail: payload }))
      } catch (_) {}
    }
    try {
      useChatStore.getState().requestChatListResync?.()
    } catch (_) {}
    try {
      const convStore = useConversaStore.getState()
      if (convStore.selectedId && typeof convStore.refresh === "function") {
        convStore.refresh({ silent: true })
      }
    } catch (_) {}
  })

  /* ===========================
     STATUS / AÇÕES DE ATENDIMENTO
     conversa_atualizada: merge defensivo na lista; NUNCA refetchar mensagens do chat aberto
     ultima_mensagem_preview: só preview na lista — NUNCA adicionar às mensagens do chat (não tem id)
  =========================== */
  function mergeSetorEAtendenteNoAlvo(alvo, payload) {
    const merged = applySetorPayloadToChatRow(alvo, payload)
    alvo.departamento_id = merged.departamento_id
    alvo.atendente_id = merged.atendente_id
    if ("atendente_nome" in merged) alvo.atendente_nome = merged.atendente_nome
    if ("departamento" in merged) alvo.departamento = merged.departamento
    if ("setor" in merged) alvo.setor = merged.setor
    if ("departamentos" in merged) alvo.departamentos = merged.departamentos
    if ("status_atendimento" in merged) alvo.status_atendimento = merged.status_atendimento
  }

  function handleConversaAtualizada(rawPayload) {
    const payload = unwrapSocketChatPayload(rawPayload)
    const id = payload?.id ?? payload?.conversa_id
    if (!id) return
    if (shouldIgnoreByCompany(payload)) return
    logSocketConversaDebug("conversa_atualizada", payload)
    emitMinhaFilaOptimisticMutation(payload)
    const chatStore = useChatStore.getState()
    const chats = chatStore.chats || []
    const idx = getChatsByIdIndex(chats).indexById.get(String(id)) ?? -1
    let listRowChanged = false
    if (idx < 0 && !isClosedAttendance(payload)) {
      listRowChanged = upsertModoSimplesListRowFromPayload(chatStore, payload, id) || listRowChanged
      if (
        Object.prototype.hasOwnProperty.call(payload, "departamento_id") ||
        (payloadImpactaListaLateral(payload) && shouldBeInMinhaFilaForCurrentUser(payload))
      ) {
        void addChatIfAuthorized(chatStore, id, payload)
      }
    }
    if (idx >= 0) {
      const cur = chats[idx]
      const next = { ...cur }
      const identidadePayload = {
        cliente_id: Object.prototype.hasOwnProperty.call(payload, "cliente_id") ? payload.cliente_id : cur.cliente_id,
        telefone: Object.prototype.hasOwnProperty.call(payload, "telefone") ? payload.telefone : cur.telefone,
      }
      const identidadeTrocou = contactIdentitiesConflict(cur, identidadePayload)
      if (payload.ultima_atividade != null) next.ultima_atividade = payload.ultima_atividade
      if (identidadeTrocou) {
        const nomeTroca = payload.contato_nome || payload.nome_contato_cache || null
        const fotoTroca = payload.foto_perfil || payload.foto_perfil_contato_cache || null
        next.contato_nome = nomeTroca
        next.nome_contato_cache = nomeTroca
        next.cliente_nome = nomeTroca
        next.foto_perfil = fotoTroca
        next.foto_perfil_contato_cache = fotoTroca
        next.cliente = payload.cliente ?? null
        next.clientes = payload.clientes ?? null
      } else {
      if (payload.contato_nome != null && payload.contato_nome !== "") next.contato_nome = payload.contato_nome
      if (payload.nome_contato_cache != null && payload.nome_contato_cache !== "") next.nome_contato_cache = payload.nome_contato_cache
      // Foto: anti-flicker só contra limpar URL válida.
      // B03: se o payload trouxer URL http diferente, atualiza (foto sincronizada).
      const nextFotoPerfil =
        payload.foto_perfil != null && String(payload.foto_perfil).trim().startsWith("http")
          ? String(payload.foto_perfil).trim()
          : null
      const nextFotoCache =
        payload.foto_perfil_contato_cache != null &&
        String(payload.foto_perfil_contato_cache).trim().startsWith("http")
          ? String(payload.foto_perfil_contato_cache).trim()
          : null
      const curFotoPerfil =
        cur.foto_perfil != null && String(cur.foto_perfil).trim().startsWith("http")
          ? String(cur.foto_perfil).trim()
          : null
      const curFotoCache =
        cur.foto_perfil_contato_cache != null &&
        String(cur.foto_perfil_contato_cache).trim().startsWith("http")
          ? String(cur.foto_perfil_contato_cache).trim()
          : null
      if (nextFotoPerfil && nextFotoPerfil !== curFotoPerfil) next.foto_perfil = nextFotoPerfil
      else if (!curFotoPerfil && !curFotoCache) {
        if (payload.foto_perfil != null && payload.foto_perfil !== "") next.foto_perfil = payload.foto_perfil
        if (payload.foto_perfil_contato_cache != null && payload.foto_perfil_contato_cache !== "") {
          next.foto_perfil_contato_cache = payload.foto_perfil_contato_cache
        }
      } else if (nextFotoCache && nextFotoCache !== curFotoCache && !curFotoPerfil) {
        next.foto_perfil_contato_cache = nextFotoCache
      }
      }
      if (payload.status_atendimento != null) next.status_atendimento = payload.status_atendimento
      if ("status_atendimento_real" in payload) next.status_atendimento_real = payload.status_atendimento_real
      if (payload.telefone != null) next.telefone = payload.telefone
      if (payload.cliente_id != null) next.cliente_id = payload.cliente_id
      if (payload.exibir_badge_aberta !== undefined) next.exibir_badge_aberta = !!payload.exibir_badge_aberta
      mergeSetorEAtendenteNoAlvo(next, payload)
      if (payload.ultima_mensagem_preview != null) {
        next.ultima_mensagem_preview = payload.ultima_mensagem_preview
        next.ultima_mensagem = payload.ultima_mensagem_preview
        if (payload.ultima_mensagem_preview?.criado_em) next.ultima_atividade = payload.ultima_mensagem_preview.criado_em
      }
      if (payload.ultima_mensagem != null && !payload.ultima_mensagem?.id) {
        next.ultima_mensagem_preview = payload.ultima_mensagem
        next.ultima_mensagem = payload.ultima_mensagem
        if (payload.ultima_mensagem?.criado_em) next.ultima_atividade = payload.ultima_mensagem.criado_em
      }
      if (payload.tem_novas_mensagens === true) {
        next.tem_novas_mensagens = true
        next.lida = false
      }
      if (payload.tem_novas_mensagens_em_atendimento !== undefined) {
        next.tem_novas_mensagens_em_atendimento = !!payload.tem_novas_mensagens_em_atendimento
      }
      const ausenciaKeys = [
        "finalizacao_motivo",
        "finalizada_automaticamente",
        "finalizada_automaticamente_em",
        "aguardando_cliente_desde",
        "ausencia_mensagem_enviada_em",
        // Assumir/1.ª resposta encerram a espera de campanha: o card deixa de ser "Disparo
        // enviado" já no evento, sem esperar o GET de reconciliação.
        "aguardando_resposta_campanha",
      ]
      for (const k of ausenciaKeys) {
        if (k in payload) next[k] = payload[k]
      }
      if ('modo_simples_aguardando' in payload) next.modo_simples_aguardando = payload.modo_simples_aguardando
      if (payload.atendimento_modo_simples === true) next.atendimento_modo_simples = true
      if ('unread_count' in payload) next.unread_count = payload.unread_count
      if ('lida' in payload) next.lida = payload.lida
      if (payload.tem_novas_mensagens === false) next.tem_novas_mensagens = false
      const prevSt = String(cur?.status_atendimento_real ?? cur?.status_atendimento ?? '').toLowerCase()
      const nextSt = String(payload?.status_atendimento ?? next.status_atendimento ?? '').toLowerCase()
      const mot = String(cur?.finalizacao_motivo ?? '').toLowerCase()
      const reaberturaAusenciaCliente =
        prevSt === 'fechada' &&
        mot === 'ausencia_cliente' &&
        (nextSt === 'aberta' || nextSt === 'em_atendimento')
      if (reaberturaAusenciaCliente) {
        next.ui_hint_reaberto_ausencia_cliente = Date.now()
      }
      listRowChanged = chatStore.updateChat({ id, ...next })
      if (dropChatFromViewerListIfNeeded(chatStore, { ...next, id }, id)) {
        listRowChanged = true
      }
    }
    const convStore = useConversaStore.getState()
    if (String(convStore.selectedId) === String(id)) {
      // Guarda anti-"reabre sozinho" na THREAD aberta: evento GENÉRICO atrasado com status
      // aberto não pode desfazer um encerramento recente (a lista já tem essa proteção via
      // tombstone/ui_status_optimistic_at; este é o equivalente para patchConversa). Reabertura
      // real chega por conversa_reaberta/transferência → patchEverywhere (authoritativeReopen).
      const patchThread = { ...payload, id }
      const curConv = convStore.conversa
      const tombThread = chatStore.chatListHiddenClosed?.[String(id)]
      const closeTombstoneActive = !!tombThread && Number(tombThread.expiresAt || 0) > Date.now()
      if (
        closeTombstoneActive &&
        curConv &&
        String(curConv.id) === String(id) &&
        isClosedAttendance(curConv) &&
        !isClosedAttendance({ ...curConv, ...patchThread })
      ) {
        delete patchThread.status_atendimento
        delete patchThread.status_atendimento_real
        delete patchThread.atendente_id
        delete patchThread.atendente_atribuido_em
        delete patchThread.exibir_badge_aberta
      }
      convStore.patchConversa(patchThread)
    }
    if (payloadImpactaListaLateral(payload)) {
      const cur = chats[idx]
      const prevSt = cur ? String(cur?.status_atendimento_real ?? cur?.status_atendimento ?? '').toLowerCase() : ''
      const nextSt = String(payload?.status_atendimento ?? '').toLowerCase()
      const mot = cur ? String(cur?.finalizacao_motivo ?? '').toLowerCase() : ''
      const skipResyncReaberturaAusencia =
        idx >= 0 &&
        prevSt === 'fechada' &&
        mot === 'ausencia_cliente' &&
        (nextSt === 'aberta' || nextSt === 'em_atendimento')
      if (!skipResyncReaberturaAusencia) {
        const view = getActiveChatListView()
        const decisionRow = idx >= 0 ? { ...chats[idx], ...payload, id } : { ...payload, id }
        const touchesCurrentTab =
          idx >= 0 ||
          view.searchActive === true ||
          shouldInsertChatRowInActiveList(decisionRow, view)
        if (touchesCurrentTab || payloadForcaResyncLista(payload)) {
          requestChatListResyncIfLateralImpact(payload, listRowChanged)
        }
      }
    }
  }

  /** @returns {Promise<boolean>} true se pediu resync da lista (GET /chats via ChatList) */
  async function patchEverywhere(rawPayload, opts = {}) {
    const payload = unwrapSocketChatPayload(rawPayload)
    const rawId = payload?.id ?? payload?.conversa_id
    if (rawId == null || rawId === "") return false
    if (shouldIgnoreByCompany(payload)) return false
    const p = { ...payload, id: rawId }
    if (opts.treatAsClosed === true) {
      if (!p.status_atendimento) p.status_atendimento = "fechada"
      if (!("status_atendimento_real" in p)) p.status_atendimento_real = "fechada"
    }
    logSocketConversaDebug("patch_everywhere", p)
    // patchEverywhere trata os eventos AUTORITATIVOS de movimentação de atendimento
    // (conversa_reaberta / conversa_transferida / conversa_atribuida / conversa_encerrada):
    // aqui a reabertura/transferência é intencional e pode desfazer um encerramento recente.
    emitMinhaFilaOptimisticMutation(p, { authoritativeReopen: true, reabertura: opts.reabertura === true })
    const chatStore = useChatStore.getState()
    const chats = chatStore.chats || []
    const idx = getChatsByIdIndex(chats).indexById.get(String(p.id)) ?? -1
    const closed = isClosedAttendance(p)
    let listRowChanged = false
    if (idx >= 0) {
      // authoritativeStatus: o status do servidor vence o carimbo otimista local (que não expira).
      // Sem isto, o aparelho em que se enviou mensagem/assumiu a conversa ignorava o encerramento
      // feito em outro aparelho e o card ficava "Em atendimento" até o F5.
      listRowChanged = chatStore.updateChat(p, { authoritativeStatus: true })
      if (dropChatFromViewerListIfNeeded(chatStore, { ...(chats[idx] || {}), ...p, id: p.id }, p.id)) {
        listRowChanged = true
      }
    } else if (!closed) {
      try {
        listRowChanged = (await addChatIfAuthorized(chatStore, p.id, p)) === true
      } catch (_) {}
    }
    const convStore = useConversaStore.getState()
    if (String(convStore.selectedId) === String(p.id)) {
      convStore.patchConversa(p)
    }
    if (opts.forceResync !== true && idx < 0 && !listRowChanged) {
      const view = getActiveChatListView()
      const belongs =
        view.searchActive === true || shouldInsertChatRowInActiveList(p, view)
      if (!belongs && !payloadForcaResyncLista(p)) return false
    }
    return requestChatListResyncIfLateralImpact(p, listRowChanged, { force: opts.forceResync === true })
  }

  socket.on("conversa_atualizada", handleConversaAtualizada)
  socket.on("conversa_prefs_atualizada", (payload) => {
    const id = payload?.conversa_id ?? payload?.id
    if (!id) return
    if (shouldIgnoreByCompany(payload)) return
    useChatStore.getState().updateChat({
      id,
      ...(payload?.silenciada !== undefined ? { silenciado: !!payload.silenciada } : {}),
      ...(payload?.fixada !== undefined ? { fixada: !!payload.fixada } : {}),
      ...(payload?.favorita !== undefined ? { favorita: !!payload.favorita } : {}),
      ...(payload?.fixada_em !== undefined ? { fixada_em: payload.fixada_em } : {}),
    })
  })
  socket.on("conversa_apagada", (payload = {}) => {
    handleConversaRemovidaOuMesclada(payload)
  })
  socket.on("conversa_encerrada", (payload) => {
    logSocketConversaDebug("conversa_encerrada", payload)
    void patchEverywhere(payload, { forceResync: true, treatAsClosed: true })
  })
  socket.on(SOCKET_EVENTS.CONVERSA_TRANSFERIDA, (payload) => {
    const myId = getCurrentUserId()
    const suppressFor = payload?.suprimir_som_nova_mensagem_para_usuario_id
    if (myId != null && suppressFor != null && String(suppressFor) === String(myId)) {
      const cid = payload?.id ?? payload?.conversa_id
      markSuppressNovaMensagemSound(cid)
    }
    patchEverywhere(payload, { forceResync: true })
  })
  socket.on("conversa_reaberta", (payload) => {
    logSocketConversaDebug("conversa_reaberta", payload)
    void (async () => {
      await patchEverywhere(payload, { forceResync: true, reabertura: true })
      const p0 = unwrapSocketChatPayload(payload)
      if (shouldIgnoreByCompany(p0)) return
      const id = p0?.id ?? p0?.conversa_id
      const convStore = useConversaStore.getState()
      if (id == null || id === "" || String(convStore.selectedId) !== String(id)) return
      await convStore.carregarAtendimentos?.(id)
    })()
  })
  socket.on(SOCKET_EVENTS.CONVERSA_ATRIBUIDA, async (payload) => {
    const p0 = unwrapSocketChatPayload(payload)
    if (shouldIgnoreByCompany(p0)) return
    const convId = p0?.id ?? p0?.conversa_id
    if (convId != null && convId !== "") {
      const resyncJaPedido = await patchEverywhere({ ...p0, id: convId }, { forceResync: true })
      /* Fallback: merge local noop mas fila/setor/minha_fila ainda exigem GET /chats */
      if (!resyncJaPedido && payloadImpactaListaLateral(p0)) {
        useChatStore.getState().requestChatListResync()
      }
    }
    updateDocumentTitleFromChats()

    const motivo = String(p0?.motivo || "")
    const ui = p0?.ui && typeof p0.ui === "object" ? p0.ui : {}
    const isHandoff =
      motivo === "transferencia_recebida" ||
      ui.variant === "handoff"
    if (!isHandoff) return

    const soundId = ui.soundId || "atendimento-transferido"
    playNotificationSoundById(soundId)

    if (
      Array.isArray(ui.vibratePatternMs) &&
      typeof navigator !== "undefined" &&
      typeof navigator.vibrate === "function"
    ) {
      try {
        navigator.vibrate(ui.vibratePatternMs)
      } catch (_) {}
    }

    let title = ui.titulo
    let body = ui.corpo
    if (body == null || String(body).trim() === "") {
      const prev = p0.cliente_preview
      if (prev && typeof prev === "object") {
        const parts = [prev.nome, prev.telefone].filter(Boolean)
        body = parts.length ? parts.join(" · ") : "Nova conversa atribuída a você."
      } else {
        body = "Nova conversa atribuída a você."
      }
    }
    if (title == null || String(title).trim() === "") {
      const prev = p0.cliente_preview
      title = prev?.nome ? `Atendimento: ${prev.nome}` : "Conversa atribuída a você"
    }

    const toastType = ui.variant === "handoff" ? "handoff" : "info"
    useNotificationStore.getState().showToast({
      type: toastType,
      title,
      message: body,
    })

    const tabHidden = typeof document !== "undefined" && document.visibilityState === "hidden"
    if (tabHidden) {
      if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
        try {
          const tag = ui.tag != null && ui.tag !== "" ? String(ui.tag) : `conversa_atribuida_${convId}`
          const n = new Notification(title, {
            body,
            icon: "/brand/pwa-192.png",
            tag,
          })
          n.onclick = () => window.focus()
          setTimeout(() => n.close(), 5000)
        } catch (_) {}
      }
    }
  })

  /* Sinal do backend: conversa teve atividade (status, transferência, etc.).
     Para mensagem recebida o backend emite com `motivo: 'nova_mensagem'` — e aí NÃO refazemos o
     GET quando a conversa já está na lista (política em ./atualizarConversaPolicy.js).
     NUNCA refetchar mensagens do chat aberto — isso causa "aparecer e sumir".
     Apenas atualizar item na lista quando for outra conversa. */
  const atualizarDebounce = {}
  const atualizarLotes = {}
  // Sinal com GET da mesma conversa ainda em voo (assumir e transferir em sequência): espera e
  // refaz UM GET, partilhado — a resposta em voo pode ser anterior ao sinal (ver a política).
  const buscarCardAtualizado = criarBuscadorDeCardComRefazer((cid) => fetchChatById(cid, { lista: true }))
  socket.on("atualizar_conversa", (rawPayload = {}) => {
    if (shouldIgnoreByCompany(rawPayload)) return
    const { id, removida } = rawPayload
    if (!id) return
    if (removida === true) {
      handleConversaRemovidaOuMesclada(rawPayload)
      return
    }
    logSocketConversaDebug("atualizar_conversa", { id })
    const key = String(id)
    atualizarLotes[key] = acumularAtualizarConversa(atualizarLotes[key] || novoLoteAtualizarConversa(), rawPayload)
    if (atualizarDebounce[key]) clearTimeout(atualizarDebounce[key])
    atualizarDebounce[key] = setTimeout(async () => {
      delete atualizarDebounce[key]
      const lote = atualizarLotes[key] || novoLoteAtualizarConversa()
      delete atualizarLotes[key]
      const chatStore = useChatStore.getState()
      const decisao = decidirAtualizarConversa({
        lote,
        rowNaLista: !!getChatByIdFromStore(id, chatStore.chats),
      })
      if (decisao === "ignorar") return
      if (decisao === "adicionar_se_autorizado") {
        // Conversa fora da lista carregada: precisa do GET (autorizado) para aparecer. O
        // `nova_mensagem` da mesma rajada já pediu o mesmo GET — o deduper partilha a resposta.
        void addChatIfAuthorized(chatStore, id).then((added) => {
          if (added) chatStore.requestChatListResync()
        })
        return
      }
      let needsListResync = false
      try {
        const data = await buscarCardAtualizado(id)
        if (!data) {
          needsListResync = true
          return
        }
        const recebido = data?.conversa ? data.conversa : data
        if (!recebido?.id) {
          needsListResync = true
          return
        }
        const chat = preservarPreviaPendente(recebido, getChatByIdFromStore(id))
        emitMinhaFilaOptimisticMutation(chat, { linhaCompleta: true })
        const latestStore = useChatStore.getState()
        const view = getActiveChatListView()
        const closed = isClosedAttendance(chat)
        const wasInList = !!getChatByIdFromStore(id, latestStore.chats)
        const canInsert = !cardEsperaAMensagem(chat, [rawPayload]) && (!closed || getAdminAtendenteFilterScope(view) != null) && shouldInsertChatRowInActiveList(chat, view)
        if (wasInList) {
          latestStore.updateChat(chat)
          if (dropChatFromViewerListIfNeeded(latestStore, chat, id)) {
            /* setor inacessível ou aba que não comporta o status */
          }
        } else if (canInsert) {
          latestStore.addChat(chat)
        }
        const selectedId = useConversaStore.getState().selectedId
        if (String(id) === String(selectedId)) {
          // Mesma regra da lista: o GET (debounced) pode ter lido o banco ANTES do envio terminar
          // (ex.: assumiu, mas ainda não marcou "aguardando cliente"). A linha do store já passou
          // por applyNewerOptimisticMembershipTo — o cabeçalho usa esse resultado, senão piscava
          // "Em atendimento" entre a previsão otimista e o realtime do envio.
          const linhaStore = wasInList ? getChatByIdFromStore(id, useChatStore.getState().chats) : null
          const otimistaRecente =
            !!linhaStore &&
            Date.now() - Number(linhaStore.ui_status_optimistic_at || 0) < OTIMISTA_STATUS_JANELA_MS
          const linhaEfetiva = otimistaRecente ? preserveNewerOptimisticMembership(chat, linhaStore) : chat
          const meta = { id: chat.id }
          mergeSetorEAtendenteNoAlvo(meta, linhaEfetiva)
          if ("status_atendimento" in linhaEfetiva) meta.status_atendimento = linhaEfetiva.status_atendimento
          if ("status_atendimento_real" in linhaEfetiva) meta.status_atendimento_real = linhaEfetiva.status_atendimento_real
          if ("aguardando_cliente_desde" in linhaEfetiva) meta.aguardando_cliente_desde = linhaEfetiva.aguardando_cliente_desde
          if ("exibir_badge_aberta" in linhaEfetiva) meta.exibir_badge_aberta = linhaEfetiva.exibir_badge_aberta
          if ("modo_simples_aguardando" in chat) meta.modo_simples_aguardando = chat.modo_simples_aguardando
          if (chat.atendimento_modo_simples === true) meta.atendimento_modo_simples = true
          if ("lida" in chat) meta.lida = chat.lida
          if ("unread_count" in chat) meta.unread_count = chat.unread_count
          useConversaStore.getState().patchConversa(meta)
        }
        const belongsNow = !shouldRemoveChatFromViewerList(chat, view)
        /* Não disparar GET /chats só porque a conversa é de outro filtro — isso recarregava a aba e fazia cards piscarem. */
        needsListResync =
          lote.forcaResync ||
          payloadForcaResyncLista(rawPayload) ||
          (!wasInList && canInsert) ||
          (wasInList && !belongsNow)
      } catch (err) {
        const status = Number(err?.response?.status)
        if (status === 403 || status === 404) {
          const latestStore = useChatStore.getState()
          const existing = getChatByIdFromStore(id, latestStore.chats)
          latestStore.removeChat(id)
          latestStore.emitChatListOptimisticMutation({
            id,
            removeFromMinhaFila: true,
            row: existing || { id },
            patch: existing || { id },
          })
          if (String(useConversaStore.getState().selectedId) === String(id)) {
            closeSelectedConversation()
          }
          /* Sem a conversa na lista não há o que reconciliar: antes, cada assumir/transferir de
             uma conversa alheia fazia TODO usuário da empresa recarregar a lista + contadores. */
          needsListResync = deveResyncListaAposAcessoNegado({ rowExistia: !!existing })
        } else {
          needsListResync = true
        }
      }
      if (needsListResync) {
        chatStore.requestChatListResync()
      }
    }, 180)
  })

  /* Nome e foto do contato atualizados pela API UltraMsg (tempo real) — name (nome salvo no celular) tem prioridade sobre pushname */
  socket.on("contato_atualizado", (payload = {}) => {
    const { conversa_id, contato_nome, nome_contato_cache, nome_grupo, foto_perfil, foto_perfil_contato_cache, foto_grupo } = payload
    if (conversa_id == null) return
    if (shouldIgnoreByCompany(payload)) return
    const rowContato = getChatByIdFromStore(conversa_id)
    if (rowContato && contactIdentitiesConflict(rowContato, payload)) return
    const nome = contato_nome ?? nome_contato_cache
    const foto = foto_perfil ?? foto_perfil_contato_cache
    if (nome != null || foto != null || nome_grupo != null || foto_grupo != null) {
      const patch = {
        id: conversa_id,
        contato_nome: nome || undefined,
        nome_contato_cache: nome || undefined,
        foto_perfil: foto || undefined,
        foto_perfil_contato_cache: foto || undefined
      }
      if (nome_grupo != null && String(nome_grupo).trim()) patch.nome_grupo = nome_grupo.trim()
      if (foto_grupo != null && String(foto_grupo).trim().startsWith("http")) patch.foto_grupo = foto_grupo
      useChatStore.getState().updateChat(patch)
    }
    const convStore = useConversaStore.getState()
    if (String(convStore.selectedId) === String(conversa_id) && (nome || foto)) {
      convStore.patchConversa({
        id: conversa_id,
        ...(nome && { contato_nome: nome, cliente_nome: nome, nome_contato_cache: nome }),
        ...(foto && { foto_perfil: foto, foto_perfil_contato_cache: foto })
      })
    }
  })

  bindSocketAwakeListeners()

  return socket
}

export function getSocket() {
  return socket
}

export function disconnectSocket() {
  reconnectRecovery?.stop()
  reconnectRecovery = null
  unreadSnapshotSync?.stop()
  unreadSnapshotSync = null
  unsubscribeUnreadChanges?.()
  unsubscribeUnreadChanges = null
  socket?.offAny?.()
  flushStatusMensagemBatch(applyStatusMensagemEvent)

  try {
    typingExpiryTimers.forEach((id) => clearTimeout(id))
    typingExpiryTimers.clear()
  } catch (_) {}

  try {
    contactPresenceExpiryTimers.forEach((id) => clearTimeout(id))
    contactPresenceExpiryTimers.clear()
  } catch (_) {}

  try {
    suppressDefaultMessageSoundUntil.clear()
  } catch (_) {}

  resetStatusMensagemBatch()

  try {
    socket?.removeAllListeners?.()
  } catch (_) {}

  currentConversationId = null
  // Logout/troca de token: volta ao estado de boot para o banner não piscar "sem ligação" no login.
  try { useConnectionStore.getState().reiniciar() } catch (_) {}
  unbindSocketAwakeListeners()
  socketAwakeListenersBound = false
  try {
    if (socket) socket.disconnect()
  } catch (_) {}
  socket = null
}

export { updateDocumentTitleFromChats, applyDocumentTitle }
export { SOCKET_EVENTS } from "./events"

// Ponte com o boot: `api/http.js` precisa desligar o socket no 401 sem IMPORTAR
// este módulo (ele arrasta o motor de conversas inteiro para o chunk de entrada).
// Ver src/runtime/sessionRuntime.js.
registrarLimpezaDeSessao("socket", () => {
  disconnectSocket()
})
