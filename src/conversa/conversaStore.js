import { create } from "zustand"
import {
  getChatById,
  assumirChat,
  transferirChat,
  encerrarChat,
  reabrirChat,
  listarAtendimentos,
  marcarAguardandoClienteChat,
  marcarAguardandoPagamentoChat,
  retomarAtendimentoChat,
  adicionarAtendenteConversa,
} from "./conversaService"
import { getSocket, leaveConversa, joinConversaIfNeeded } from "../socket/socket"
import { pickHigherStatus } from "../socket/statusMensagemBatch"
import { useChatStore, getChatByIdFromStore } from "../chats/chatsStore"
import { contactIdentitiesConflict } from "../chats/chatContactIdentity"
import { buildPatchAguardandoPagamentoOptimista } from "../utils/pagamentoPrazoFormat"
import { calcularAguardarClientePrazoAteLocal } from "../atendimento/aguardarClientePrazo"
import { getStatusAtendimentoEffective, isGroupConversation } from "../utils/conversaUtils"
import { normalizeMensagemStatusKey } from "../chats/chatListStoreCompare"
import { attachReplyMeta } from "./replyMeta"
import {
  reconcileOptimisticChatListPreview,
  revokeOptimisticBlobFromMessage,
} from "./conversaOptimisticMessage"
import { applyPendingWatchdogToList } from "./pendingMessageWatchdog"
import {
  stableSyntheticMessageKey,
  mapDedupeKey,
  getMessageListReactKey,
  isPendingOutgoingTemp,
  normalizeMsgForStore,
  applyAnexarOneToList,
  finalizeMensagensList,
  putMensagemInDedupeMap,
  sortMensagensChronological,
  preserveLocalMediaFields,
  mergeMsgPreferringTombstone,
  mergeStableSeq,
  pickCanonicalMergedCriadoEm,
  finalizeMergedMessageRow,
  clearStaleOutboundWaitFlags,
  hasRenderableUrl,
  isOutgoingLike,
  stripTempIdWhenPersisted,
  stripPersistedIdIfConflictsWithList,
} from "./conversaOutboundMediaMerge.js"
import { hydrateOutboxBubblesForConversa } from "./offlineOutbox.js"
// Ciclo controlado: mediaOutbox só usa o store DENTRO de funções (nunca no eval do módulo).
import { hydrateMediaOutboxBubblesForConversa } from "./mediaOutbox.js"
// Leitura/áudio offline (IndexedDB) — uso deferido, mesmo padrão dos módulos acima.
import { salvarSnapshotConversa, carregarSnapshotConversa } from "./offlineSnapshots.js"
import { prefetchAudiosDaConversa } from "./offlineAudioCache.js"
import { resolveAudioPlaybackCandidates } from "./utils/conversaViewHelpers.js"
import { prefetchThreadImages } from "./utils/prefetchThreadMedia.js"
import { registrarLimpezaDeSessao, registrarLeitor } from "../runtime/sessionRuntime.js"
import { friendlyApiError } from "../utils/friendlyApiError.js"

export { stableSyntheticMessageKey, mapDedupeKey, getMessageListReactKey, isPendingOutgoingTemp }

const PAGE_LIMIT = 100
/** Mobile: uma tela de bolhas + um pouco de overscan; o resto vem no loadMore. */
const MOBILE_INITIAL_PAGE_LIMIT = 16
const LOAD_ALL_MESSAGES_MAX_PAGES = 200

function mensagemStatusPatchChanges(cur, merged, partial) {
  if (!cur || !merged || !partial) return true
  if (normalizeMensagemStatusKey(cur) !== normalizeMensagemStatusKey(merged)) return true
  if (
    partial.whatsapp_id != null &&
    String(cur?.whatsapp_id ?? "") !== String(merged?.whatsapp_id ?? "")
  ) {
    return true
  }
  const keys = Object.keys(partial)
  if (keys.every((k) => ["status", "status_mensagem", "whatsapp_id"].includes(k))) {
    return false
  }
  for (const k of keys) {
    if (k === "status" || k === "status_mensagem" || k === "whatsapp_id") continue
    if (merged[k] !== cur[k]) return true
  }
  return false
}

function mensagensBelongToConversa(mensagens, conversaId) {
  const cid = String(conversaId)
  const list = mensagens || []
  if (!list.length) return false
  for (const m of list) {
    const mid = m?.conversa_id
    if (mid == null || mid === "") continue
    if (String(mid) !== cid) return false
  }
  return true
}

function stampMensagensConversaId(mensagens, conversaId) {
  if (conversaId == null || !mensagens?.length) return mensagens || []
  let changed = false
  const next = mensagens.map((m) => {
    if (!m || m.conversa_id != null) return m
    changed = true
    return { ...m, conversa_id: conversaId }
  })
  return changed ? next : mensagens
}

function mensagensListIdentityEqual(a, b) {
  if (a === b) return true
  if (!a?.length && !b?.length) return true
  if (!a || !b || a.length !== b.length) return false
  const lastA = a[a.length - 1]
  const lastB = b[b.length - 1]
  if (lastA === lastB) return true
  const idA = lastA?.id ?? lastA?.tempId ?? lastA?.client_temp_id
  const idB = lastB?.id ?? lastB?.tempId ?? lastB?.client_temp_id
  return idA != null && idB != null && String(idA) === String(idB)
}

function canReuseClientStateForConversa(state, normalizedId) {
  if (normalizedId == null) return false
  const nid = String(normalizedId)
  if (state.selectedId == null || String(state.selectedId) !== nid) return false
  if (!state.conversa || state.conversa.id == null || String(state.conversa.id) !== nid) return false
  if (!mensagensBelongToConversa(state.mensagens, normalizedId)) return false
  return true
}

function filterMensagensForConversa(mensagens, conversaId) {
  const cid = String(conversaId)
  return (mensagens || []).filter((m) => {
    const mid = m?.conversa_id
    return mid != null && String(mid) === cid
  })
}

function normalizeConversaId(id) {
  if (id == null || id === "") return null
  if (typeof id === "number" && Number.isFinite(id)) return id
  const s = String(id).trim()
  if (!s) return null
  if (/^\d+$/.test(s)) {
    const n = Number(s)
    if (Number.isSafeInteger(n)) return n
    return s
  }
  return s
}

// entregue_em/lida_em entram aqui porque NÃO afetam a ordenação (que é por criado_em/id):
// fora desta lista, todo ACK com horário marcaria needsSort e reordenaria a thread inteira.
const STATUS_ONLY_PATCH_KEYS = ["status", "status_mensagem", "whatsapp_id", "em_retry", "entregue_em", "lida_em"]

function isStatusOnlyPatch(partial) {
  if (!partial || typeof partial !== "object") return false
  const keys = Object.keys(partial)
  if (keys.length === 0) return false
  return keys.every((k) => STATUS_ONLY_PATCH_KEYS.includes(k))
}

/**
 * Aplica um patch numa lista de mensagens sem set().
 * @returns {{ list: any[], changed: boolean, needsSort: boolean }}
 */
function applyMensagemPatchToList(list, mensagemId, partial, opts, currentConversaId) {
  const empty = { list, changed: false, needsSort: false }
  if (!partial || Object.keys(partial).length === 0) return empty
  const hasIdentifier = (mensagemId != null && mensagemId !== "") || partial?.whatsapp_id || partial?.tempId
  const hasStatus = partial?.status_mensagem != null || partial?.status != null
  if (!hasIdentifier && !hasStatus) return empty

  const optsConversaId = normalizeConversaId(opts?.conversa_id)
  if (optsConversaId != null) {
    if (currentConversaId == null || String(optsConversaId) !== String(currentConversaId)) {
      return empty
    }
  }

  const convId = optsConversaId ?? currentConversaId
  const waId = opts?.whatsapp_id ?? partial?.whatsapp_id
  const indices = new Set()
  list.forEach((m, i) => {
    if (!convId || m.conversa_id == null || String(m.conversa_id) !== String(convId)) return
    if (mensagemId != null && mensagemId !== "" && String(m.id) === String(mensagemId)) indices.add(i)
    else if (waId && String(m.whatsapp_id) === String(waId)) indices.add(i)
    else if (partial?.tempId && String(m.tempId) === String(partial.tempId)) indices.add(i)
  })

  // Identidade exata dentro da conversa. Tempo/proximidade nunca escolhem uma bolha.
  if (indices.size === 0) return empty
  const next = [...list]
  let changed = false
  indices.forEach((i) => {
    const cur = next[i]
    if (cur?.apagada_para_todos) {
      const allow = {}
      if (partial.status != null) allow.status = partial.status
      if (partial.status_mensagem != null) allow.status_mensagem = partial.status_mensagem
      if (Object.keys(allow).length === 0) return
      const merged = preserveLocalMediaFields(cur, { ...cur, ...allow })
      if (!mensagemStatusPatchChanges(cur, merged, allow)) return
      next[i] = merged
      changed = true
      return
    }
    let merged = preserveLocalMediaFields(cur, { ...cur, ...partial })
    if (partial.status != null || partial.status_mensagem != null) {
      // forceStatus: caminhos de ciclo de vida explícito (ex.: reenvio manual erro→sending→
      // pending) aplicam o status informado sem o guard monotônico — senão a bolha ficava
      // presa em "erro" mesmo com o backend tendo aceitado o reenvio.
      if (opts?.forceStatus === true) {
        const forced = partial.status_mensagem ?? partial.status
        merged = { ...merged, status: partial.status ?? forced, status_mensagem: forced }
      } else {
        const higher = pickHigherStatus(
          cur.status_mensagem ?? cur.status,
          partial.status_mensagem ?? partial.status
        )
        if (higher != null) {
          merged = { ...merged, status: higher, status_mensagem: higher }
        }
      }
    }
    merged = clearStaleOutboundWaitFlags(merged)
    if (!mensagemStatusPatchChanges(cur, merged, partial)) return
    next[i] = merged
    changed = true
  })
  if (!changed) return empty
  return {
    list: next,
    changed: true,
    needsSort: opts?.preserveOrder ? false : !isStatusOnlyPatch(partial),
  }
}

const conversaMensagensCache = new Map()
const CONVERSA_MENSAGENS_CACHE_MAX = 48
const CONVERSA_MENSAGENS_CACHE_TTL_MS = 20 * 60 * 1000

/**
 * Ao despejar uma entrada do cache, libera os blob URLs de mídia otimista que ela ainda
 * segura — sem isso, cada foto/áudio/vídeo enviado ficava com o Blob preso na RAM até
 * fechar a aba. Não revoga os da conversa ABERTA (ainda podem estar pintados na thread).
 */
function revokeBlobsFromEvictedCacheEntry(key, entry) {
  let openId = null
  try {
    openId = useConversaStore.getState().selectedId
  } catch {
    openId = null
  }
  if (openId != null && String(openId) === String(key)) return
  const mensagens = entry?.mensagens
  if (!Array.isArray(mensagens)) return
  for (const m of mensagens) revokeOptimisticBlobFromMessage(m)
}

function trimConversaMensagensCache() {
  const now = Date.now()
  for (const [key, entry] of conversaMensagensCache) {
    if (now - (entry.savedAt || 0) > CONVERSA_MENSAGENS_CACHE_TTL_MS) {
      conversaMensagensCache.delete(key)
      revokeBlobsFromEvictedCacheEntry(key, entry)
    }
  }
  while (conversaMensagensCache.size > CONVERSA_MENSAGENS_CACHE_MAX) {
    const oldest = conversaMensagensCache.keys().next().value
    if (oldest == null) break
    const entry = conversaMensagensCache.get(oldest)
    conversaMensagensCache.delete(oldest)
    revokeBlobsFromEvictedCacheEntry(oldest, entry)
  }
}

function readConversaMensagensCache(conversaId) {
  if (conversaId == null) return null
  const key = String(conversaId)
  const entry = conversaMensagensCache.get(key)
  if (!entry) return null
  if (Date.now() - (entry.savedAt || 0) > CONVERSA_MENSAGENS_CACHE_TTL_MS) {
    conversaMensagensCache.delete(key)
    revokeBlobsFromEvictedCacheEntry(key, entry)
    return null
  }
  if (!entry.mensagens?.length) return null
  if (!mensagensBelongToConversa(entry.mensagens, conversaId)) return null
  return entry
}

export function clearConversaSessionCaches() {
  for (const [key, entry] of conversaMensagensCache) {
    revokeBlobsFromEvictedCacheEntry(key, entry)
  }
  conversaMensagensCache.clear()
  MEMORY_USER_CACHE = null
  MEMORY_USER_CACHE_TS = 0
}

function writeConversaMensagensCache(conversaId, snapshot) {
  if (conversaId == null || !snapshot?.mensagens?.length) return
  const mensagens = stampMensagensConversaId(snapshot.mensagens, conversaId)
  if (!mensagensBelongToConversa(mensagens, conversaId)) return
  conversaMensagensCache.set(String(conversaId), {
    mensagens,
    conversa: snapshot.conversa,
    cursor: snapshot.cursor ?? null,
    cursorId: snapshot.cursorId ?? null,
    hasMore: snapshot.hasMore !== false,
    tags: Array.isArray(snapshot.tags) ? snapshot.tags : [],
    savedAt: Date.now(),
  })
  trimConversaMensagensCache()
}

function persistCurrentConversaToCache(state) {
  const cid = state?.selectedId ?? state?.conversa?.id
  if (cid == null || !(state?.mensagens?.length > 0)) return
  writeConversaMensagensCache(cid, {
    mensagens: state.mensagens,
    conversa: state.conversa,
    cursor: state.cursor,
    cursorId: state.cursorId,
    hasMore: state.hasMore,
    tags: state.tags,
  })
}

let carregarConversaGeneration = 0

/** "" para null/undefined/espaços — usado ao decidir se um campo do card está vazio. */
function safeTrim(v) {
  return v != null ? String(v).trim() : ""
}
let carregarConversaAbortController = null
let carregarConversaCompletion = null
let refreshConversaAbortController = null
let historyAbortController = null

function beginHistoryRequest(get, selectedId) {
  const generation = carregarConversaGeneration
  const controller = new AbortController()
  historyAbortController = controller
  return {
    controller,
    isCurrent: () => !controller.signal.aborted &&
      historyAbortController === controller && generation === carregarConversaGeneration &&
      String(get().selectedId) === String(selectedId),
  }
}

function isAbortError(err) {
  if (!err) return false
  if (err.name === "AbortError" || err.name === "CanceledError") return true
  if (err.code === "ERR_CANCELED") return true
  return false
}

function cancelConversationRequests() {
  historyAbortController?.abort()
  historyAbortController = null
  refreshConversaAbortController?.abort()
  refreshConversaAbortController = null
  if (carregarConversaAbortController) {
    try {
      carregarConversaAbortController.abort()
    } catch (_) {}
    carregarConversaAbortController = null
  }
  carregarConversaCompletion?.resolve()
  carregarConversaCompletion = null
}

function isMobileViewport() {
  if (typeof window === "undefined") return false
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 640px)").matches
  )
}

function getInitialMessagesLimit() {
  return isMobileViewport() ? MOBILE_INITIAL_PAGE_LIMIT : PAGE_LIMIT
}

// ⭐ OTIMIZAÇÃO: Cache em memória do usuário para evitar I/O excessivo no localStorage
let MEMORY_USER_CACHE = null
let MEMORY_USER_CACHE_TS = 0
const USER_CACHE_TTL = 10000 // 10 segundos

function getCurrentUserFromStorage() {
  const now = Date.now()
  if (MEMORY_USER_CACHE && (now - MEMORY_USER_CACHE_TS < USER_CACHE_TTL)) {
    return MEMORY_USER_CACHE
  }
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem("zap_erp_auth") : null
    if (!raw) return null
    const parsed = JSON.parse(raw)
    MEMORY_USER_CACHE = parsed?.user ?? null
    MEMORY_USER_CACHE_TS = now
    return MEMORY_USER_CACHE
  } catch {
    return null
  }
}

function isEmpresaModoSimplesAtivoCliente() {
  return getCurrentUserFromStorage()?.atendimento_modo_simples === true
}

function resolveMensagensBloqueadasForViewer(conversaLike, apiSaysBlocked) {
  const me = getCurrentUserFromStorage()?.id
  const aid = conversaLike?.atendente_id
  if (me != null && aid != null && String(aid) === String(me)) return false
  return !!apiSaysBlocked
}

function pickConversaShellFromChatList(normalizedId) {
  try {
    const fromList = getChatByIdFromStore(normalizedId)
    if (fromList) return { ...fromList, id: normalizedId }
  } catch (_) {}
  return { id: normalizedId }
}

function scheduleMicrotaskSafe(fn) {
  if (typeof queueMicrotask === "function") {
    queueMicrotask(fn)
    return
  }
  Promise.resolve().then(fn)
}

function scheduleAfterPaint(fn) {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    scheduleMicrotaskSafe(fn)
    return
  }
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(fn)
  })
}

function shallowObjectChanged(prev, next) {
  if (prev === next) return false
  if (!prev || !next) return true
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)])
  for (const key of keys) {
    if (prev[key] !== next[key]) return true
  }
  return false
}

function debugConversationMessageBoundary(event, payload = {}) {
  if (!import.meta?.env?.DEV) return
  console.debug(`[conversa-boundary] ${event}`, payload)
}

function pickExplicitConversaId(raw) {
  if (!raw || typeof raw !== "object") return null
  const id =
    raw.conversa_id ??
    raw.id_conversa ??
    raw.conversation_id ??
    raw.conversationId ??
    raw.conversa?.id ??
    raw.chat?.id ??
    null
  return normalizeConversaId(id)
}

function normalizeIncomingMessageForCurrentConversation(raw, fallbackConversaId) {
  if (!raw || fallbackConversaId == null) return null
  const normalizedFallbackId = normalizeConversaId(fallbackConversaId)
  if (normalizedFallbackId == null) return null

  const msg = normalizeMsgForStore({ ...raw })
  const incomingConversaId = pickExplicitConversaId(msg)
  if (incomingConversaId == null) return null

  if (String(incomingConversaId) !== String(normalizedFallbackId)) {
    debugConversationMessageBoundary("drop_message_wrong_conversation", {
      opened_conversa_id: normalizedFallbackId,
      message_conversa_id: incomingConversaId,
      atendimento_id: msg?.atendimento_id,
      cliente_id: msg?.cliente_id,
      phone: msg?.phone ?? msg?.telefone ?? msg?.remetente_telefone,
      message_id: msg?.id ?? msg?.mensagem_id ?? msg?.whatsapp_id ?? msg?.tempId,
    })
    return null
  }

  return {
    ...msg,
    conversa_id: incomingConversaId,
  }
}

export const useConversaStore = create((set, get) => {
  const pendingAnexar = []
  let anexarFlushScheduled = false

  // ⭐ CORREÇÃO: Limpa de forma seletiva para não engolir mensagens legítimas do novo chat
  function discardPendingAnexar(oldConversaId) {
    if (oldConversaId == null) {
      pendingAnexar.splice(0)
    } else {
      const cid = String(oldConversaId)
      for (let i = pendingAnexar.length - 1; i >= 0; i--) {
        if (String(pendingAnexar[i]?.conversa_id) === cid) {
          pendingAnexar.splice(i, 1)
        }
      }
    }
    anexarFlushScheduled = false
  }

  function takeAndApplyAnexarBatch() {
    anexarFlushScheduled = false
    const batch = pendingAnexar.splice(0)
    if (!batch.length) return
    set((state) => {
      let list = [...(state.mensagens || [])]
      const before = list.length
      const convFb = state.conversa?.id ?? state.selectedId
      const activeConversaId = normalizeConversaId(convFb)
      
      if (batch.length === 1) {
        const lone = normalizeMsgForStore({ ...batch[0] })
        const cid = normalizeConversaId(lone?.conversa_id)
        if (cid != null && activeConversaId != null && String(cid) !== String(activeConversaId)) {
          debugConversationMessageBoundary("drop_pending_batch_wrong_conversation", {
            opened_conversa_id: activeConversaId,
            message_conversa_id: cid,
            atendimento_id: lone?.atendimento_id,
            cliente_id: lone?.cliente_id,
            phone: lone?.phone ?? lone?.telefone ?? lone?.remetente_telefone,
            message_id: lone?.id ?? lone?.mensagem_id ?? lone?.whatsapp_id ?? lone?.tempId,
          })
          return state
        }
        if (cid && isPendingOutgoingTemp(lone)) {
          const nextList = applyAnexarOneToList(list, cid, lone)
          const appended =
            nextList.length === list.length + 1 &&
            isPendingOutgoingTemp(nextList[nextList.length - 1])
          const mergedInPlace =
            nextList.length === list.length &&
            nextList.some((m) => m?.tempId && String(m.tempId) === String(lone.tempId))
          if (appended || mergedInPlace) {
            return { mensagens: finalizeMensagensList(nextList) }
          }
        }
      }
      for (const raw of batch) {
        const m = normalizeMsgForStore(raw)
        const cid = normalizeConversaId(m?.conversa_id)
        if (!cid) continue
        if (activeConversaId != null && String(cid) !== String(activeConversaId)) {
          debugConversationMessageBoundary("drop_pending_batch_wrong_conversation", {
            opened_conversa_id: activeConversaId,
            message_conversa_id: cid,
            atendimento_id: m?.atendimento_id,
            cliente_id: m?.cliente_id,
            phone: m?.phone ?? m?.telefone ?? m?.remetente_telefone,
            message_id: m?.id ?? m?.mensagem_id ?? m?.whatsapp_id ?? m?.tempId,
          })
          continue
        }
        list = applyAnexarOneToList(list, cid, m)
      }
      const sorted = finalizeMensagensList(list)
      return { mensagens: sorted }
    })
  }

  function scheduleAnexarFlush() {
    if (anexarFlushScheduled) return
    anexarFlushScheduled = true
    scheduleMicrotaskSafe(takeAndApplyAnexarBatch)
  }

  /**
   * Executa uma ação de atendimento (assumir/encerrar/reabrir/aguardar/retomar/transferir)
   * mantendo o histórico visualmente parado.
   *
   * Estas ações trocam elementos que ocupam altura dentro do container de scroll:
   * o banner "atendimento encerrado" (sticky, mas em fluxo — entra/sai no topo da thread)
   * e a linha de aviso do composer ("Assuma esta conversa…" / "Reabra o atendimento…").
   * Como `.wa-messages` usa `overflow-anchor: none`, o browser não compensa a mudança e as
   * mensagens saltam dezenas de px. Aqui capturamos a âncora antes da 1ª mutação e
   * reancoramos ao longo dos frames em que o layout assenta (patch otimista → resposta do
   * servidor → remedição do virtualizer), libertando o auto-scroll no fim.
   */
  async function withMessagesScrollPreserved(run) {
    const preserve = get()._messagesScrollPreserve
    if (typeof preserve?.begin !== "function") return run()

    preserve.begin()

    const restore = () => get()._messagesScrollPreserve?.end?.()
    const release = () => get()._messagesScrollPreserve?.release?.()
    /*
     * Reancorar só no `finally` não chega: o patch otimista pinta o banner/aviso muito antes
     * de o servidor responder, e o salto ficava visível durante toda a viagem à rede. Por
     * isso corremos as reancoragens nos frames a seguir a CADA mutação (otimista e resposta);
     * `end` é idempotente, repetir é barato e cobre a remedição do virtualizer.
     */
    const settle = () => {
      restore()
      if (typeof queueMicrotask === "function") queueMicrotask(restore)
      if (typeof window === "undefined") return
      window.requestAnimationFrame?.(restore)
      window.setTimeout(restore, 0)
      window.setTimeout(restore, 80)
    }

    settle()
    try {
      return await run()
    } finally {
      settle()
      if (typeof window !== "undefined") window.setTimeout(release, 200)
      else release()
    }
  }

  return {
    selectedId: null,
    conversa: null,
    mensagens: [],
    tags: [],
    loading: false,
    loadError: null,
    /**
     * Conversa aberta a partir do cache (sessionStorage/estado em memória) cujo GET de
     * abertura ainda não chegou. A thread fica mascarada até lá (com prazo, no ConversaView):
     * revelar o cache e trocar pela lista do servidor logo depois fazia as bolhas saltarem
     * 36–166px na frente do atendente (17/11/2026, e2e/thread-open-premium.spec.js).
     */
    openRefreshPendingId: null,
    lockedBy: null,
    cursor: null,
    cursorId: null,
    hasMore: true,
    loadingMore: false,
    atendimentos: [],
    atendimentosLoading: false,
    atendimentosLoadedFor: null,
    typing: {},
    /** Presença WhatsApp do contato (Whapi): { [conversaId]: { status, last_seen, updatedAt } } */
    contactPresence: {},
    composerAppendQueue: null,
    _messagesScrollPreserve: { begin: null, end: null, release: null },

    registerMessagesScrollPreserve: (handlers) =>
      set({
        _messagesScrollPreserve: handlers
          ? {
              begin: handlers.begin ?? null,
              end: handlers.end ?? null,
              release: handlers.release ?? null,
            }
          : { begin: null, end: null, release: null },
      }),

    setSelectedId: (id) => {
      if (id == null || id === "") {
        const prevId = get().selectedId
        cancelConversationRequests()
        carregarConversaGeneration += 1
        persistCurrentConversaToCache(get())
        set({
          selectedId: null,
          loading: false,
          loadError: null,
          openRefreshPendingId: null,
          loadingMore: false,
          conversa: null,
          mensagens: [],
          tags: [],
          cursor: null,
          cursorId: null,
          hasMore: true,
        })
        if (prevId) {
          const pid = prevId
          if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => leaveConversa(pid))
          } else {
            leaveConversa(pid)
          }
        }
        return
      }
      if (String(get().selectedId) !== String(id)) {
        cancelConversationRequests()
        carregarConversaGeneration += 1
        set({ selectedId: id, loading: false, openRefreshPendingId: null })
        return
      }
      set({ selectedId: id })
    },

    queueComposerAppend: (text) => {
      const t = String(text || "").trim()
      if (!t) return
      set({ composerAppendQueue: t })
    },

    clearComposerAppendQueue: () => set({ composerAppendQueue: null }),

    setTyping: (conversa_id, payload) => {
      if (!conversa_id) return
      const id = String(conversa_id)
      if (!payload) {
        set((state) => {
          const next = { ...state.typing }
          delete next[id]
          return { typing: next }
        })
        return
      }
      const expiresAt = Date.now() + 5000
      set((state) => ({
        typing: {
          ...state.typing,
          [id]: { ...payload, expiresAt },
        },
      }))
    },

    clearTyping: (conversa_id) => {
      if (!conversa_id) return
      set((state) => {
        const next = { ...state.typing }
        delete next[String(conversa_id)] // ⭐ CORREÇÃO: Remove a chave completamente em vez de setar undefined
        return { typing: next }
      })
    },

    setContactPresence: (conversa_id, payload) => {
      if (!conversa_id) return
      const id = String(conversa_id)
      if (!payload) {
        set((state) => {
          const next = { ...state.contactPresence }
          delete next[id]
          return { contactPresence: next }
        })
        return
      }
      set((state) => ({
        contactPresence: {
          ...state.contactPresence,
          [id]: {
            status: payload.status ?? null,
            last_seen: payload.last_seen ?? payload.lastSeen ?? null,
            entry_id: payload.entry_id ?? payload.entryId ?? null,
            source: payload.source || null,
            updatedAt: Date.now(),
          },
        },
      }))
    },

    clearContactPresence: (conversa_id) => {
      if (!conversa_id) return
      set((state) => {
        const next = { ...state.contactPresence }
        delete next[String(conversa_id)]
        return { contactPresence: next }
      })
    },

    carregarConversa: async (id) => {
      const normalizedId = normalizeConversaId(id)
      if (!normalizedId) return

      const stEarly = get()
      if (
        canReuseClientStateForConversa(stEarly, normalizedId) &&
        !stEarly.loading &&
        !stEarly.loadError
      ) {
        joinConversaIfNeeded(normalizedId)
        const socketEarly = getSocket?.()
        if (socketEarly && !isEmpresaModoSimplesAtivoCliente()) {
          socketEarly.emit("marcar_conversa_lida", { conversa_id: normalizedId })
        }
        if (!isEmpresaModoSimplesAtivoCliente()) {
          useChatStore.getState().clearUnread(normalizedId)
        }
        return
      }

      const cachedEarly = readConversaMensagensCache(normalizedId)

      cancelConversationRequests()
      const generation = ++carregarConversaGeneration
      const abortController = new AbortController()
      carregarConversaAbortController = abortController
      const completion = {}
      completion.promise = new Promise((resolve) => { completion.resolve = resolve })
      carregarConversaCompletion = completion

      const prevId = get().selectedId
      if (prevId && String(prevId) !== String(normalizedId)) {
        persistCurrentConversaToCache(get())
        leaveConversa(prevId)
      }
      joinConversaIfNeeded(normalizedId)

      discardPendingAnexar(prevId) // ⭐ Passando prevId seguro

      const st0 = get()
      const reuseClient = canReuseClientStateForConversa(st0, normalizedId)
      const hasCached = !reuseClient && cachedEarly?.mensagens?.length > 0
      const conversaShell = pickConversaShellFromChatList(normalizedId)
      const conversaShellWithId = { ...conversaShell, id: normalizedId }
      const mensagensSnapshotParaMerge = reuseClient
        ? [...(st0.mensagens || [])]
        : hasCached
          ? [...cachedEarly.mensagens]
          : []

      set({
        loading: reuseClient || hasCached ? false : true,
        loadingMore: false,
        selectedId: normalizedId,
        loadError: null,
        openRefreshPendingId: reuseClient || hasCached ? normalizedId : null,
        conversa: reuseClient
          ? st0.conversa
          : hasCached && cachedEarly.conversa
            ? { ...cachedEarly.conversa, id: normalizedId }
            : conversaShellWithId,
        mensagens: reuseClient ? st0.mensagens : hasCached ? cachedEarly.mensagens : [],
        cursor: reuseClient || hasCached ? (reuseClient ? st0.cursor : cachedEarly.cursor) : null,
        cursorId: reuseClient || hasCached ? (reuseClient ? st0.cursorId : cachedEarly.cursorId) : null,
        hasMore: reuseClient || hasCached ? (reuseClient ? st0.hasMore : cachedEarly.hasMore) : true,
        tags: reuseClient ? st0.tags : hasCached ? cachedEarly.tags || [] : [],
        lockedBy: null,
        atendimentos: [],
        atendimentosLoading: false,
        atendimentosLoadedFor: null,
      })

      /*
       * Lida já no clique (26/11/2026): o badge, o negrito da linha e o "(16)" do título da aba
       * só sumiam quando o GET respondia (~1,3s com latência de produção). Mesmo par do caminho
       * de reaproveitamento acima; o emit marca no servidor JÁ, para o snapshot de não lidas
       * (~1s) não ressuscitar o badge. As chamadas depois do GET continuam (idempotentes).
       */
      if (!isEmpresaModoSimplesAtivoCliente()) {
        try {
          getSocket?.()?.emit("marcar_conversa_lida", { conversa_id: normalizedId })
        } catch {
          /* socket indisponível: o GET marca como lida */
        }
        useChatStore.getState().clearUnread(normalizedId)
      }

      try {
        const data = await getChatById(normalizedId, {
          limit: getInitialMessagesLimit(),
          signal: abortController.signal,
        })

        if (generation !== carregarConversaGeneration) return
        if (String(get().selectedId) !== String(normalizedId)) return

        let conversa = data?.conversa ? data.conversa : (data ?? null)
        if (!conversa || conversa.id == null) {
          conversa = {
            ...conversaShellWithId,
            ...(conversa && typeof conversa === "object" ? conversa : {}),
            id: normalizedId,
          }
        }
        let apiMensagens = data?.mensagens ?? conversa?.mensagens ?? []
        const tags = data?.tags ?? conversa?.tags ?? []

        const rawBlockedCarregar = data?.mensagens_bloqueadas ?? conversa?.mensagens_bloqueadas ?? false
        const atendente_nome = data?.atendente_nome ?? conversa?.atendente_nome ?? null
        if (conversa) {
          conversa = { ...conversa, atendente_nome }
        }

        const nextCursor = data?.next_cursor ?? conversa?.next_cursor ?? null
        const nextCursorIdRaw = data?.next_cursor_id ?? conversa?.next_cursor_id
        const nextCursorId =
          nextCursorIdRaw !== undefined && nextCursorIdRaw !== null && String(nextCursorIdRaw).trim() !== ""
            ? Number(nextCursorIdRaw)
            : null

        if (Array.isArray(apiMensagens)) {
          const byKey = new Map()
          apiMensagens.forEach((raw, idx) => {
            if (!raw) return
            const rawConversaId = pickExplicitConversaId(raw)
            if (rawConversaId == null || String(rawConversaId) !== String(normalizedId)) {
              debugConversationMessageBoundary("drop_api_message_wrong_conversation", {
                opened_conversa_id: normalizedId,
                message_conversa_id: rawConversaId,
                atendimento_id: raw?.atendimento_id,
                cliente_id: raw?.cliente_id,
                phone: raw?.phone ?? raw?.telefone ?? raw?.remetente_telefone,
                message_id: raw?.id ?? raw?.mensagem_id ?? raw?.whatsapp_id,
              })
              return
            }
            const copy = normalizeMsgForStore({ ...raw, conversa_id: rawConversaId })
            const k = mapDedupeKey(copy, normalizedId)
            const prev = byKey.get(k)
            const cand = prev ? { ...prev, ...copy } : copy
            let merged = preserveLocalMediaFields(prev, mergeMsgPreferringTombstone(prev, cand))
            merged._stableInsertSeq = mergeStableSeq(prev || null, copy, idx + 1)
            byKey.set(k, merged)
          })
          apiMensagens = sortMensagensChronological(Array.from(byKey.values()))
        } else {
          apiMensagens = []
        }

        try {
          const fromList = getChatByIdFromStore(normalizedId)
          if (fromList && !contactIdentitiesConflict(conversa, fromList)) {
            const merged = { ...conversa }
            if (!merged.contato_nome && fromList.contato_nome) merged.contato_nome = fromList.contato_nome
            if (!merged.contato_nome && fromList.nome_contato_cache) merged.contato_nome = fromList.nome_contato_cache
            if (!merged.contato_nome && fromList.cliente?.nome) merged.contato_nome = fromList.cliente.nome
            if (!merged.cliente_nome && (fromList.contato_nome || fromList.nome || fromList.nome_contato_cache)) {
              merged.cliente_nome = fromList.contato_nome || fromList.nome || fromList.nome_contato_cache
            }
            if (!merged.foto_perfil && fromList.foto_perfil) merged.foto_perfil = fromList.foto_perfil
            if (!merged.foto_perfil && fromList.foto_perfil_contato_cache) merged.foto_perfil = fromList.foto_perfil_contato_cache
            if (!merged.nome_grupo && fromList.nome_grupo) merged.nome_grupo = fromList.nome_grupo
            if (!merged.cliente && fromList.cliente) merged.cliente = fromList.cliente
            if (fromList.atendimento_modo_simples === true) merged.atendimento_modo_simples = true
            if (fromList.modo_simples_aguardando != null && merged.modo_simples_aguardando == null) {
              merged.modo_simples_aguardando = fromList.modo_simples_aguardando
            }
            if (fromList.ultima_mensagem_preview && !merged.ultima_mensagem_preview) {
              merged.ultima_mensagem_preview = fromList.ultima_mensagem_preview
            }
            if (fromList.unread_count != null && merged.unread_count == null) {
              merged.unread_count = fromList.unread_count
            }
            if (fromList.lida != null && merged.lida == null) merged.lida = fromList.lida
            if (fromList.tem_novas_mensagens != null && merged.tem_novas_mensagens == null) {
              merged.tem_novas_mensagens = fromList.tem_novas_mensagens
            }
            conversa = merged
          }
        } catch (_) {}

        if (conversa) {
          conversa = {
            ...conversa,
            mensagens_bloqueadas: resolveMensagensBloqueadasForViewer(conversa, rawBlockedCarregar),
          }
        }

        takeAndApplyAnexarBatch()
        const currentClientMessages = get().mensagens || []
        const clientSnapshotBase =
          mensagensSnapshotParaMerge.length === 0
            ? currentClientMessages
            : mensagensListIdentityEqual(mensagensSnapshotParaMerge, currentClientMessages)
              ? currentClientMessages
              : get()._mergeMensagensFromApi(mensagensSnapshotParaMerge, currentClientMessages, normalizedId)
        const clientSnapshot = filterMensagensForConversa(clientSnapshotBase, normalizedId)
        const blockedViewer = !!conversa?.mensagens_bloqueadas
        let mensagens = blockedViewer ? [] : get()._mergeMensagensFromApi(clientSnapshot, apiMensagens, normalizedId)
        // Mensagens enviadas offline vivem no localStorage ate o backend confirmar.
        // Sem isto, F5/troca de conversa apaga a bolha porque nao ha linha no banco.
        if (!blockedViewer) {
          mensagens = hydrateOutboxBubblesForConversa(normalizedId, mensagens)
          mensagens = hydrateMediaOutboxBubblesForConversa(normalizedId, mensagens)
        }
        mensagens = filterMensagensForConversa(attachReplyMeta(normalizedId, mensagens), normalizedId)

        if (generation !== carregarConversaGeneration) return
        if (String(get().selectedId) !== String(normalizedId)) return

        const nextState = {
          conversa: conversa ? { ...conversa, id: normalizedId } : conversaShellWithId,
          mensagens,
          tags: Array.isArray(tags) ? tags : [],
          loading: false,
          loadError: null,
          openRefreshPendingId: null,
          cursor: nextCursor,
          cursorId: Number.isFinite(nextCursorId) ? nextCursorId : null,
          hasMore: !!nextCursor,
        }
        set(nextState)
        writeConversaMensagensCache(normalizedId, nextState)
        // Aquece o cache das imagens recentes em background para elas já aparecerem carregadas
        // quando as bolhas montarem (não bloqueia render/scroll; best-effort).
        prefetchThreadImages(mensagens)
        // Leitura/áudio OFFLINE: snapshot (IndexedDB, debounced) + download completo dos áudios
        // recentes em baixa prioridade. Fire-and-forget — nunca bloqueia render/scroll.
        salvarSnapshotConversa(normalizedId, { conversa: nextState.conversa, mensagens })
        prefetchAudiosDaConversa(mensagens, (m) => resolveAudioPlaybackCandidates(m)[0] || null)

        const socket = getSocket?.()
        if (socket && !isEmpresaModoSimplesAtivoCliente()) {
          joinConversaIfNeeded(normalizedId)
          socket.emit("marcar_conversa_lida", { conversa_id: normalizedId })
        } else if (socket) {
          joinConversaIfNeeded(normalizedId)
        }
        if (!isEmpresaModoSimplesAtivoCliente()) {
          useChatStore.getState().clearUnread(normalizedId)
        }
        const chatListPatch =
          conversa?.status_atendimento != null ||
          conversa?.status_atendimento_real != null ||
          conversa?.aguardando_cliente_desde !== undefined ||
          conversa?.exibir_badge_aberta !== undefined
            ? {
                id: normalizedId,
                status_atendimento: conversa?.status_atendimento,
                status_atendimento_real: conversa?.status_atendimento_real,
                aguardando_cliente_desde: conversa?.aguardando_cliente_desde,
                exibir_badge_aberta: conversa?.exibir_badge_aberta,
              }
            : null
        if (chatListPatch) {
          scheduleAfterPaint(() => {
            if (generation !== carregarConversaGeneration) return
            if (String(get().selectedId) !== String(normalizedId)) return
            useChatStore.getState().updateChat(chatListPatch)
          })
        }

        /*
         * Nome e foto do detalhe também voltam para o card.
         *
         * O cabeçalho lê o detalhe; o card lê a row da lista. A row pode ter sido
         * carregada ANTES de o contato ser sincronizado — é o próprio GET de abertura que
         * dispara o enriquecimento no backend. Resultado visível: cabeçalho com a foto e
         * card nas iniciais, lado a lado, na mesma tela.
         *
         * Só PREENCHE o que está vazio (`updateChatContato` / o ramo de grupo do
         * `updateChat`): nunca troca um nome ou uma foto que o card já tem por outro —
         * essa é a regra do doc 07 ("não limpar URL http válida da mesma pessoa"), e é
         * `contato_atualizado` quem corrige foto trocada, não este caminho.
         *
         * `contactIdentitiesConflict` barra o caso em que o detalhe é de OUTRA pessoa
         * (conversa unificada, LID remapeado): aí herdar nome/foto poria a cara de um
         * cliente no card de outro.
         */
        scheduleAfterPaint(() => {
          if (generation !== carregarConversaGeneration) return
          if (String(get().selectedId) !== String(normalizedId)) return
          const chatStore = useChatStore.getState()
          const row = getChatByIdFromStore(normalizedId, chatStore.chats)
          if (!row || !conversa) return
          if (contactIdentitiesConflict(row, conversa)) return

          if (isGroupConversation(conversa)) {
            const nomeGrupo = safeTrim(conversa?.nome_grupo)
            const fotoGrupo = safeTrim(conversa?.foto_grupo)
            const patch = { id: normalizedId }
            if (nomeGrupo && !safeTrim(row?.nome_grupo)) patch.nome_grupo = nomeGrupo
            if (fotoGrupo && !safeTrim(row?.foto_grupo)) patch.foto_grupo = fotoGrupo
            if (Object.keys(patch).length > 1) chatStore.updateChat(patch)
            return
          }

          const nome = safeTrim(conversa?.contato_nome) || safeTrim(conversa?.nome_contato_cache)
          const foto =
            safeTrim(conversa?.foto_perfil) ||
            safeTrim(conversa?.foto_perfil_contato_cache) ||
            safeTrim(conversa?.cliente?.foto_perfil) ||
            safeTrim(conversa?.clientes?.foto_perfil)
          if (!nome && !foto) return
          chatStore.updateChatContato(normalizedId, {
            contato_nome: nome || undefined,
            foto_perfil: foto || undefined,
          })
        })

        // Não disparar refresh() extra: o GET de abertura já trouxe o recorte.
        // Mensagens que chegarem no meio do load entram pelo socket (join_conversa).
      } catch (err) {
        if (isAbortError(err)) return
        if (generation !== carregarConversaGeneration) return
        if (String(get().selectedId) !== String(normalizedId)) return
        const status = Number(err?.response?.status)
        // Nunca o texto cru do axios ("Network Error", "timeout of …ms exceeded") — A3-02.
        const apiMsg = friendlyApiError(err, "Não foi possível carregar a conversa. Tente de novo.")
        const msg =
          status === 404
            ? "Conversa não encontrada. Ela pode ter sido unificada com outro contato — volte à lista e abra novamente."
            : apiMsg
        console.error("Erro ao carregar conversa:", err)
        if (status === 404 || status === 403) {
          try {
            useChatStore.getState().removeChat?.(normalizedId)
            useChatStore.getState().requestChatListResync?.({ force: true })
          } catch (_) {}
        }
        if (status === 403) {
          get().setSelectedId(null)
          return
        }
        // OFFLINE: falha SEM resposta HTTP (rede caída / backend inacessível) cai para o
        // snapshot salvo — o atendente continua lendo o que já tinha carregado. Qualquer
        // erro COM resposta (4xx/5xx) mantém o comportamento atual. Ao reconectar, o
        // reconnectRecovery/refresh refaz o GET e o merge por id reconcilia sem duplicar.
        if (!err?.response && conversaShellWithId?.mensagens_bloqueadas !== true) {
          try {
            const snap = await carregarSnapshotConversa(normalizedId)
            if (generation !== carregarConversaGeneration) return
            if (String(get().selectedId) !== String(normalizedId)) return
            if (snap?.mensagens?.length) {
              let mensagensSnap = snap.mensagens.map((m) => normalizeMsgForStore({ ...m }))
              mensagensSnap = filterMensagensForConversa(mensagensSnap, normalizedId)
              mensagensSnap = hydrateOutboxBubblesForConversa(normalizedId, mensagensSnap)
              mensagensSnap = hydrateMediaOutboxBubblesForConversa(normalizedId, mensagensSnap)
              mensagensSnap = sortMensagensChronological(mensagensSnap)
              set({
                conversa: { ...(snap.conversa || {}), ...conversaShellWithId, id: normalizedId, _snapshot_offline: true },
                mensagens: mensagensSnap,
                tags: [],
                loading: false,
                loadError: null,
                cursor: null,
                cursorId: null,
                hasMore: false,
              })
              return
            }
          } catch (_) { /* sem snapshot: segue para o erro padrão */ }
        }
        set({ loading: false, loadError: msg, conversa: conversaShellWithId })
      } finally {
        completion.resolve()
        if (carregarConversaCompletion === completion) carregarConversaCompletion = null
        if (carregarConversaAbortController === abortController) {
          carregarConversaAbortController = null
        }
        if (generation !== carregarConversaGeneration) return
        if (String(get().selectedId ?? "") !== String(normalizedId)) return
        if (get().openRefreshPendingId != null) set({ openRefreshPendingId: null })
        if (get().loading) {
          set({
            loading: false,
            conversa: get().conversa || conversaShellWithId,
          })
        }
      }
    },

    _mergeMensagensFromApi: (existing, fromApi, conversaId) => {
      if (!Array.isArray(fromApi)) fromApi = []
      existing = filterMensagensForConversa(existing, conversaId)
      const map = new Map()
      let batchOrd = 0
      const put = (raw) => {
        if (!raw) return
        const rawConversaId = pickExplicitConversaId(raw)
        if (rawConversaId == null || String(rawConversaId) !== String(conversaId)) {
          debugConversationMessageBoundary("drop_merge_message_wrong_conversation", {
            opened_conversa_id: conversaId,
            message_conversa_id: rawConversaId,
            atendimento_id: raw?.atendimento_id,
            cliente_id: raw?.cliente_id,
            phone: raw?.phone ?? raw?.telefone ?? raw?.remetente_telefone,
            message_id: raw?.id ?? raw?.mensagem_id ?? raw?.whatsapp_id ?? raw?.tempId,
          })
          return
        }
        const ord = ++batchOrd
        putMensagemInDedupeMap(map, { ...raw, conversa_id: rawConversaId }, conversaId, ord)
      }
      existing.forEach(put)
      fromApi.forEach(put)
      return finalizeMensagensList(Array.from(map.values()))
    },

    refresh: async (opts = {}) => {
      const id = get().selectedId
      if (!id) return

      const generation = carregarConversaGeneration
      refreshConversaAbortController?.abort()
      const abortController = new AbortController()
      refreshConversaAbortController = abortController
      const isCurrent = () =>
        !abortController.signal.aborted &&
        refreshConversaAbortController === abortController &&
        generation === carregarConversaGeneration &&
        String(get().selectedId) === String(id)
      const silent = opts?.silent === true

      try {
        // A abertura conclui seus cursores/locks antes de um refresh mais recente.
        // A identidade do controller também ordena refreshes na mesma geração.
        if (carregarConversaCompletion) await carregarConversaCompletion.promise
        if (!isCurrent()) return
        if (!silent) set({ loading: true })
        const data = await getChatById(id, { limit: PAGE_LIMIT, signal: abortController.signal })
        if (!isCurrent()) return

        let conversa = data?.conversa ? data.conversa : (data ?? null)
        const apiMensagens = data?.mensagens ?? conversa?.mensagens ?? []
        const tags = data?.tags ?? conversa?.tags ?? []

        const rawBlockedRefresh = data?.mensagens_bloqueadas ?? conversa?.mensagens_bloqueadas ?? false
        const atendente_nome = data?.atendente_nome ?? conversa?.atendente_nome ?? null
        let mensagens_bloqueadas = false
        if (conversa) {
          mensagens_bloqueadas = resolveMensagensBloqueadasForViewer(
            { ...conversa, atendente_nome },
            rawBlockedRefresh
          )
          conversa = { ...conversa, mensagens_bloqueadas, atendente_nome }
        }

        const nextCursor = data?.next_cursor ?? conversa?.next_cursor ?? null
        const nextCursorIdRaw = data?.next_cursor_id ?? conversa?.next_cursor_id
        const nextCursorId =
          nextCursorIdRaw !== undefined && nextCursorIdRaw !== null && String(nextCursorIdRaw).trim() !== ""
            ? Number(nextCursorIdRaw)
            : null

        let merged = conversa
        try {
          const current = get().conversa
          const fromList = getChatByIdFromStore(id)
          const currentOk = current && String(current.id) === String(id) && !contactIdentitiesConflict(conversa, current)
          const listOk = fromList && !contactIdentitiesConflict(conversa || { id }, fromList)
          const sources = [conversa, currentOk ? current : null, listOk ? fromList : null].filter(Boolean)
          if (sources.length > 1) {
            merged = { ...conversa }
            const pick = (f) => {
              for (const s of sources) {
                const v = s?.[f] ?? s?.cliente?.[f === "telefone_exibivel" ? "telefone" : f]
                if (v != null && String(v).trim() !== "") return v
              }
              return null
            }
            if (!merged.contato_nome) merged.contato_nome = pick("contato_nome") ?? fromList?.nome_contato_cache ?? fromList?.cliente?.nome
            if (!merged.cliente_nome) merged.cliente_nome = pick("cliente_nome") ?? pick("contato_nome")
            if (!merged.telefone && !merged.telefone_exibivel) merged.telefone_exibivel = pick("telefone_exibivel") ?? pick("telefone") ?? pick("cliente_telefone")
            if (!merged.telefone_exibivel && merged.telefone) merged.telefone_exibivel = merged.telefone
            if (!merged.foto_perfil) merged.foto_perfil = pick("foto_perfil") ?? fromList?.foto_perfil_contato_cache
            if (!merged.nome_grupo) merged.nome_grupo = pick("nome_grupo")
            if (!merged.cliente) merged.cliente = fromList?.cliente
          }
        } catch (_) {}

        takeAndApplyAnexarBatch()
        set((state) => {
          if (!isCurrent()) return state
          const existing = state.mensagens || []
          let mensagens = mensagens_bloqueadas ? [] : get()._mergeMensagensFromApi(existing, apiMensagens, id)
          // Fila offline sobrevive ao F5/refresh: reinstala bolhas que ainda nao tem linha no banco.
          if (!mensagens_bloqueadas) {
            mensagens = hydrateOutboxBubblesForConversa(id, mensagens)
            mensagens = hydrateMediaOutboxBubblesForConversa(id, mensagens)
          }
          mensagens = attachReplyMeta(id, mensagens)
          // Refresh relê apenas a página recente; não pode recuar o cursor do
          // histórico já percorrido, inclusive quando uma paginação terminou durante o GET.
          const currentTime = Date.parse(state.cursor)
          const nextTime = Date.parse(nextCursor)
          // _snapshot_offline: o estado veio do fallback OFFLINE (cursor null/hasMore false
          // artificiais) — o primeiro refresh pós-reconexão deve ADOTAR o cursor do servidor,
          // senão "carregar mensagens antigas" ficava morto até reabrir a conversa.
          const veioDeSnapshotOffline = state.conversa?._snapshot_offline === true
          const preserveCursor = !mensagens_bloqueadas && !veioDeSnapshotOffline && existing.length > 0 && (
            (!state.hasMore && !state.cursor) ||
            (state.cursor && nextCursor && (currentTime < nextTime ||
              (currentTime === nextTime && Number(state.cursorId) <= Number(nextCursorId))))
          )
          return {
            conversa: merged,
            mensagens,
            tags,
            loading: false,
            cursor: preserveCursor ? state.cursor : nextCursor,
            cursorId: preserveCursor ? state.cursorId : (Number.isFinite(nextCursorId) ? nextCursorId : null),
            hasMore: preserveCursor ? state.hasMore : !!nextCursor,
          }
        })

        if (!isCurrent()) return
        // Snapshot offline também no refresh (mensagens novas da sessão ficam legíveis offline);
        // debounced e best-effort — nunca afeta o fluxo online.
        if (!mensagens_bloqueadas) {
          const stAtual = get()
          salvarSnapshotConversa(id, { conversa: stAtual.conversa, mensagens: stAtual.mensagens })
          prefetchAudiosDaConversa(stAtual.mensagens, (m) => resolveAudioPlaybackCandidates(m)[0] || null)
        }
        if (
          merged?.status_atendimento != null ||
          merged?.status_atendimento_real != null ||
          merged?.aguardando_cliente_desde !== undefined ||
          merged?.exibir_badge_aberta !== undefined ||
          merged?.modo_simples_aguardando !== undefined ||
          merged?.atendimento_modo_simples === true ||
          merged?.lida !== undefined ||
          merged?.unread_count !== undefined
        ) {
          useChatStore.getState().updateChat({
            id,
            status_atendimento: merged?.status_atendimento,
            status_atendimento_real: merged?.status_atendimento_real,
            aguardando_cliente_desde: merged?.aguardando_cliente_desde,
            exibir_badge_aberta: merged?.exibir_badge_aberta,
            ...(merged?.modo_simples_aguardando !== undefined
              ? { modo_simples_aguardando: merged.modo_simples_aguardando }
              : {}),
            ...(merged?.atendimento_modo_simples === true
              ? { atendimento_modo_simples: true }
              : {}),
            ...(merged?.lida !== undefined ? { lida: merged.lida } : {}),
            ...(merged?.unread_count !== undefined ? { unread_count: merged.unread_count } : {}),
          })
        }
      } catch (err) {
        if (!isCurrent()) return
        const status = Number(err?.response?.status)
        if (status === 403 || status === 404) {
          try {
            useChatStore.getState().removeChat?.(id)
            useChatStore.getState().requestChatListResync?.({ force: true })
          } catch (_) {}
          get().setSelectedId(null)
          return
        }
        if (!isAbortError(err)) console.error("Erro ao atualizar conversa:", err)
      } finally {
        if (isCurrent()) {
          refreshConversaAbortController = null
          set({ loading: false })
        }
      }
    },

    loadMore: async () => {
      const { selectedId, cursor, cursorId, hasMore, loadingMore, conversa } = get()
      if (!selectedId || !hasMore || !cursor || loadingMore || get().loading) return
      if (conversa?.mensagens_bloqueadas) return

      const { controller, isCurrent } = beginHistoryRequest(get, selectedId)
      set({ loadingMore: true })

      try {
        const data = await getChatById(selectedId, {
          cursor,
          cursorId,
          limit: PAGE_LIMIT,
          signal: controller.signal,
        })

        if (!isCurrent()) return

        const conversa = data?.conversa ? data.conversa : (data ?? null)
        const mais = data?.mensagens ?? conversa?.mensagens ?? []

        const nextCursor = data?.next_cursor ?? conversa?.next_cursor ?? null
        const nextCursorIdRaw = data?.next_cursor_id ?? conversa?.next_cursor_id
        const nextCursorId =
          nextCursorIdRaw !== undefined && nextCursorIdRaw !== null && String(nextCursorIdRaw).trim() !== ""
            ? Number(nextCursorIdRaw)
            : null

        set((state) => {
          if (!isCurrent()) return state
          const merged = get()._mergeMensagensFromApi(mais || [], state.mensagens || [], selectedId)
          return {
            mensagens: attachReplyMeta(selectedId, merged),
            cursor: nextCursor,
            cursorId: Number.isFinite(nextCursorId) ? nextCursorId : null,
            hasMore: !!nextCursor,
            loadingMore: false,
          }
        })
      } catch (e) {
        if (isCurrent() && !isAbortError(e)) console.error("Erro loadMore:", e)
      } finally {
        if (isCurrent()) {
          historyAbortController = null
          set({ loadingMore: false })
        }
      }
    },

    loadAllMessages: async () => {
      const initial = get()
      const selectedId = initial.selectedId
      if (!selectedId || initial.loading || initial.loadingMore || initial.conversa?.mensagens_bloqueadas) {
        return { ok: true, pagesLoaded: 0, messagesAdded: 0 }
      }

      const beforeCount = Array.isArray(initial.mensagens) ? initial.mensagens.length : 0
      let cursor = initial.cursor
      let cursorId = initial.cursorId
      let hasMore = initial.hasMore
      let pagesLoaded = 0
      const seenCursors = new Set()

      if (!hasMore || !cursor) {
        return { ok: true, pagesLoaded: 0, messagesAdded: 0 }
      }

      const { controller, isCurrent } = beginHistoryRequest(get, selectedId)
      set({ loadingMore: true })

      try {
        while (hasMore && cursor && pagesLoaded < LOAD_ALL_MESSAGES_MAX_PAGES) {
          if (!isCurrent()) {
            return { ok: false, aborted: true, pagesLoaded, messagesAdded: 0 }
          }

          const cursorKey = `${cursor}::${cursorId ?? ""}`
          if (seenCursors.has(cursorKey)) break
          seenCursors.add(cursorKey)

          const data = await getChatById(selectedId, {
            cursor,
            cursorId,
            limit: PAGE_LIMIT,
            signal: controller.signal,
          })

          if (!isCurrent()) {
            return { ok: false, aborted: true, pagesLoaded, messagesAdded: 0 }
          }

          const conversa = data?.conversa ? data.conversa : (data ?? null)
          const mais = data?.mensagens ?? conversa?.mensagens ?? []
          const nextCursor = data?.next_cursor ?? conversa?.next_cursor ?? null
          const nextCursorIdRaw = data?.next_cursor_id ?? conversa?.next_cursor_id
          const nextCursorId =
            nextCursorIdRaw !== undefined && nextCursorIdRaw !== null && String(nextCursorIdRaw).trim() !== ""
              ? Number(nextCursorIdRaw)
              : null

          set((state) => {
            if (!isCurrent()) return state
            const merged = get()._mergeMensagensFromApi(mais || [], state.mensagens || [], selectedId)
            return {
              mensagens: attachReplyMeta(selectedId, merged),
              cursor: nextCursor,
              cursorId: Number.isFinite(nextCursorId) ? nextCursorId : null,
              hasMore: !!nextCursor,
              loadingMore: true,
            }
          })

          pagesLoaded += 1
          const current = get()
          cursor = current.cursor
          cursorId = current.cursorId
          hasMore = current.hasMore
        }

        const finalState = get()
        if (isCurrent()) {
          writeConversaMensagensCache(selectedId, finalState)
        }
        const afterCount = Array.isArray(finalState.mensagens) ? finalState.mensagens.length : beforeCount
        return {
          ok: true,
          pagesLoaded,
          messagesAdded: Math.max(0, afterCount - beforeCount),
          reachedSafetyLimit: pagesLoaded >= LOAD_ALL_MESSAGES_MAX_PAGES && !!get().cursor,
        }
      } catch (e) {
        if (!isCurrent() || isAbortError(e)) return { ok: false, aborted: true, pagesLoaded, messagesAdded: 0 }
        console.error("Erro loadAllMessages:", e)
        return { ok: false, error: e, pagesLoaded, messagesAdded: 0 }
      } finally {
        if (isCurrent()) {
          historyAbortController = null
          set({ loadingMore: false })
        }
      }
    },

    _sortMensagensByCriadoEmAsc: (arr) => sortMensagensChronological(arr),

    anexarMensagem: (msg) => {
      if (msg == null) return
      const conversaId = get().conversa?.id ?? get().selectedId
      const prepared = normalizeIncomingMessageForCurrentConversation(msg, conversaId)
      if (!prepared) return
      debugConversationMessageBoundary("insert_message_store", {
        conversa_id: prepared.conversa_id,
        atendimento_id: prepared.atendimento_id,
        cliente_id: prepared.cliente_id,
        phone: prepared.phone ?? prepared.telefone ?? prepared.remetente_telefone,
        message_id: prepared.id ?? prepared.mensagem_id ?? prepared.whatsapp_id ?? prepared.tempId,
      })
      pendingAnexar.push(prepared)
      scheduleAnexarFlush()
    },

    anexarMensagemImediata: (msg) => {
      if (msg == null) return
      const conversaId = get().conversa?.id ?? get().selectedId
      const prepared = normalizeIncomingMessageForCurrentConversation(msg, conversaId)
      if (!prepared) return
      debugConversationMessageBoundary("insert_message_store_immediate", {
        conversa_id: prepared.conversa_id,
        atendimento_id: prepared.atendimento_id,
        cliente_id: prepared.cliente_id,
        phone: prepared.phone ?? prepared.telefone ?? prepared.remetente_telefone,
        message_id: prepared.id ?? prepared.mensagem_id ?? prepared.whatsapp_id ?? prepared.tempId,
      })
      pendingAnexar.push(prepared)
      takeAndApplyAnexarBatch()
    },

    reconciliarMensagem: (tempId, realMsg) => {
      if (!tempId || !realMsg) return
      takeAndApplyAnexarBatch()
      let replaced = false
      set((state) => {
        const list = state.mensagens || []
        const targetConversaId = pickExplicitConversaId(realMsg)
        const currentConversaId = normalizeConversaId(state.conversa?.id ?? state.selectedId)
        if (
          targetConversaId == null ||
          currentConversaId == null ||
          String(targetConversaId) !== String(currentConversaId)
        ) {
          debugConversationMessageBoundary("drop_reconcile_wrong_conversation", {
            opened_conversa_id: currentConversaId,
            message_conversa_id: targetConversaId,
            temp_id: tempId,
            atendimento_id: realMsg?.atendimento_id,
            cliente_id: realMsg?.cliente_id,
            phone: realMsg?.phone ?? realMsg?.telefone ?? realMsg?.remetente_telefone,
            message_id: realMsg?.id ?? realMsg?.mensagem_id ?? realMsg?.whatsapp_id,
          })
          return state
        }
        const idx = list.findIndex(
          (m) =>
            String(m.tempId) === String(tempId) &&
            m.conversa_id != null &&
            String(m.conversa_id) === String(targetConversaId)
        )
        if (idx >= 0) {
          replaced = true
          const next = [...list]
          const mergedRec = normalizeMsgForStore({ ...realMsg, conversa_id: targetConversaId })
          const prevRow = list[idx]
          let flat = preserveLocalMediaFields(prevRow, { ...prevRow, ...mergedRec })
          flat = stripPersistedIdIfConflictsWithList(list, idx, flat)
          if (!flat.tipo && prevRow.tipo) flat.tipo = prevRow.tipo
          if (!hasRenderableUrl(flat) && hasRenderableUrl(prevRow)) {
            flat = preserveLocalMediaFields(prevRow, flat)
          }
          if (isOutgoingLike(prevRow) && isOutgoingLike(mergedRec)) {
            flat.criado_em = pickCanonicalMergedCriadoEm(prevRow, mergedRec)
          }
          let tomb = mergeMsgPreferringTombstone(prevRow, flat)
          tomb._stableInsertSeq = mergeStableSeq(prevRow, flat, null)
          // Resposta do backend encerra a espera offline: limpa flag local do relogio.
          next[idx] = clearStaleOutboundWaitFlags(finalizeMergedMessageRow(prevRow, tomb))
          debugConversationMessageBoundary("reconcile_message_store", {
            conversa_id: targetConversaId,
            atendimento_id: realMsg?.atendimento_id,
            cliente_id: realMsg?.cliente_id,
            phone: realMsg?.phone ?? realMsg?.telefone ?? realMsg?.remetente_telefone,
            message_id: realMsg?.id ?? realMsg?.mensagem_id ?? realMsg?.whatsapp_id,
            temp_id: tempId,
          })
          return { mensagens: finalizeMensagensList(next) }
        }
        return state
      })
      // A thread já reconciliava tempId → id/whatsapp_id, mas o card lateral continuava
      // com o objeto otimista. Por isso os ACKs seguintes encontravam a bolha (✓✓) e não
      // encontravam a última mensagem do card (✓). Vincular as mesmas identidades aqui
      // permite que status_mensagem atualize ambos pelo mesmo evento em tempo real.
      const targetConversaId = pickExplicitConversaId(realMsg)
      if (targetConversaId != null) {
        const chatStore = useChatStore.getState()
        const chatRow = getChatByIdFromStore(targetConversaId, chatStore.chats)
        const reconciledPreview = reconcileOptimisticChatListPreview(chatRow, tempId, realMsg)
        if (reconciledPreview) {
          chatStore.setUltimaMensagem(targetConversaId, reconciledPreview)
        }
      }
      if (!replaced) {
        const list = get().mensagens || []
        const targetConversaId = pickExplicitConversaId(realMsg)
        const alreadyExists = list.some((m) => {
          if (targetConversaId == null || m.conversa_id == null) return false
          if (String(m.conversa_id) !== String(targetConversaId)) return false
          if (realMsg.id != null && m.id != null && String(m.id) === String(realMsg.id)) return true
          if (
            realMsg.whatsapp_id &&
            m.whatsapp_id &&
            String(m.whatsapp_id) === String(realMsg.whatsapp_id)
          ) {
            return true
          }
          const ct = realMsg.client_temp_id ?? realMsg.clientTempId
          if (ct && m.client_temp_id && String(m.client_temp_id) === String(ct)) return true
          return false
        })
        if (!alreadyExists) get().anexarMensagem(realMsg)
      }
    },

    patchMensagem: (mensagemId, partial, opts = {}) => {
      const hasIdentifier = (mensagemId != null && mensagemId !== "") || partial?.whatsapp_id || partial?.tempId
      const hasStatus = partial?.status_mensagem != null || partial?.status != null
      if (!hasIdentifier && !hasStatus) return
      if (!partial || (Object.keys(partial).length === 0)) return
      set((state) => {
        const currentConversaId = normalizeConversaId(state.conversa?.id ?? state.selectedId)
        const result = applyMensagemPatchToList(state.mensagens || [], mensagemId, partial, opts, currentConversaId)
        if (!result.changed) return state
        return {
          mensagens: result.needsSort ? sortMensagensChronological(result.list) : result.list,
        }
      })
    },

    /** Vários patches de status/conteúdo em um único set() — usado pelo flush do socket. */
    patchMensagensBatch: (items) => {
      if (!Array.isArray(items) || items.length === 0) return
      if (items.length === 1) {
        const it = items[0]
        get().patchMensagem(it.mensagemId, it.partial, it.opts || {})
        return
      }
      set((state) => {
        const currentConversaId = normalizeConversaId(state.conversa?.id ?? state.selectedId)
        let list = state.mensagens || []
        let anyChanged = false
        let anyNeedsSort = false
        for (const it of items) {
          if (!it?.partial) continue
          const result = applyMensagemPatchToList(
            list,
            it.mensagemId,
            it.partial,
            it.opts || {},
            currentConversaId
          )
          if (result.changed) {
            list = result.list
            anyChanged = true
            if (result.needsSort) anyNeedsSort = true
          }
        }
        if (!anyChanged) return state
        return {
          mensagens: anyNeedsSort ? sortMensagensChronological(list) : list,
        }
      })
    },

    marcarMensagemApagadaParaTodos: (mensagemId, opts = {}) => {
      const targetId = mensagemId != null ? String(mensagemId).trim() : ""
      if (!targetId) return
      const me = getCurrentUserFromStorage()
      set((state) => {
        const list = state.mensagens || []
        const idx = list.findIndex((m) => m?.id != null && String(m.id) === targetId)
        if (idx < 0) return state
        const prev = list[idx]
        // Exclusão AUDITÁVEL: mantém o balão original (texto/mídia/reply) no lugar; só marca
        // que foi apagada, por quem e quando, para o aviso acima da mensagem.
        const euQueApaguei = opts.euQueApaguei === true
        const porUsuarioId =
          opts.apagada_por_usuario_id != null
            ? opts.apagada_por_usuario_id
            : euQueApaguei && me?.id != null
            ? me.id
            : prev.apagada_por_usuario_id ?? null
        const porNome =
          opts.apagada_por_nome != null
            ? opts.apagada_por_nome
            : euQueApaguei && me?.nome
            ? me.nome
            : prev.apagada_por_nome ?? null
        const apagadaEm = opts.apagada_em ?? prev.apagada_em ?? new Date().toISOString()
        // Idempotência: se já marcada e nada de novo a acrescentar (quem/quando), não re-set.
        if (
          prev.apagada_para_todos &&
          (porUsuarioId == null || prev.apagada_por_usuario_id != null) &&
          (porNome == null || prev.apagada_por_nome != null) &&
          prev.apagada_em != null
        ) {
          return state
        }
        const next = [...list]
        next[idx] = stripTempIdWhenPersisted({
          ...prev,
          apagada_para_todos: true,
          apagada_em: apagadaEm,
          apagada_por_usuario_id: porUsuarioId,
          apagada_por_nome: porNome,
        })
        return { mensagens: next }
      })
    },

    // Cliente apagou "para todos" no WhatsApp: mantém a mensagem original visível e só
    // liga o aviso discreto. NÃO mexe em texto/conteúdo/reply (diferente de apagada_para_todos).
    marcarMensagemApagadaPeloCliente: (mensagemId, opts = {}) => {
      const targetId = mensagemId != null ? String(mensagemId).trim() : ""
      if (!targetId) return
      set((state) => {
        const list = state.mensagens || []
        const idx = list.findIndex((m) => m?.id != null && String(m.id) === targetId)
        if (idx < 0) return state
        const prev = list[idx]
        // Já revogada por nós (oculta o texto) ou já marcada: nada a fazer.
        if (prev.apagada_para_todos || prev.apagada_pelo_cliente) return state
        const next = [...list]
        next[idx] = {
          ...prev,
          apagada_pelo_cliente: true,
          apagada_pelo_cliente_em: opts.apagada_pelo_cliente_em ?? prev.apagada_pelo_cliente_em ?? null,
        }
        return { mensagens: next }
      })
    },

    removerMensagem: (mensagemId) => {
      if (mensagemId == null) return
      set((state) => {
        const list = state.mensagens || []
        const next = list.filter((m) => String(m.id) !== String(mensagemId))
        if (next.length === list.length) return state
        return { mensagens: next }
      })
    },

    removerMensagemTemp: (tempId) => {
      if (!tempId) return
      takeAndApplyAnexarBatch()
      set((state) => {
        const list = state.mensagens || []
        const idx = list.findIndex((m) => String(m.tempId) === String(tempId))
        if (idx < 0) return state
        const row = list[idx]
        revokeOptimisticBlobFromMessage(row)
        const next = list.filter((m) => String(m.tempId) !== String(tempId))
        return { mensagens: next }
      })
    },

    /**
     * Completa uma bolha otimista JÁ desenhada (mesmo tempId) com os dados do arquivo — usado
     * pelo áudio, cuja bolha nasce no toque em "enviar" antes de o navegador entregar o blob.
     * Mantém a posição/ordem (criado_em, _stableInsertSeq) da bolha original. Devolve false se
     * ela não está mais na lista (conversa trocada, removida) para o chamador decidir.
     */
    hidratarMensagemTemp: (tempId, partial = {}) => {
      if (!tempId) return false
      takeAndApplyAnexarBatch()
      let encontrada = false
      set((state) => {
        const list = state.mensagens || []
        const idx = list.findIndex((m) => String(m.tempId) === String(tempId))
        if (idx < 0) return state
        encontrada = true
        const prev = list[idx]
        const next = [...list]
        next[idx] = {
          ...prev,
          ...partial,
          tempId: prev.tempId,
          client_temp_id: prev.client_temp_id ?? prev.tempId,
          criado_em: prev.criado_em,
          _stableInsertSeq: prev._stableInsertSeq,
        }
        return { mensagens: next }
      })
      return encontrada
    },

    marcarMensagemTempErro: (tempId, opts = {}) => {
      if (!tempId) return
      takeAndApplyAnexarBatch()
      const errStatus = opts?.status_mensagem ?? opts?.status ?? "erro"
      set((state) => {
        const list = state.mensagens || []
        const idx = list.findIndex((m) => String(m.tempId) === String(tempId))
        if (idx < 0) return state
        const next = [...list]
        next[idx] = {
          ...list[idx],
          status: errStatus,
          status_mensagem: errStatus,
          envio_erro: true,
          envio_demorado: false,
          envio_incerto: false,
          // Falha definitiva encerra o ciclo de reenvio — sem isso a bolha ficava
          // travada em "Reenviando…" quando o retry manual falhava.
          em_retry: false,
          ...(opts?.mensagem_id != null && String(opts.mensagem_id).trim() !== ""
            ? { id: opts.mensagem_id }
            : {}),
          ...(opts?.erro_mensagem ? { erro_mensagem: String(opts.erro_mensagem) } : {}),
          // Áudio recusado ANTES de ser salvo no servidor (sem id): o File ainda está retido na
          // sessão e a bolha pode oferecer "Tentar novamente" reenviando-o com o mesmo tempId.
          ...(opts?.retry_local === true ? { retry_local: true } : {}),
        }
        return { mensagens: next }
      })
    },

    /**
     * Timeout/rede sem confirmação do provedor: NÃO marca erro definitivo.
     * Mantém client_temp_id, deixa a bolha visível e permite reconciliação posterior.
     */
    marcarMensagemEnvioIncerto: (tempId, opts = {}) => {
      if (!tempId) return
      takeAndApplyAnexarBatch()
      set((state) => {
        const list = state.mensagens || []
        const idx = list.findIndex((m) => String(m.tempId) === String(tempId))
        if (idx < 0) return state
        const prev = list[idx]
        const curStatus = String(prev.status_mensagem ?? prev.status ?? "").toLowerCase()
        // Nunca regressar sent/delivered/read para incerto.
        if (["sent", "enviada", "enviado", "delivered", "entregue", "read", "lida", "played"].includes(curStatus)) {
          return state
        }
        // Com `whatsapp_id` o provedor já aceitou e identificou a mensagem (o backend só
        // grava esse campo com id real). Ela saiu — marcar "incerta" fazia o atendente
        // reenviar algo entregue (produção, 13/10/2026).
        if (String(prev.whatsapp_id ?? "").trim()) return state
        const next = [...list]
        next[idx] = {
          ...prev,
          status: "status_indefinido",
          status_mensagem: "status_indefinido",
          envio_erro: false,
          envio_demorado: true,
          envio_incerto: true,
          retry_preparado: true,
          client_temp_id: prev.client_temp_id || prev.tempId || tempId,
          ...(opts?.mensagem_id != null && String(opts.mensagem_id).trim() !== ""
            ? { id: opts.mensagem_id }
            : {}),
          ...(opts?.erro_mensagem
            ? { erro_mensagem: String(opts.erro_mensagem) }
            : {
                erro_mensagem:
                  "Não foi possível confirmar o envio a tempo. Verificando com o servidor…",
              }),
        }
        return { mensagens: next }
      })
    },

    /**
     * Sem conexão: a requisição nunca chegou ao backend. Mantém a bolha com relógio
     * e marca a espera explícita — a fila persistente (offlineOutbox) reenvia depois.
     * Não é erro nem status indefinido: não há nada a reconciliar com o servidor.
     */
    marcarMensagemAguardandoConexao: (tempId, opts = {}) => {
      if (!tempId) return
      takeAndApplyAnexarBatch()
      set((state) => {
        const list = state.mensagens || []
        const idx = list.findIndex((m) => String(m.tempId) === String(tempId))
        if (idx < 0) return state
        const prev = list[idx]
        const curStatus = String(prev.status_mensagem ?? prev.status ?? "").toLowerCase()
        // Nunca regressar um envio já confirmado.
        if (["sent", "enviada", "enviado", "delivered", "entregue", "read", "lida", "played"].includes(curStatus)) {
          return state
        }
        const next = [...list]
        next[idx] = {
          ...prev,
          status: "aguardando_conexao",
          status_mensagem: "aguardando_conexao",
          aguardando_conexao: true,
          envio_erro: false,
          envio_incerto: false,
          envio_demorado: false,
          client_temp_id: prev.client_temp_id || prev.tempId || tempId,
          erro_mensagem:
            opts?.erro_mensagem ||
            "Aguardando conexão. Será enviada automaticamente quando a internet voltar.",
        }
        return { mensagens: next }
      })
    },

    /** Aplica watchdog de demora / status_indefinido sem marcar erro falso. */
    applyPendingOutgoingWatchdog: () => {
      takeAndApplyAnexarBatch()
      let needsRefresh = false
      set((state) => {
        const { next, needsRefresh: refresh, changed } = applyPendingWatchdogToList(state.mensagens || [])
        needsRefresh = refresh
        if (!changed) return state
        return { mensagens: next }
      })
      if (needsRefresh) {
        try {
          get().refresh?.({ silent: true })
        } catch (_) {
          /* ignore */
        }
      }
      return { needsRefresh }
    },

    setTags: (tags) => set({ tags: tags || [] }),

    assumirConversa: async (conversaId) =>
      withMessagesScrollPreserved(async () => {
      const chatStore = useChatStore.getState()
      const row = getChatByIdFromStore(conversaId, chatStore.chats)
      const openConv = get().conversa
      const src = row || (openConv && String(openConv.id) === String(conversaId) ? openConv : null)
      const me = getCurrentUserFromStorage()
      const optimistic = {
        id: conversaId,
        status_atendimento: "em_atendimento",
        status_atendimento_real: "em_atendimento",
        exibir_badge_aberta: false,
        mensagens_bloqueadas: false,
        atendente_nome: me?.nome ?? null,
        ui_status_optimistic_at: Date.now(),
        ...(me?.id != null ? { atendente_id: me.id } : {}),
        // Assumir encerra a espera de campanha (backend: encerrarEsperaDeCampanhaAoAssumir).
        ...(src?.aguardando_resposta_campanha === true ? { aguardando_resposta_campanha: false } : {}),
      }
      get().patchConversa(optimistic)
      chatStore.updateChat(optimistic)
      chatStore.emitChatListOptimisticMutation?.({
        type: "assumir_conversa",
        id: conversaId,
        patch: optimistic,
        previousRow: src || null,
        restoreMinhaFila: true,
        row: src ? { ...src, ...optimistic } : optimistic,
      })
      try {
        const data = await assumirChat(conversaId)
        const payload = data?.conversa ?? data ?? {}
        const patch = { ...optimistic, ...payload, id: conversaId }
        get().patchConversa(patch)
        useChatStore.getState().updateChat(patch)
        useChatStore.getState().requestChatListResync({ force: true })
        set({ atendimentosLoadedFor: null })
      } catch (err) {
        if (src) {
          const revert = {
            id: conversaId,
            status_atendimento: src.status_atendimento,
            status_atendimento_real: src.status_atendimento_real,
            exibir_badge_aberta: src.exibir_badge_aberta,
            mensagens_bloqueadas: src.mensagens_bloqueadas,
            atendente_nome: src.atendente_nome,
            atendente_id: src.atendente_id,
            ...(src.aguardando_resposta_campanha === true ? { aguardando_resposta_campanha: true } : {}),
          }
          get().patchConversa(revert)
          useChatStore.getState().updateChat(revert)
          useChatStore.getState().emitChatListOptimisticMutation?.({
            type: "assumir_conversa_revert",
            id: conversaId,
            patch: revert,
            previousRow: src || null,
            restoreMinhaFila: true,
            row: src || null,
          })
        }
        throw err
      }
      }),

    /**
     * `refresh` silencioso: o refresh normal liga `loading`, o que faz o thread mostrar
     * skeleton e o useAutoScroll re-snapar ao fim quando volta a false — o atendente que
     * estava a ler histórico era atirado para a última mensagem só por transferir.
     */
    transferirConversa: async (conversaId, novoAtendenteId, observacao = null) =>
      withMessagesScrollPreserved(async () => {
        await transferirChat(conversaId, Number(novoAtendenteId), observacao)
      }).then(() => {
        useChatStore.getState().requestChatListResync({ force: true })
        set({ atendimentosLoadedFor: null })
        /*
         * Refresh em 2.º plano (16/11/2026): antes o modal de transferência ficava travado
         * durante DUAS viagens à rede (POST + GET completo) antes de fechar. O POST já é a
         * confirmação; o GET só atualiza o cabeçalho e chega logo a seguir, com a âncora de
         * scroll preservada do mesmo jeito.
         */
        void withMessagesScrollPreserved(() => get().refresh({ silent: true })).catch(() => {})
      }),

    /**
     * "Puxar conversa novamente": volta a atender uma conversa que você transferiu
     * (ou, para supervisor/admin, uma assumida por outro) entrando como CO-ATENDENTE,
     * sem tirar do atendente atual — os dois passam a conversar com o cliente.
     *
     * Usa o endpoint de co-atendentes já existente (POST /chats/:id/atendentes).
     * Ao virar participante ativo o backend deixa de bloquear as mensagens, então
     * um refresh completo traz o histórico (que não vinha enquanto bloqueada) e
     * `podeEnviar` passa a liberar o envio.
     */
    puxarConversaNovamente: async (conversaId) => {
      const me = getCurrentUserFromStorage()
      const meuId = me?.id
      if (meuId == null) throw new Error("Usuário não identificado")
      // O servidor confirma também pedidos repetidos. Conflitos reais devem interromper
      // o fluxo antes de liberar o envio ou colocar a conversa na Minha fila.
      await adicionarAtendenteConversa(conversaId, meuId)
      // Otimista: entra como co-atendente (participante_ativo) → cai na Minha fila do atendente
      // e derruba o bloqueio antes mesmo do refresh terminar. O resync confirma pelo backend
      // (a query de minha_fila já inclui participante_ativo).
      const chatStore = useChatStore.getState()
      const row = getChatByIdFromStore(conversaId, chatStore.chats)
      const openConv = get().conversa
      const src = row || (openConv && String(openConv.id) === String(conversaId) ? openConv : null)
      /* Se as mensagens já estavam visíveis (supervisor/admin), o refresh no fim é silencioso:
         o normal liga `loading`, a thread virava skeleton e saltava para o fim. */
      const jaTinhaHistorico =
        openConv &&
        String(openConv.id) === String(conversaId) &&
        openConv.mensagens_bloqueadas !== true &&
        (get().mensagens || []).length > 0
      const optimistic = { id: conversaId, mensagens_bloqueadas: false, participante_ativo: true }
      get().patchConversa(optimistic)
      chatStore.updateChat(optimistic)
      chatStore.emitChatListOptimisticMutation?.({
        type: "puxar_conversa_novamente",
        id: conversaId,
        patch: optimistic,
        previousRow: src || null,
        restoreMinhaFila: true,
        row: src ? { ...src, ...optimistic } : optimistic,
      })
      // Muda a visão da lista para a Minha fila do atendente (onde a conversa passou a estar).
      // No modo simples "minha_fila" é substituída por "aguardando_atendente" (que não conteria
      // esta conversa), então nesse modo não força a troca.
      if (me?.atendimento_modo_simples !== true) {
        chatStore.requestChatListTab?.("minha_fila")
      }
      // Recarrega o histórico completo (quando bloqueada, as mensagens não foram buscadas).
      await get().refresh(jaTinhaHistorico ? { silent: true } : undefined)
      useChatStore.getState().requestChatListResync({ force: true })
      set({ atendimentosLoadedFor: null })
    },

    /** @param {{ enviarMensagemFinalizacao?: boolean }} [opts] — escolha da seta do "Encerrar"; ausente = padrão da empresa */
    encerrarConversa: async (conversaId, opts) =>
      withMessagesScrollPreserved(async () => {
      const chatStore = useChatStore.getState()
      const row = getChatByIdFromStore(conversaId, chatStore.chats)
      const openConv = get().conversa
      const src = row || (openConv && String(openConv.id) === String(conversaId) ? openConv : null)
      const currentTags = Array.isArray(src?.tags) ? src.tags : Array.isArray(get().tags) ? get().tags : undefined
      const optimistic = {
        id: conversaId,
        status_atendimento: "fechada",
        status_atendimento_real: "fechada",
        exibir_badge_aberta: false,
        finalizacao_motivo: null,
        finalizada_automaticamente: false,
        finalizada_automaticamente_em: null,
        ...(currentTags ? { tags: currentTags } : {}),
        pagamento_concluido_em: null,
        pagamento_prazo_ate: null,
        pagamento_prazo_origem: null,
        aguardando_cliente_desde: null,
        ui_status_optimistic_at: Date.now(),
      }
      get().patchConversa(optimistic)
      chatStore.updateChat(optimistic)
      chatStore.emitChatListOptimisticMutation?.({
        type: "encerrar_conversa",
        id: conversaId,
        removeFromMinhaFila: true,
        patch: optimistic,
        previousRow: src || null,
      })
      try {
        const data = await encerrarChat(conversaId, opts)
        const payload = data?.conversa ?? data ?? {}
        const patch = { ...optimistic, ...payload, id: conversaId }
        get().patchConversa(patch)
        useChatStore.getState().updateChat(patch)
        useChatStore.getState().requestChatListResync({ force: true })
        set({ atendimentosLoadedFor: null })
      } catch (err) {
        if (src) {
          const revert = {
            id: conversaId,
            status_atendimento: src.status_atendimento,
            status_atendimento_real: src.status_atendimento_real,
            exibir_badge_aberta: src.exibir_badge_aberta,
            mensagens_bloqueadas: src.mensagens_bloqueadas,
            atendente_nome: src.atendente_nome,
            atendente_id: src.atendente_id,
            aguardando_cliente_desde: src.aguardando_cliente_desde,
            pagamento_concluido_em: src.pagamento_concluido_em,
            pagamento_prazo_ate: src.pagamento_prazo_ate,
            pagamento_prazo_origem: src.pagamento_prazo_origem,
          }
          get().patchConversa(revert)
          useChatStore.getState().updateChat(revert)
          useChatStore.getState().emitChatListOptimisticMutation?.({
            type: "encerrar_conversa_revert",
            id: conversaId,
            restoreMinhaFila: true,
            row: row ? { ...row, ...revert } : null,
            patch: revert,
          })
        }
        throw err
      }
      }),

    /**
     * @param {{ paraEnviar?: boolean }} [opts] `paraEnviar`: reabertura disparada por um envio do
     *   atendente. O envio logo em seguida marca "aguardando cliente" no backend, então o card já
     *   nasce assim (fora do modo simples) em vez de piscar "Em atendimento" durante o reabrir.
     */
    reabrirConversa: async (conversaId, opts = {}) =>
      withMessagesScrollPreserved(async () => {
      const chatStore = useChatStore.getState()
      const row = getChatByIdFromStore(conversaId, chatStore.chats)
      const openConv = get().conversa
      const src = row || (openConv && String(openConv.id) === String(conversaId) ? openConv : null)
      const me = getCurrentUserFromStorage()
      const preverAguardandoCliente =
        opts?.paraEnviar === true &&
        me?.atendimento_modo_simples !== true &&
        src?.atendimento_modo_simples !== true
      const optimistic = {
        id: conversaId,
        status_atendimento: "em_atendimento",
        status_atendimento_real: "em_atendimento",
        exibir_badge_aberta: false,
        mensagens_bloqueadas: false,
        atendente_nome: me?.nome ?? null,
        ...(me?.id != null ? { atendente_id: me.id } : {}),
        departamento_id: null,
        setor: null,
        departamento: null,
        aguardando_cliente_desde: preverAguardandoCliente ? new Date().toISOString() : null,
        pagamento_concluido_em: null,
        pagamento_prazo_ate: null,
        pagamento_prazo_origem: null,
        ui_status_optimistic_at: Date.now(),
      }
      get().patchConversa(optimistic)
      chatStore.updateChat(optimistic)
      chatStore.emitChatListOptimisticMutation?.({
        type: "reabrir_conversa",
        id: conversaId,
        restoreMinhaFila: true,
        row: src ? { ...src, ...optimistic } : optimistic,
        patch: optimistic,
        previousRow: src || null,
      })
      try {
        const data = await reabrirChat(conversaId)
        const payload = data?.conversa ?? data ?? {}
        const patch = { ...optimistic, ...payload, id: conversaId }
        // A linha do reabrir vem com aguardando_cliente_desde=null (o envio ainda não saiu):
        // mantém a previsão até o realtime do envio confirmar/corrigir.
        if (preverAguardandoCliente && patch.aguardando_cliente_desde == null) {
          patch.aguardando_cliente_desde = optimistic.aguardando_cliente_desde
        }
        get().patchConversa(patch)
        useChatStore.getState().updateChat(patch)
        useChatStore.getState().requestChatListResync({ force: true })
        set({ atendimentosLoadedFor: null })
      } catch (err) {
        if (src) {
          const revert = {
            id: conversaId,
            status_atendimento: src.status_atendimento,
            status_atendimento_real: src.status_atendimento_real,
            exibir_badge_aberta: src.exibir_badge_aberta,
            mensagens_bloqueadas: src.mensagens_bloqueadas,
            atendente_nome: src.atendente_nome,
            atendente_id: src.atendente_id,
            departamento_id: src.departamento_id ?? null,
            setor: src.setor ?? null,
            departamento: src.departamento ?? null,
            aguardando_cliente_desde: src.aguardando_cliente_desde,
            pagamento_concluido_em: src.pagamento_concluido_em,
            pagamento_prazo_ate: src.pagamento_prazo_ate,
            pagamento_prazo_origem: src.pagamento_prazo_origem,
          }
          get().patchConversa(revert)
          useChatStore.getState().updateChat(revert)
        }
        throw err
      }
      }),

    marcarAguardandoClienteConversa: async (conversaId, prazoOpts = null) =>
      withMessagesScrollPreserved(async () => {
      const chatStore = useChatStore.getState()
      const row = getChatByIdFromStore(conversaId, chatStore.chats)
      const openConv = get().conversa
      const src = row || (openConv && String(openConv.id) === String(conversaId) ? openConv : null)
      const nowIso = new Date().toISOString()
      const prazoAteOtimista = prazoOpts?.prazo
        ? calcularAguardarClientePrazoAteLocal(prazoOpts.prazo, prazoOpts.data)
        : null
      const optimistic = {
        id: conversaId,
        status_atendimento: "aguardando_cliente",
        status_atendimento_real: "aguardando_cliente",
        aguardando_cliente_desde: nowIso,
        aguardando_cliente_prazo_desde: prazoOpts?.prazo ? nowIso : null,
        aguardando_cliente_prazo_ate: prazoAteOtimista,
        aguardando_cliente_prazo_origem: prazoOpts?.prazo || null,
        aguardando_cliente_nivel: null,
        exibir_badge_aberta: false,
        ui_status_optimistic_at: Date.now(),
      }
      const revertStatus = {
        status_atendimento: src?.status_atendimento,
        status_atendimento_real: src?.status_atendimento_real,
        aguardando_cliente_desde: src?.aguardando_cliente_desde,
        aguardando_cliente_prazo_desde: src?.aguardando_cliente_prazo_desde ?? null,
        aguardando_cliente_prazo_ate: src?.aguardando_cliente_prazo_ate ?? null,
        aguardando_cliente_prazo_origem: src?.aguardando_cliente_prazo_origem ?? null,
        aguardando_cliente_nivel: src?.aguardando_cliente_nivel ?? null,
        exibir_badge_aberta: src?.exibir_badge_aberta,
        ui_status_optimistic_at: src?.ui_status_optimistic_at ?? null,
      }

      get().patchConversa(optimistic)
      chatStore.updateChat(optimistic)

      try {
        const data = await marcarAguardandoClienteChat(conversaId, prazoOpts)
        const payload = data?.conversa ?? data ?? {}
        const patch = { ...optimistic, ...payload, id: conversaId }
        get().patchConversa(patch)
        useChatStore.getState().updateChat(patch)
        useChatStore.getState().requestChatListResync({ force: true })
        set({ atendimentosLoadedFor: null })
      } catch (err) {
        if (src) {
          const revert = { id: conversaId, ...revertStatus }
          get().patchConversa(revert)
          useChatStore.getState().updateChat(revert)
        }
        throw err
      }
      }),

    marcarAguardandoPagamentoConversa: async (conversaId, prazoOpts) =>
      withMessagesScrollPreserved(async () => {
      const optimistic = buildPatchAguardandoPagamentoOptimista(conversaId, prazoOpts)
      const chatStore = useChatStore.getState()
      const row = getChatByIdFromStore(conversaId, chatStore.chats)
      const openConv = get().conversa
      const revertStatus = {
        status_atendimento: row?.status_atendimento ?? openConv?.status_atendimento,
        status_atendimento_real: row?.status_atendimento_real ?? openConv?.status_atendimento_real,
        pagamento_prazo_ate: row?.pagamento_prazo_ate ?? openConv?.pagamento_prazo_ate,
        pagamento_prazo_origem: row?.pagamento_prazo_origem ?? openConv?.pagamento_prazo_origem,
        aguardando_cliente_desde: row?.aguardando_cliente_desde ?? openConv?.aguardando_cliente_desde,
        pagamento_concluido_em: row?.pagamento_concluido_em ?? openConv?.pagamento_concluido_em,
        exibir_badge_aberta: row?.exibir_badge_aberta ?? openConv?.exibir_badge_aberta,
      }

      if (optimistic) {
        get().patchConversa(optimistic)
        chatStore.updateChat(optimistic)
      }

      try {
        const data = await marcarAguardandoPagamentoChat(conversaId, prazoOpts)
        const payload = data?.conversa ?? data ?? {}
        const patch = { ...(optimistic || {}), ...payload, id: conversaId }
        get().patchConversa(patch)
        useChatStore.getState().updateChat(patch)
        useChatStore.getState().requestChatListResync({ force: true })
        set({ atendimentosLoadedFor: null })
      } catch (err) {
        if (optimistic) {
          const revert = { id: conversaId, ...revertStatus }
          get().patchConversa(revert)
          useChatStore.getState().updateChat(revert)
        }
        throw err
      }
      }),

    retomarAtendimentoConversa: async (conversaId) =>
      withMessagesScrollPreserved(async () => {
      const chatStore = useChatStore.getState()
      const row = getChatByIdFromStore(conversaId, chatStore.chats)
      const openConv = get().conversa
      const src = row || (openConv && String(openConv.id) === String(conversaId) ? openConv : null)
      const st = getStatusAtendimentoEffective(src)

      let optimistic = null
      if (st === "pagamento_pendente" || st === "em_atraso") {
        optimistic = {
          id: conversaId,
          status_atendimento: "em_atendimento",
          status_atendimento_real: "em_atendimento",
          pagamento_concluido_em: new Date().toISOString(),
          pagamento_prazo_ate: null,
          pagamento_prazo_origem: null,
          aguardando_cliente_desde: null,
          ui_status_optimistic_at: Date.now(),
        }
      } else if (st === "aguardando_cliente") {
        optimistic = {
          id: conversaId,
          status_atendimento: "em_atendimento",
          status_atendimento_real: "em_atendimento",
          aguardando_cliente_desde: null,
          ui_status_optimistic_at: Date.now(),
        }
      }

      const revertStatus = {
        status_atendimento: src?.status_atendimento,
        status_atendimento_real: src?.status_atendimento_real,
        pagamento_concluido_em: src?.pagamento_concluido_em,
        pagamento_prazo_ate: src?.pagamento_prazo_ate,
        pagamento_prazo_origem: src?.pagamento_prazo_origem,
        aguardando_cliente_desde: src?.aguardando_cliente_desde,
      }

      if (optimistic) {
        get().patchConversa(optimistic)
        chatStore.updateChat(optimistic)
      }

      try {
        const data = await retomarAtendimentoChat(conversaId)
        const payload = data?.conversa ?? data ?? {}
        const patch = { ...(optimistic || {}), ...payload, id: conversaId }
        get().patchConversa(patch)
        useChatStore.getState().updateChat(patch)
        useChatStore.getState().requestChatListResync({ force: true })
        set({ atendimentosLoadedFor: null })
      } catch (err) {
        if (optimistic && src) {
          const revert = { id: conversaId, ...revertStatus }
          get().patchConversa(revert)
          useChatStore.getState().updateChat(revert)
        }
        throw err
      }
      }),

    carregarAtendimentos: async (conversaId) => {
      const id = conversaId ?? get().selectedId
      if (!id) return
      set({ atendimentosLoading: true })
      try {
        const data = await listarAtendimentos(id)
        // Guard de obsolescência: se o atendente trocou de conversa durante o GET,
        // o histórico antigo não pode sobrescrever o da conversa atual.
        if (String(get().selectedId ?? "") !== String(id)) return
        set({
          atendimentos: data || [],
          atendimentosLoading: false,
          atendimentosLoadedFor: id,
        })
      } catch (err) {
        console.error("Erro ao carregar histórico de atendimentos:", err)
        if (String(get().selectedId ?? "") === String(id)) set({ atendimentosLoading: false })
      }
    },

    patchConversa: (partial) => {
      if (!partial?.id) return
      let shouldReloadMessages = false
      const fixedFields = ["contato_nome", "nome_contato_cache", "cliente_nome", "telefone", "telefone_exibivel", "cliente_telefone", "nome_grupo", "foto_perfil", "foto_perfil_contato_cache", "exibir_badge_aberta", "status_atendimento", "status_atendimento_real"]
      const preserveOptional = ["mensagens_bloqueadas", "atendente_nome"]
      set((state) => {
        if (!state.conversa || String(state.conversa.id) !== String(partial.id)) return state
        const cur = state.conversa
        const merged = { ...cur, ...partial }
        for (const k of preserveOptional) {
          if (merged[k] === undefined && cur[k] !== undefined) merged[k] = cur[k]
        }
        const nomeValido = (v) => v != null && String(v).trim() !== ""
        const temNomePayload = nomeValido(partial.nome_contato_cache) || nomeValido(partial.contato_nome)
        const temFotoPayload = partial.foto_perfil != null && String(partial.foto_perfil).trim() !== ""
        if (nomeValido(partial.nome_contato_cache)) {
          merged.contato_nome = partial.nome_contato_cache
          merged.nome_contato_cache = partial.nome_contato_cache
        } else if (nomeValido(partial.contato_nome)) {
          merged.contato_nome = partial.contato_nome
        }
        if (temFotoPayload) merged.foto_perfil = partial.foto_perfil
        if (!temNomePayload && (cur.contato_nome != null && String(cur.contato_nome).trim() !== ""))
          merged.contato_nome = cur.contato_nome
        if (!temFotoPayload && (cur.foto_perfil != null && String(cur.foto_perfil).trim() !== ""))
          merged.foto_perfil = cur.foto_perfil
        for (const k of fixedFields) {
          if (k === "contato_nome" || k === "foto_perfil" || k === "foto_perfil_contato_cache") continue
          const newVal = partial[k]
          const isEmpty = newVal == null || String(newVal || "").trim() === ""
          if (isEmpty && (cur[k] != null && String(cur[k]).trim() !== ""))
            merged[k] = cur[k]
        }
        if ("departamento_id" in partial) merged.departamento_id = partial.departamento_id
        if ("atendente_id" in partial) merged.atendente_id = partial.atendente_id
        if ("atendente_nome" in partial) merged.atendente_nome = partial.atendente_nome
        if ("aguardando_cliente_desde" in partial) merged.aguardando_cliente_desde = partial.aguardando_cliente_desde
        if ("pagamento_prazo_ate" in partial) merged.pagamento_prazo_ate = partial.pagamento_prazo_ate
        if ("pagamento_prazo_origem" in partial) merged.pagamento_prazo_origem = partial.pagamento_prazo_origem
        if ("pagamento_concluido_em" in partial) merged.pagamento_concluido_em = partial.pagamento_concluido_em
        if ("status_atendimento_real" in partial) {
          // "" / null não sobrescrevem um real conhecido (mesmo contrato do loop fixedFields
          // acima — sem isto, payload degradado escondia "fechada" e reexibia Assumir/Encerrar).
          const realNovo = partial.status_atendimento_real
          const realNovoVazio = realNovo == null || String(realNovo).trim() === ""
          const realAtualVazio = cur.status_atendimento_real == null || String(cur.status_atendimento_real).trim() === ""
          if (!realNovoVazio || realAtualVazio) merged.status_atendimento_real = realNovo
        }
        if ("departamento" in partial) merged.departamento = partial.departamento
        if ("departamento_id" in partial && partial.departamento_id == null) {
          merged.setor = null
          merged.departamento = null
          merged.departamentos = null
        }
        merged.mensagens_bloqueadas = resolveMensagensBloqueadasForViewer(merged, merged.mensagens_bloqueadas)
        const prevBlocked = cur.mensagens_bloqueadas === true
        const becameUnblocked = prevBlocked && !merged.mensagens_bloqueadas
        const me = getCurrentUserFromStorage()?.id
        const wasAssignee = me != null && cur.atendente_id != null && String(cur.atendente_id) === String(me)
        const nowAssignee = me != null && merged.atendente_id != null && String(merged.atendente_id) === String(me)
        const becameAssignee = nowAssignee && !wasAssignee
        const msgs = state.mensagens || []
        if ((becameUnblocked || becameAssignee) && msgs.length === 0) shouldReloadMessages = true
        if (!shallowObjectChanged(cur, merged)) return state
        return { conversa: merged }
      })
      if (shouldReloadMessages) {
        scheduleMicrotaskSafe(() => {
          if (String(get().selectedId) !== String(partial.id)) return
          get().refresh({ silent: true })
        })
      }
    },

    patchLock: ({ conversa_id, locked_by }) => {
      const { selectedId } = get()
      if (String(selectedId) !== String(conversa_id)) return
      set({ lockedBy: locked_by ?? null })
    },

    limpar: () => {
      cancelConversationRequests()
      carregarConversaGeneration += 1
      discardPendingAnexar(null)
      clearConversaSessionCaches()
      set({
        selectedId: null,
        conversa: null,
        mensagens: [],
        tags: [],
        loading: false,
        loadError: null,
        cursor: null,
        cursorId: null,
        hasMore: true,
        loadingMore: false,
        lockedBy: null,
        atendimentos: [],
        atendimentosLoading: false,
        atendimentosLoadedFor: null,
        contactPresence: {},
      })
    },
  }
})

export function mergeMessageIntoListForTest(list, convId, msg) {
  const next = applyAnexarOneToList(Array.isArray(list) ? [...list] : [], convId, msg)
  return finalizeMensagensList(next)
}

// Ponte com o boot: `api/http.js` (401) e `push/swBridge.js` precisam disto sem
// IMPORTAR este módulo — ver src/runtime/sessionRuntime.js.
registrarLimpezaDeSessao("conversaStore", () => {
  clearConversaSessionCaches()
  useConversaStore.getState().limpar()
})
registrarLeitor("conversaSelecionada", () => useConversaStore.getState().selectedId)
