import { ehMensagemRespostaAusencia } from "../utils/respostaAusencia.js"
import { create } from "zustand"
import {
  chatListsStoreEquivalent,
  chatRowStoreMergeUnchanged,
  ultimaMensagemPreviewEqual,
} from "./chatListStoreCompare"
import { chatRowStableKey } from "./chatRowStableKey"
import { contactIdentitiesConflict } from "./chatContactIdentity"
import { getChatListSortTimestampMs, sortChatListByRecent, pickNewerMessage, applyNewerOptimisticMembershipTo } from "./chatListRowAtendimento"
import {
  CHAT_LIST_HIDDEN_CLOSED_TTL_MS,
  isClosedAttendancePatch,
  pruneHiddenClosedMap,
  shouldBlockHiddenClosedReinsert,
} from "./chatListQueryHelpers"
import { parseToDate } from "../utils/parseToDate.js"
import { registrarLimpezaDeSessao } from "../runtime/sessionRuntime.js"

function toStoreMsgTs(raw) {
  if (raw == null || raw === "") return 0
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0
  const d = parseToDate(raw)
  if (!d) return 0
  const t = d.getTime()
  return Number.isFinite(t) ? t : 0
}

/** Chave canônica para dedupe: conv id ou escopo instância + contato */
function canonicalKey(c) {
  return chatRowStableKey(c)
}

let chatsByIdIndexCache = { chats: null, byId: null, indexById: null }

export function getChatsByIdIndex(chats) {
  const arr = Array.isArray(chats) ? chats : []
  if (chatsByIdIndexCache.chats === arr && chatsByIdIndexCache.byId) return chatsByIdIndexCache
  const byId = new Map()
  const indexById = new Map()
  for (let i = 0; i < arr.length; i++) {
    const row = arr[i]
    if (row?.id == null) continue
    const key = String(row.id)
    if (byId.has(key)) continue
    byId.set(key, row)
    indexById.set(key, i)
  }
  chatsByIdIndexCache = { chats: arr, byId, indexById }
  return chatsByIdIndexCache
}

function sumUnreadMap(map) {
  let total = 0
  if (!map || typeof map !== "object") return 0
  for (const v of Object.values(map)) {
    const n = Number(v) || 0
    if (n > 0) total += n
  }
  return total
}

/** Rows só inicializam IDs desconhecidos antes do primeiro snapshot autorizado. */
function mergeUnreadFromChats(prevMap, chats, hydrated = false) {
  const next = { ...(prevMap && typeof prevMap === "object" ? prevMap : {}) }
  for (const c of chats || []) {
    if (c?.id == null) continue
    if (c.unread_count == null && c.unread == null) continue
    const key = String(c.id)
    const n = Math.max(0, Number(c.unread_count ?? c.unread) || 0)
    if (!hydrated && !Object.prototype.hasOwnProperty.call(next, key)) next[key] = n
  }
  return next
}

function patchUnreadMap(prevMap, conversaId, count) {
  const next = { ...(prevMap && typeof prevMap === "object" ? prevMap : {}) }
  const key = String(conversaId)
  const n = Math.max(0, Number(count) || 0)
  // Zero também é conhecido: um GET atrasado não pode desfazer uma leitura.
  next[key] = n
  return next
}

function syncUnreadRows(chats, map) {
  let mudou = false
  const next = chats.map((row) => {
    if (row?.id == null) return row
    const count = Math.max(0, Number(map[String(row.id)]) || 0)
    if (row.unread_count === count && (row.unread == null || row.unread === count)) return row
    mudou = true
    return { ...row, unread_count: count, ...(row.unread != null ? { unread: count } : {}) }
  })
  // Sem linha alterada, preserva a referência do array — evita re-render/invalidations em cascata.
  return mudou ? next : chats
}

function withUnreadTotal(chats, state) {
  const map = mergeUnreadFromChats(state.unreadById, chats, state.unreadHydrated)
  return { chats: syncUnreadRows(chats, map), unreadById: map, unreadTotal: sumUnreadMap(map) }
}

/** Debounce + teto: vários eventos socket seguidos → no máximo um GET /chats por janela */
let chatListResyncDebounceTimer = null
let chatListResyncMaxWaitTimer = null
let chatListResyncWindowStart = 0
const pendingResyncChatIds = new Set()
const CHAT_LIST_RESYNC_DEBOUNCE_MS = 180
const CHAT_LIST_RESYNC_MAX_WAIT_MS = 700

function rememberResyncChatId(opts = {}) {
  const raw = opts.chatId ?? opts.conversa_id
  if (raw == null || String(raw).trim() === "") return
  pendingResyncChatIds.add(String(raw))
}

function takePendingResyncChatIds() {
  const ids = [...pendingResyncChatIds]
  pendingResyncChatIds.clear()
  return ids
}

/** Ordena conversas por última mensagem/atividade DESC (mais recente no topo). */
function sortConversasByRecent(arr) {
  return sortChatListByRecent(arr)
}

/** Remove duplicatas: mantém a que tem telefone (não lid), ultima_atividade maior, nome/foto preenchidos */
function dedupeConversas(list) {
  if (!Array.isArray(list) || list.length === 0) return list
  const byKey = new Map()
  for (const c of list) {
    const key = canonicalKey(c)
    if (!key || key === "id-") {
      byKey.set(`uniq-${c?.id ?? Math.random()}`, c)
      continue
    }
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, c)
      continue
    }
    const hasPhone = (x) => {
      const t = x?.telefone ?? x?.numero ?? x?.phone ?? ""
      const s = String(t || "").trim()
      return s && !s.toLowerCase().startsWith("lid:")
    }
    const ts = (x) => getChatListSortTimestampMs(x)
    const hasName = (x) => !!(x?.contato_nome ?? x?.nome_contato_cache ?? x?.nome_grupo ?? "").trim()
    const hasFoto = (x) => !!(x?.foto_perfil ?? x?.foto_perfil_contato_cache ?? "").trim()
    let keep = c
    if (hasPhone(existing) && !hasPhone(c)) keep = existing
    else if (!hasPhone(existing) && hasPhone(c)) keep = c
    else if (ts(c) > ts(existing)) keep = c
    else if (ts(c) === ts(existing) && (hasName(c) || hasFoto(c)) && !(hasName(existing) && hasFoto(existing))) keep = c
    else keep = existing
    byKey.set(key, keep)
  }
  return Array.from(byKey.values())
}

export const useChatStore = create((set, get) => ({
  /* =========================================
     STATE
  ========================================= */
  chats: [],
  unreadTotal: 0,
  /** unread por conversa, independente da aba visível em `chats`. */
  unreadById: {},
  unreadHydrated: false,
  unreadRevision: 0,
  unreadRevisionById: {},
  unreadResetRevision: 0,
  loading: false,
  /** Incrementado após assumir/encerrar — ChatList rola ao topo (últimas conversas). */
  chatListScrollToTopNonce: 0,
  /**
   * Incrementado após eventos em tempo real que alteram fila / setor / atendente.
   * ChatList escuta e chama `load()` (lista da aba). Minha fila no chip vem de GET /chats/counts.
   */
  chatListResyncNonce: 0,
  /** Quando true, o próximo effect de resync em chatList ignora o throttle de 2,5s (ex.: reconnect). */
  chatListResyncForce: false,
  /** Conversas que motivaram o último resync — invalidação cirúrgica do cache de filtros. */
  chatListResyncChatIds: [],
  chatListOptimisticMutation: null,
  chatListOptimisticMutationNonce: 0,
  /** Pedido programático de troca de aba (ex.: "puxar conversa novamente" → minha_fila). */
  chatListTabRequest: null,
  chatListTabRequestClearSearch: false,
  chatListTabRequestResetScope: false,
  chatListTabRequestNonce: 0,
  /** id → { expiresAt } — encerrar otimista; o socket consulta antes de addChat. */
  chatListHiddenClosed: {},
  /** Aba/chip visível — o array `chats` é o recorte dessa aba, não a inbox global. */
  chatListActiveTab: "minha_fila",
  chatListSearchActive: false,
  chatListSearchDebounced: false,
  chatListAdminAtendenteFilterId: null,
  chatListPendentesFuncionarioIds: [],
  chatListDepartamentoFilter: "todos",
  chatListOnlyFinalizadasAusencia: false,
  chatListAguardandoClienteOnly: false,

  setChatListView: (view = {}) => {
    const prev = get()
    const tab = view.tab != null ? String(view.tab) : prev.chatListActiveTab
    const searchActive = view.searchActive === true
    const onlyFinalizadasAusencia = view.onlyFinalizadasAusencia ?? prev.chatListOnlyFinalizadasAusencia
    const aguardandoClienteOnly = view.aguardandoClienteOnly ?? prev.chatListAguardandoClienteOnly
    const hasSearchDebounced = Object.prototype.hasOwnProperty.call(view, "searchDebounced")
    const searchDebounced = hasSearchDebounced
      ? view.searchDebounced === true
      : prev.chatListSearchDebounced === true
    const hasAdmin = Object.prototype.hasOwnProperty.call(view, "adminAtendenteFilterId")
    const adminRaw = hasAdmin ? view.adminAtendenteFilterId : prev.chatListAdminAtendenteFilterId
    const adminAtendenteFilterId =
      adminRaw != null && String(adminRaw).trim() !== "" ? adminRaw : null
    const hasPendentes = Object.prototype.hasOwnProperty.call(view, "pendentesFuncionarioIds")
    const pendentesSrc = hasPendentes ? view.pendentesFuncionarioIds : prev.chatListPendentesFuncionarioIds
    const chatListPendentesFuncionarioIds = (Array.isArray(pendentesSrc) ? pendentesSrc : [])
      .map((x) => String(x))
      .filter(Boolean)
    const hasDept = Object.prototype.hasOwnProperty.call(view, "departamentoFilter")
    const deptRaw = hasDept ? view.departamentoFilter : prev.chatListDepartamentoFilter
    const chatListDepartamentoFilter =
      deptRaw != null && String(deptRaw).trim() !== "" ? String(deptRaw) : "todos"
    const samePendentes =
      chatListPendentesFuncionarioIds.length === (prev.chatListPendentesFuncionarioIds || []).length &&
      chatListPendentesFuncionarioIds.every((id, i) => id === String(prev.chatListPendentesFuncionarioIds[i] ?? ""))
    if (
      prev.chatListActiveTab === tab &&
      prev.chatListSearchActive === searchActive &&
      prev.chatListSearchDebounced === searchDebounced &&
      prev.chatListOnlyFinalizadasAusencia === onlyFinalizadasAusencia &&
      prev.chatListAguardandoClienteOnly === aguardandoClienteOnly &&
      String(prev.chatListAdminAtendenteFilterId ?? "") === String(adminAtendenteFilterId ?? "") &&
      samePendentes &&
      String(prev.chatListDepartamentoFilter || "todos") === chatListDepartamentoFilter
    ) {
      return
    }
    set({
      chatListActiveTab: tab,
      chatListSearchActive: searchActive,
      chatListSearchDebounced: searchDebounced,
      chatListOnlyFinalizadasAusencia: onlyFinalizadasAusencia,
      chatListAguardandoClienteOnly: aguardandoClienteOnly,
      chatListAdminAtendenteFilterId: adminAtendenteFilterId,
      chatListPendentesFuncionarioIds,
      chatListDepartamentoFilter,
    })
  },

  requestChatListScrollToTop: () =>
    set((s) => ({ chatListScrollToTopNonce: (s.chatListScrollToTopNonce || 0) + 1 })),

  requestChatListResync: (opts = {}) => {
    const force = opts?.force === true
    rememberResyncChatId(opts)
    const now = Date.now()
    if (!chatListResyncWindowStart) chatListResyncWindowStart = now

    const flushResync = () => {
      if (chatListResyncDebounceTimer) clearTimeout(chatListResyncDebounceTimer)
      if (chatListResyncMaxWaitTimer) clearTimeout(chatListResyncMaxWaitTimer)
      chatListResyncDebounceTimer = null
      chatListResyncMaxWaitTimer = null
      chatListResyncWindowStart = 0
      const chatIds = takePendingResyncChatIds()
      set((s) => ({
        chatListResyncNonce: (s.chatListResyncNonce || 0) + 1,
        chatListResyncForce: force === true ? true : s.chatListResyncForce === true,
        chatListResyncChatIds: chatIds,
      }))
    }

    if (force) {
      if (chatListResyncDebounceTimer) clearTimeout(chatListResyncDebounceTimer)
      if (chatListResyncMaxWaitTimer) clearTimeout(chatListResyncMaxWaitTimer)
      flushResync()
      return
    }

    if (chatListResyncDebounceTimer) clearTimeout(chatListResyncDebounceTimer)
    const elapsed = now - chatListResyncWindowStart
    const debounceDelay = Math.min(
      CHAT_LIST_RESYNC_DEBOUNCE_MS,
      Math.max(0, CHAT_LIST_RESYNC_MAX_WAIT_MS - elapsed)
    )
    chatListResyncDebounceTimer = setTimeout(flushResync, debounceDelay)

    if (!chatListResyncMaxWaitTimer) {
      chatListResyncMaxWaitTimer = setTimeout(flushResync, CHAT_LIST_RESYNC_MAX_WAIT_MS)
    }
  },

  emitChatListOptimisticMutation: (mutation) => {
    if (!mutation?.id) return
    const id = String(mutation.id)
    const reopen =
      mutation.type === "encerrar_conversa_revert" || mutation.type === "reabrir_conversa"
    const closed =
      mutation.type === "encerrar_conversa" || isClosedAttendancePatch(mutation.patch)
    set((s) => {
      const hidden = pruneHiddenClosedMap(s.chatListHiddenClosed)
      if (reopen) {
        delete hidden[id]
      } else if (closed && mutation.type !== "encerrar_conversa_revert") {
        hidden[id] = {
          expiresAt: Date.now() + CHAT_LIST_HIDDEN_CLOSED_TTL_MS,
          reason: "encerrar_conversa",
        }
      }
      return {
        chatListOptimisticMutation: mutation,
        chatListOptimisticMutationNonce: (s.chatListOptimisticMutationNonce || 0) + 1,
        chatListHiddenClosed: hidden,
      }
    })
  },

  /**
   * Pede à lista de conversas para trocar a aba ativa (a aba é estado local do
   * `useChatListFilterState`, que observa este nonce e aplica `setTab`).
   */
  requestChatListTab: (tab, opts = {}) => {
    const next = tab != null ? String(tab) : null
    if (!next) return
    const clearSearch = opts?.clearSearch === true
    // resetScope: também desfaz recortes que se sobrepõem à aba (filtro por atendente do
    // admin e pendência ativa) — senão "ir para a Minha fila" não mostraria a Minha fila.
    const resetScope = opts?.resetScope === true
    set((s) => ({
      chatListTabRequest: next,
      chatListTabRequestClearSearch: clearSearch,
      chatListTabRequestResetScope: resetScope,
      chatListTabRequestNonce: (s.chatListTabRequestNonce || 0) + 1,
      // Publica a visão de destino no mesmo tick. Socket/mutações otimistas que chegarem
      // antes do próximo render já avaliam a pertinência contra Minha fila, sem janela stale.
      chatListActiveTab: next,
      ...(clearSearch
        ? { chatListSearchActive: false, chatListSearchDebounced: false }
        : {}),
    }))
  },

  /* =========================================
     BASE
  ========================================= */
  setChats: (chats) => {
    const arr = typeof chats === "function" ? null : (chats || [])
    if (arr) {
      const next = sortConversasByRecent(dedupeConversas(arr))
      salvarListaOfflineAsync(next)
      set((state) => {
        if (chatListsStoreEquivalent(state.chats, next)) return state
        return withUnreadTotal(next, state)
      })
    } else {
      set((state) => {
        const next = sortConversasByRecent(dedupeConversas(chats(state.chats || []) || []))
        if (chatListsStoreEquivalent(state.chats, next)) return state
        salvarListaOfflineAsync(next)
        return withUnreadTotal(next, state)
      })
    }
  },
  setLoading: (loading) => {
    const next = !!loading
    if (get().loading === next) return
    set({ loading: next })
  },

  /** Adiciona ou atualiza conversa na lista (evita duplicar; remove "sem conversa" do mesmo cliente).
   * Ao mesclar com item existente, preserva contato_nome e foto_perfil se o payload não trouxer valor
   * (evita trocar nome/foto por "Conversa" e null em atualizações parciais via socket). */
  addChat: (chat) => {
    if (!chat?.id) return false
    if (shouldBlockHiddenClosedReinsert(get().chatListHiddenClosed, chat)) return false
    let chats = get().chats || []
    const idx = chats.findIndex(c => String(c.id) === String(chat.id))
    const existing = idx >= 0 ? chats[idx] : null
    // Preserva unread_count local quando o servidor não envia (ex.: resposta de fetchChatById) — evita zerar badge após nova_mensagem
    const hasServerUnread = chat.unread_count != null || chat.unread != null
    const unread = hasServerUnread
      ? Number(chat.unread_count ?? chat.unread) || 0
      : (existing
          ? Number(existing.unread_count ?? existing.unread) || 0
          : Math.max(0, Number(get().unreadById?.[String(chat.id)]) || 0))
    const merged = { ...chat, unread_count: unread }
    if (chat.cliente_id != null) {
      const chatInstance = chat?.whatsapp_instance_id ?? chat?.whatsappInstanceId ?? null
      chats = chats.filter((c) => {
        if (!c.sem_conversa || String(c.cliente_id) !== String(chat.cliente_id)) return true
        if (chatInstance == null) return false
        const rowInstance = c?.whatsapp_instance_id ?? c?.whatsappInstanceId ?? null
        return rowInstance != null && String(rowInstance) !== String(chatInstance)
      })
    }
    const nomeNorm = (v) => (v != null && String(v).trim() !== '' && String(v).trim().toLowerCase() !== 'name' ? String(v).trim() : null)
    const fotoNorm = (v) => (v != null && String(v).trim().startsWith('http') ? String(v).trim() : null)
    // NUNCA usar chatName/senderName — vêm da última mensagem e podem ser o nome do atendente (ex.: "Miguel") em msgs outbound
    const mergedNome = merged.contato_nome != null && merged.contato_nome !== '' ? merged.contato_nome
      : nomeNorm(merged.nome_contato_cache) ?? nomeNorm(merged.cliente?.nome) ?? nomeNorm(merged.clientes?.nome) ?? null
    const mergedFoto = merged.foto_perfil !== undefined && merged.foto_perfil != null ? merged.foto_perfil
      : fotoNorm(merged.foto_perfil_contato_cache) ?? fotoNorm(merged.cliente?.foto_perfil) ?? null
    const newIdx = chats.findIndex(c => String(c.id) === String(chat.id))
    if (newIdx >= 0) {
      const next = [...chats]
      const existing = next[newIdx]
      const nomeAtual = (existing.contato_nome || existing.nome || existing.nome_contato_cache || "").trim()
      const nomeNovo = (mergedNome || "").trim()
      // Mesma pessoa: não trocar um nome válido por vazio/"Conversa".
      // Pessoa diferente (cliente_id ou telefone): não reaproveitar nome/foto do card anterior.
      const identidadeTrocou = contactIdentitiesConflict(existing, merged)
      const manterNome = !identidadeTrocou && nomeAtual && nomeAtual !== "Conversa" && nomeAtual.toLowerCase() !== "conversa"
      const nomeGrupoValido = (v) => v != null && String(v).trim() !== "" && !String(v).toLowerCase().startsWith("lid:")
      const updated = {
        ...existing,
        ...merged,
        contato_nome: identidadeTrocou
          ? (nomeNovo && nomeNovo !== "Conversa" ? nomeNovo : null)
          : (manterNome ? nomeAtual : (nomeNovo && nomeNovo !== "Conversa" ? nomeNovo : existing.contato_nome ?? mergedNome)),
        nome_contato_cache: identidadeTrocou
          ? (nomeNovo && nomeNovo !== "Conversa" ? nomeNovo : null)
          : (merged.nome_contato_cache ?? existing.nome_contato_cache),
        cliente_nome: identidadeTrocou
          ? (nomeNovo && nomeNovo !== "Conversa" ? nomeNovo : null)
          : (merged.cliente_nome ?? existing.cliente_nome),
        foto_perfil: (() => {
          if (identidadeTrocou) {
            const next = mergedFoto != null ? String(mergedFoto).trim() : ""
            return next || null
          }
          const prev = existing.foto_perfil != null ? String(existing.foto_perfil).trim() : ""
          const next = mergedFoto != null ? String(mergedFoto).trim() : ""
          if (next.startsWith("http") && next !== prev) return next
          return prev || mergedFoto || existing.foto_perfil
        })(),
        foto_perfil_contato_cache: identidadeTrocou
          ? (mergedFoto || null)
          : (merged.foto_perfil_contato_cache ?? existing.foto_perfil_contato_cache),
        cliente: identidadeTrocou ? (merged.cliente ?? null) : (merged.cliente !== undefined ? merged.cliente : existing.cliente),
        clientes: identidadeTrocou ? (merged.clientes ?? null) : (merged.clientes !== undefined ? merged.clientes : existing.clientes),
        nome_grupo: nomeGrupoValido(merged.nome_grupo) ? merged.nome_grupo : (existing.nome_grupo ?? merged.nome_grupo),
        foto_grupo: (merged.foto_grupo && String(merged.foto_grupo).trim().startsWith("http")) ? merged.foto_grupo : (existing.foto_grupo ?? merged.foto_grupo),
        // Preservar metadados quando payload é parcial (envio otimista)
        telefone: merged.telefone !== undefined ? merged.telefone : existing.telefone,
        telefone_exibivel: merged.telefone_exibivel !== undefined ? merged.telefone_exibivel : existing.telefone_exibivel,
      }
      applyNewerOptimisticMembershipTo(updated, chat, existing)
      next[newIdx] = updated
      const sorted = sortConversasByRecent(dedupeConversas(next))
      if (chatListsStoreEquivalent(chats, sorted)) return false
      set((state) => withUnreadTotal(sorted, state))
      return true
    } else {
      const newChat = {
        ...merged,
        contato_nome: mergedNome ?? merged.contato_nome ?? undefined,
        foto_perfil: mergedFoto ?? merged.foto_perfil ?? undefined
      }
      set((state) => withUnreadTotal(
        sortConversasByRecent(dedupeConversas([newChat, ...chats])),
        state
      ))
      return true
    }
  },

  /* =========================================
     🔥 PATCH GENÉRICO (usado pelo socket)
     conversa_atualizada: merge defensivo — nunca sobrescrever com undefined ou string vazio
     ultima_mensagem: usa payload.ultima_mensagem para preview (sem refetch)
  ========================================= */
  /**
   * @param {object} partial
   * @param {{ authoritativeStatus?: boolean }} [opts] authoritativeStatus: o patch é um evento
   *   AUTORITATIVO do servidor (conversa_encerrada / reaberta / transferida / atribuída). Ele vence
   *   o "status otimista" local — ver o comentário em applyNewerOptimisticMembershipTo abaixo.
   * @returns {boolean} false se nada mudou na lista; true se aplicou patch
   */
  updateChat: (partial, opts = {}) => {
    if (!partial?.id) return false

    const chats = get().chats || []
    const idx = getChatsByIdIndex(chats).indexById.get(String(partial.id))

    // NUNCA adicionar conversa nova via socket — evita vazamento entre setores
    if (idx == null) return false

    const next = [...chats]
    const cur = next[idx]
    const merged = { ...cur }

    // conversa_atualizada: merge defensivo — nunca sobrescrever com undefined ou string vazio
    // telefone e cliente_id vêm ao enviar msg para deduplicação estável
    const skipKeys = new Set(["contato_nome", "nome_contato_cache", "foto_perfil", "nome_grupo", "foto_grupo"])
    const isEmptyStr = (v) => typeof v === "string" && v.trim() === ""
    for (const k of Object.keys(partial)) {
      if (k === "id" || skipKeys.has(k)) continue
      const v = partial[k]
      if (v === undefined) continue
      if (isEmptyStr(v) && cur[k] != null && !isEmptyStr(cur[k])) continue
      merged[k] = v
    }
    if (partial.nome_contato_cache != null && String(partial.nome_contato_cache).trim() !== "") {
      merged.contato_nome = partial.nome_contato_cache
      merged.nome_contato_cache = partial.nome_contato_cache
    } else if (partial.contato_nome != null && String(partial.contato_nome).trim() !== "") {
      merged.contato_nome = partial.contato_nome
      merged.nome_contato_cache = partial.nome_contato_cache ?? partial.contato_nome
    }
    if (partial.foto_perfil != null && String(partial.foto_perfil).trim() !== "") {
      const nextFoto = String(partial.foto_perfil).trim()
      const nextFotoOk = nextFoto.startsWith("http")
      const curFoto = cur.foto_perfil != null ? String(cur.foto_perfil).trim() : ""
      // Anti-flicker: não limpar. Troca URL http diferente (foto corrigida / contato_atualizado).
      if (nextFotoOk && nextFoto !== curFoto) {
        merged.foto_perfil = nextFoto
        merged.foto_perfil_contato_cache = partial.foto_perfil_contato_cache ?? nextFoto
      } else if (!curFoto.startsWith("http")) {
        merged.foto_perfil = partial.foto_perfil
        merged.foto_perfil_contato_cache = partial.foto_perfil_contato_cache ?? partial.foto_perfil
      }
    } else if (partial.foto_perfil_contato_cache != null && String(partial.foto_perfil_contato_cache).trim() !== "") {
      const curCacheOk =
        (cur.foto_perfil != null && String(cur.foto_perfil).trim().startsWith("http")) ||
        (cur.foto_perfil_contato_cache != null && String(cur.foto_perfil_contato_cache).trim().startsWith("http"))
      if (!curCacheOk) {
        merged.foto_perfil_contato_cache = partial.foto_perfil_contato_cache
        merged.foto_perfil = merged.foto_perfil || partial.foto_perfil_contato_cache
      }
    }
    // cliente_id ou telefone de outra pessoa: o nome/foto que já estavam no card não podem permanecer.
    if (contactIdentitiesConflict(cur, partial)) {
      const nomeTroca = (partial.nome_contato_cache != null && String(partial.nome_contato_cache).trim() !== "")
        ? String(partial.nome_contato_cache).trim()
        : (partial.contato_nome != null && String(partial.contato_nome).trim() !== "" ? String(partial.contato_nome).trim() : "")
      merged.contato_nome = nomeTroca || null
      merged.nome_contato_cache = nomeTroca || null
      merged.cliente_nome = nomeTroca || null
      const fotoTroca = (partial.foto_perfil != null && String(partial.foto_perfil).trim() !== "")
        ? String(partial.foto_perfil).trim()
        : (partial.foto_perfil_contato_cache != null && String(partial.foto_perfil_contato_cache).trim() !== ""
          ? String(partial.foto_perfil_contato_cache).trim()
          : "")
      merged.foto_perfil = fotoTroca || null
      merged.foto_perfil_contato_cache = fotoTroca || null
      merged.cliente = partial.cliente !== undefined ? partial.cliente : null
      merged.clientes = partial.clientes !== undefined ? partial.clientes : null
    }
    // Grupos: nunca sobrescrever nome_grupo/foto_grupo com vazio
    if (partial.nome_grupo != null && String(partial.nome_grupo).trim() !== "" && !String(partial.nome_grupo).toLowerCase().startsWith("lid:")) {
      merged.nome_grupo = partial.nome_grupo
    } else if ((!partial.nome_grupo || String(partial.nome_grupo || "").trim() === "") && (cur.nome_grupo != null && String(cur.nome_grupo).trim() !== "")) {
      merged.nome_grupo = cur.nome_grupo
    }
    if (partial.foto_grupo != null && String(partial.foto_grupo).trim().startsWith("http")) {
      merged.foto_grupo = partial.foto_grupo
    } else if (!partial.foto_grupo && cur.foto_grupo) {
      merged.foto_grupo = cur.foto_grupo
    }

    // ultima_mensagem_preview: só preview na lista — NUNCA adicionar às mensagens (não tem id)
    if (partial.ultima_mensagem_preview != null) {
      merged.ultima_mensagem_preview = partial.ultima_mensagem_preview
      merged.ultima_mensagem = partial.ultima_mensagem_preview
      if (partial.ultima_mensagem_preview?.criado_em) merged.ultima_atividade = partial.ultima_mensagem_preview.criado_em
    }
    // ultima_mensagem: se vier sem id, tratar como preview (retrocompatibilidade)
    if (partial.ultima_mensagem != null) {
      if (partial.ultima_mensagem.id != null && partial.ultima_mensagem.id !== "") {
        merged.ultima_mensagem = partial.ultima_mensagem
        if (partial.ultima_mensagem?.criado_em) merged.ultima_atividade = partial.ultima_mensagem.criado_em
      } else {
        merged.ultima_mensagem_preview = partial.ultima_mensagem
        merged.ultima_mensagem = partial.ultima_mensagem
        if (partial.ultima_mensagem?.criado_em) merged.ultima_atividade = partial.ultima_mensagem.criado_em
      }
    }
    if (partial.ultima_atividade != null) merged.ultima_atividade = partial.ultima_atividade

    const ultimaMerged = pickNewerMessage(
      cur.ultima_mensagem,
      merged.ultima_mensagem,
      cur.ultima_mensagem_preview,
      merged.ultima_mensagem_preview
    )
    if (ultimaMerged) {
      merged.ultima_mensagem = ultimaMerged
      merged.ultima_mensagem_preview = ultimaMerged
    }
    const actMs = Math.max(getChatListSortTimestampMs(cur), getChatListSortTimestampMs(merged))
    if (actMs > 0) merged.ultima_atividade = new Date(actMs).toISOString()

    if (partial.tem_novas_mensagens === true) {
      merged.tem_novas_mensagens = true
      merged.lida = false
    }
    if (partial.exibir_badge_aberta !== undefined) merged.exibir_badge_aberta = !!partial.exibir_badge_aberta
    if ("reaberta_por_falta_interacao" in partial) {
      merged.reaberta_por_falta_interacao = partial.reaberta_por_falta_interacao === true
    }
    if ("reaberta_falta_interacao_em" in partial) {
      merged.reaberta_falta_interacao_em = partial.reaberta_falta_interacao_em ?? null
      merged.reaberta_por_falta_interacao = Boolean(partial.reaberta_falta_interacao_em)
    }
    if (Array.isArray(partial.tags)) merged.tags = partial.tags
    if ("tem_novas_mensagens_em_atendimento" in partial) {
      merged.tem_novas_mensagens_em_atendimento = partial.tem_novas_mensagens_em_atendimento
    }

    // Setor / responsável: merge explícito — null limpa (não usar ?? com valor antigo)
    if ("departamento_id" in partial) merged.departamento_id = partial.departamento_id
    if ("atendente_id" in partial) merged.atendente_id = partial.atendente_id
    if ("atendente_nome" in partial) merged.atendente_nome = partial.atendente_nome
    if ("departamento" in partial) merged.departamento = partial.departamento
    if ("departamento_id" in partial && partial.departamento_id == null) {
      merged.setor = null
      merged.departamento = null
      merged.departamentos = null
    }

    // O carimbo `ui_status_optimistic_at` de uma ação LOCAL (assumir, enviar mensagem, aguardar…)
    // não expira e protege o status contra GET/evento atrasado. Um evento AUTORITATIVO do servidor
    // não traz carimbo, então perdia para ele: quem tinha enviado mensagem na conversa neste
    // aparelho e a via ser encerrada em OUTRO aparelho (o mesmo usuário no celular/computador, ou
    // outra pessoa) recebia o conversa_encerrada e o card voltava a "Em atendimento" — o
    // encerramento "não valia para todos". Evento autoritativo aplica o status do servidor.
    if (opts?.authoritativeStatus !== true) {
      applyNewerOptimisticMembershipTo(merged, partial, cur)
    }

    // Merge sem mudança visível: nada a aplicar. (O probe antigo ordenava a lista inteira
    // só para concluir o mesmo "return false" — content igual ⇒ nenhum caminho abaixo altera o estado.)
    if (chatRowStoreMergeUnchanged(cur, merged)) return false

    next[idx] = merged
    const tsUnchanged = getChatListSortTimestampMs(cur) === getChatListSortTimestampMs(merged)
    const sorted = tsUnchanged ? next : sortConversasByRecent(next)
    if (chatListsStoreEquivalent(chats, sorted)) return false
    set((state) => withUnreadTotal(sorted, state))
    return true
  },

  /** Rename explícito do atendente — sempre sobrescreve o nome visível (lista + header). */
  renameChatContact: (conversaId, nome) => {
    const n = String(nome || "").trim()
    if (conversaId == null || conversaId === "" || !n) return false
    const chats = get().chats || []
    const idx = getChatsByIdIndex(chats).indexById.get(String(conversaId))
    if (idx == null) return false
    const cur = chats[idx]
    const sameName =
      String(cur?.contato_nome || "").trim() === n &&
      String(cur?.nome_contato_cache || "").trim() === n &&
      String(cur?.cliente_nome || "").trim() === n &&
      String(cur?.cliente?.nome || "").trim() === n
    if (sameName) return false
    const next = [...chats]
    next[idx] = {
      ...cur,
      contato_nome: n,
      nome_contato_cache: n,
      cliente_nome: n,
      ...(cur?.cliente ? { cliente: { ...cur.cliente, nome: n } } : {}),
      ...(cur?.clientes ? { clientes: { ...cur.clientes, nome: n } } : {}),
    }
    set((state) => withUnreadTotal(next, state))
    return true
  },

  /** Atualiza nome/foto — SÓ quando vazios. Nome é imutável: nunca trocar o existente. */
  updateChatContato: (conversa_id, { contato_nome, foto_perfil }) => {
    if (conversa_id == null) return
    const chats = get().chats || []
    const idx = chats.findIndex(c => String(c.id) === String(conversa_id))
    if (idx === -1) return
    const cur = chats[idx]
    const patch = {}
    if (contato_nome != null && String(contato_nome).trim() !== "" && (!cur?.contato_nome || !String(cur.contato_nome).trim()))
      patch.contato_nome = contato_nome
    if (foto_perfil != null && String(foto_perfil).trim() !== "" && (!cur?.foto_perfil || !String(cur.foto_perfil).trim()))
      patch.foto_perfil = foto_perfil
    if (Object.keys(patch).length === 0) return
    const next = [...chats]
    next[idx] = { ...cur, ...patch, nome_contato_cache: patch.contato_nome ?? cur.nome_contato_cache }
    set((state) => withUnreadTotal(sortConversasByRecent(next), state))
  },

  /** Só preenche nome/foto quando vazio — evita sobrescrever com dados inconsistentes */
  updateChatContatoSeVazio: (conversa_id, { contato_nome, foto_perfil }) => {
    if (conversa_id == null) return
    const chats = get().chats || []
    const idx = chats.findIndex(c => String(c.id) === String(conversa_id))
    if (idx === -1) return
    const cur = chats[idx]
    const patch = {}
    if (contato_nome != null && (!cur?.contato_nome || !String(cur.contato_nome).trim())) patch.contato_nome = contato_nome
    if (foto_perfil != null && (!cur?.foto_perfil || !String(cur.foto_perfil).trim())) patch.foto_perfil = foto_perfil
    if (Object.keys(patch).length === 0) return
    const next = [...chats]
    next[idx] = { ...cur, ...patch }
    set((state) => withUnreadTotal(next, state))
  },

  /* =========================================
     TAGS
  ========================================= */
  adicionarTag: (conversa_id, tag) =>
    set((state) => {
      const cur = getChatByIdFromStore(conversa_id, state.chats)
      // Noop: conversa fora da lista ou tag já presente — não recriar o array/linha.
      if (!cur || (cur.tags || []).some((t) => String(t.id) === String(tag?.id))) return state
      return withUnreadTotal(state.chats.map(c =>
        String(c.id) === String(conversa_id)
          ? { ...c, tags: [...(c.tags || []), tag] }
          : c
      ), state)
    }),

  removerTag: (conversa_id, tag_id) =>
    set((state) => {
      const cur = getChatByIdFromStore(conversa_id, state.chats)
      if (!cur || !(cur.tags || []).some((t) => String(t.id) === String(tag_id))) return state
      return withUnreadTotal(state.chats.map(c =>
        String(c.id) === String(conversa_id)
          ? { ...c, tags: (c.tags || []).filter(t => String(t.id) !== String(tag_id)) }
          : c
      ), state)
    }),

  /* =========================================
     🔥 MENSAGEM / PREVIEW
  ========================================= */
  setUltimaMensagem: (conversa_id, msg) =>
    set((state) => {
      const idx = getChatsByIdIndex(state.chats).indexById.get(String(conversa_id))
      if (idx == null) return state
      const cur = state.chats[idx]
      const prevUm = cur?.ultima_mensagem
      if (prevUm && ultimaMensagemPreviewEqual(prevUm, msg)) {
        return state
      }
      const atividade = msg?.criado_em || cur.ultima_atividade
      const atividadeChanged = String(cur.ultima_atividade ?? "") !== String(atividade ?? "")
      const dirOut =
        (msg?.direcao === "out" || msg?.fromMe === true || String(msg?.direcao || "").toLowerCase() === "outbound") &&
        !ehMensagemRespostaAusencia(msg)
      const mergedRow = {
        ...cur,
        ultima_mensagem: msg,
        ultima_mensagem_preview: msg,
        ultima_atividade: atividade,
        ...(dirOut ? { tem_novas_mensagens_em_atendimento: false } : {}),
      }
      const next = [...state.chats]
      next[idx] = mergedRow
      if (!atividadeChanged) {
        return withUnreadTotal(next, state)
      }
      const sorted = sortConversasByRecent(next)
      if (chatListsStoreEquivalent(state.chats, sorted)) return state
      return withUnreadTotal(sorted, state)
    }),

  /* =========================================
     🔥 ORDENAR (TotalChat behavior)
     sobe conversa quando recebe msg — em um único set() evita "piscar"
  ========================================= */
  bumpChatToTop: (conversa_id) => {
    const chats = get().chats || []
    const idx = getChatsByIdIndex(chats).indexById.get(String(conversa_id))
    if (idx == null) return

    // Reordena por última mensagem (WhatsApp), em vez de forçar índice 0 —
    // evita conversa mais antiga no topo quando o bump não atualizou o timestamp.
    const sorted = sortConversasByRecent(chats)
    if (chatListsStoreEquivalent(chats, sorted)) return
    set((state) => withUnreadTotal(sorted, state))
  },

  /** Atualiza ultima_mensagem E move para o topo em uma única operação — evita contato "sumir" */
  setUltimaMensagemEBump: (conversa_id, msg, rowPatch = null) => {
    set((state) => {
      const chats = state.chats || []
      const idx = getChatsByIdIndex(chats).indexById.get(String(conversa_id))
      if (idx == null) return state
      const cur = chats[idx]
      const isOptimistic =
        msg?.client_temp_id != null ||
        msg?.tempId != null ||
        msg?.temp_id != null
      const candidate = msg ? { ...(cur.ultima_mensagem || {}), ...msg } : cur.ultima_mensagem
      const curTs = toStoreMsgTs(cur?.ultima_mensagem?.criado_em)
      const nextTs = toStoreMsgTs(candidate?.criado_em)
      const useCandidate =
        !cur?.ultima_mensagem ||
        isOptimistic ||
        !Number.isFinite(curTs) ||
        !Number.isFinite(nextTs) ||
        nextTs >= curTs
      const mergedUm = useCandidate ? candidate : cur.ultima_mensagem
      const atividadeMs = Math.max(
        getChatListSortTimestampMs({ ...cur, ultima_mensagem: mergedUm, ultima_mensagem_preview: mergedUm }),
        toStoreMsgTs(msg?.criado_em)
      )
      const atividade = atividadeMs > 0 ? new Date(atividadeMs).toISOString() : cur.ultima_atividade
      const dirOut =
        (mergedUm?.direcao === "out" ||
          mergedUm?.fromMe === true ||
          String(mergedUm?.direcao || "").toLowerCase() === "outbound") &&
        !ehMensagemRespostaAusencia(mergedUm)
      const extra = rowPatch && typeof rowPatch === "object" ? rowPatch : {}
      const next = chats.slice()
      next[idx] = {
        ...cur,
        ultima_mensagem: mergedUm,
        ultima_mensagem_preview: mergedUm,
        ultima_atividade: atividade,
        ...(dirOut ? { tem_novas_mensagens_em_atendimento: false } : {}),
        ...extra,
      }
      const prevTs = getChatListSortTimestampMs(cur)
      const nextSortTs = getChatListSortTimestampMs(next[idx])
      const sorted = prevTs === nextSortTs ? next : sortConversasByRecent(next)
      if (chatListsStoreEquivalent(state.chats, sorted)) return state
      return withUnreadTotal(sorted, state)
    })
  },

  /* =========================================
     🔥 UNREAD (PADRÃO BACKEND)
     usa unread_count (não unread). Total global vem de unreadById,
     não da soma da aba visível.
  ========================================= */
  /** Snapshot completo: IDs ausentes têm zero; nunca depende da aba carregada. */
  applyUnreadSnapshot: (snapshot, expectedRevision) => {
    const current = get()
    if (expectedRevision < current.unreadResetRevision) return false
    const unreadById = {}
    for (const [id, value] of Object.entries(snapshot || {})) {
      const count = Number(value)
      if (Number.isFinite(count) && count > 0) unreadById[id] = count
    }
    // Preserva leituras/incrementos locais posteriores ao início do GET sem bloquear
    // a atualização das outras conversas durante uma rajada na thread aberta.
    for (const [id, revision] of Object.entries(current.unreadRevisionById)) {
      if (revision > expectedRevision) unreadById[id] = Number(current.unreadById[id]) || 0
    }
    set((state) => ({
      unreadById,
      unreadTotal: sumUnreadMap(unreadById),
      unreadHydrated: true,
      chats: syncUnreadRows(state.chats, unreadById),
    }))
    return current.unreadRevision === expectedRevision
  },

  setUnread: (conversa_id, count) =>
    set((state) => {
      const key = String(conversa_id)
      const n = Math.max(0, Number(count) || 0)
      // Noop: contagem já conhecida com o mesmo valor e rows já sincronizadas.
      // Evita subir unreadRevision (que dispara GET /chats/counts?unread=1) sem mudança real.
      if (
        state.unreadById?.[key] === n &&
        syncUnreadRows(state.chats, state.unreadById) === state.chats
      ) {
        return state
      }
      const unreadById = patchUnreadMap(state.unreadById, conversa_id, count)
      return {
        unreadById,
        unreadTotal: sumUnreadMap(unreadById),
        unreadRevision: state.unreadRevision + 1,
        unreadRevisionById: { ...state.unreadRevisionById, [String(conversa_id)]: state.unreadRevision + 1 },
        chats: syncUnreadRows(state.chats, unreadById),
      }
    }),

  incUnread: (conversa_id, inc = 1) => {
    const delta = Number(inc) || 0
    if (delta) get().setUnread(conversa_id, (Number(get().unreadById[String(conversa_id)]) || 0) + delta)
  },

  /** Incremento local explícito; eventos socket reconciliam o snapshot autorizado. */
  incUnreadComBadge: (conversa_id, inc = 1) => {
    if (!(Number(inc) || 0)) return
    get().incUnread(conversa_id, inc)
    get().updateChat({ id: conversa_id, tem_novas_mensagens: true, lida: false })
  },

  clearUnread: (conversa_id) => get().setUnread(conversa_id, 0),
  /* =========================================
     🔥 REMOVER CHAT (opcional futuro)
  ========================================= */
  removeChat: (conversa_id) =>
    set((state) => {
      const next = state.chats.filter(c => String(c.id) !== String(conversa_id))
      // Noop: id não estava na lista — evita recriar o array e re-renderizar assinantes.
      if (next.length === state.chats.length) return state
      return withUnreadTotal(next, state)
    }),

  /* =========================================
     RESET
  ========================================= */
  limpar: () => {
    pendingResyncChatIds.clear()
    set({
      chats: [],
      unreadTotal: 0,
      unreadById: {},
      unreadHydrated: false,
      unreadRevision: get().unreadRevision + 1,
      unreadRevisionById: {},
      unreadResetRevision: get().unreadRevision + 1,
      loading: false,
      chatListResyncNonce: 0,
      chatListResyncForce: false,
      chatListResyncChatIds: [],
      chatListOptimisticMutation: null,
      chatListOptimisticMutationNonce: 0,
      chatListTabRequest: null,
      chatListTabRequestClearSearch: false,
      chatListTabRequestResetScope: false,
      chatListTabRequestNonce: 0,
      chatListHiddenClosed: {},
    })
  },
}))

export function getChatByIdFromStore(id, chats) {
  if (id == null || id === "") return null
  const arr = chats ?? useChatStore.getState().chats
  return getChatsByIdIndex(arr).byId.get(String(id)) ?? null
}


/* =========================================
   LISTA OFFLINE (snapshot em IndexedDB)
   Import DINÂMICO de offlineSnapshots: evita ciclo de eval
   chatsStore → offlineSnapshots → authStore → chatsStore.
========================================= */
let _salvarSnapshotListaFn = null
function salvarListaOfflineAsync(chats) {
  if (typeof window === "undefined" || !Array.isArray(chats) || !chats.length) return
  // Aba corrente acompanha o snapshot: permite trocar de filtro OFFLINE para abas já
  // visitadas online. Durante uma troca de aba com load em voo, as linhas antigas podem
  // ser gravadas por instantes sob a aba nova — o load que conclui regrava certo.
  let tab = null
  try { tab = useChatStore.getState().chatListActiveTab || null } catch (_) { /* boot */ }
  if (_salvarSnapshotListaFn) {
    try { _salvarSnapshotListaFn(chats, tab) } catch (_) { /* best-effort */ }
    return
  }
  void import("../conversa/offlineSnapshots.js")
    .then((m) => {
      _salvarSnapshotListaFn = m.salvarSnapshotLista
      try { _salvarSnapshotListaFn(chats, tab) } catch (_) { /* best-effort */ }
    })
    .catch(() => {})
}

// F5 SEM conexão: hidrata a lista a partir do snapshot (apenas se continuar vazia —
// qualquer fetch que chegue primeiro vence; o merge normal segue valendo ao reconectar).
if (typeof window !== "undefined" && typeof navigator !== "undefined" && navigator.onLine === false) {
  setTimeout(() => {
    void import("../conversa/offlineSnapshots.js")
      .then(async ({ carregarSnapshotLista }) => {
        if ((useChatStore.getState().chats || []).length > 0) return
        const snap = await carregarSnapshotLista()
        if (snap?.chats?.length && (useChatStore.getState().chats || []).length === 0) {
          useChatStore.getState().setChats(snap.chats)
        }
      })
      .catch(() => {})
  }, 300)
}

// Ponte com o boot — ver src/runtime/sessionRuntime.js.
registrarLimpezaDeSessao("chatsStore", () => {
  useChatStore.getState().limpar()
})
