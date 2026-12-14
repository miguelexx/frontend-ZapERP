import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { lazyWithRetry as lazy } from "../runtime/lazyWithRetry";
import { TriangleAlert } from "lucide-react";
import { shallow } from "zustand/shallow";
import { useMatchMedia } from "../hooks/useMatchMedia";
import {
  fetchChats,
  fetchChatsPages,
  fetchMinhaFilaChatsCompleto,
  fetchMinhaFilaChatsProgressivo,
  fetchChatsProgressivo,
  CHAT_LIST_PRESERVE_MAX_PAGES,
  fetchChatCounts,
  getChatsPageMeta,
  abrirConversaCliente,
  abrirConversaPorTelefone,
  postFinalizacaoAusenciaLote,
} from "./chatService";
import {
  takePrefetchedDefaultChatList,
  takePrefetchedDefaultChatListPrimeiraPagina,
} from "./prefetchDefaultChatList";
import { useChatStore } from "./chatsStore";
import { useConversaStore } from "../conversa/conversaStore";
import { listarTags } from "../api/tagService";
import { useAuthStore } from "../auth/authStore";
import { isSupervisorOrAdmin, canCriarOrcamento } from "../auth/permissions";
import {
  isGroupConversation,
  getStatusAtendimentoEffective,
  isClosedAttendance,
} from "../utils/conversaUtils";
import api from "../api/http";
import { useNavigate, useLocation } from "react-router-dom";
import { useNotificationStore } from "../notifications/notificationStore";
import ConfirmDialog from "../components/feedback/ConfirmDialog";
import "../components/feedback/empty-state.css";
import "../components/feedback/skeleton.css";
import "../components/ui/button.css";
import "./chatList.css";
import "./chatList.chips-premium.css";
/* Linhas planas (todos os utilizadores) — depois das duas de cima. */
import "./chatList.flat.css";
/* Pele WhatsApp do modo simples — por último, para ficar por cima das três. */
import "./chatList.whatsapp.css";
import "../styles/zap-animations.css";
import NovoContatoModal from "./NovoContatoModal";
import { OPEN_CONVERSA_BY_PHONE_EVENT, consumirAberturaPendente } from "./openConversaByPhoneBridge";
import { ZAPERP_FOCUS_CHAT_SEARCH_EVENT } from "../atendimento/atendimentoUiEvents";
import { getDisplayName, pickPreferredAvatarUrl } from "./chatListDisplay";
import { contactIdentitiesConflict } from "./chatContactIdentity";
/**
 * Orçamento WM avulso (balcão): o MESMO drawer da conversa, montado aqui sem conversa aberta.
 * `lazy` pelo mesmo motivo do painel de produtos — chunk só desce quando o módulo está ligado e
 * alguém clica. Modo avulso: `conversaId=null`, sem `clienteNomeSugerido` e sem `onEnviarAoCliente`.
 */
const OrcamentoDrawer = lazy(() => import("../conversa/orcamento/OrcamentoDrawer"));
export { getDisplayName };
import {
  sortChatListByRecent,
  mergeChatRowListaAtividade,
  applyNewerOptimisticMembershipTo,
} from "./chatListRowAtendimento";
import { isUsuarioSetorFinanceiro } from "../utils/financeiroSector";
import { useAdminAtendenteFilter } from "./useAdminAtendenteFilter";
import { scheduleAfterInitialPaint } from "./scheduleAfterInitialPaint";
import {
  buildChatListFiltersScopeKey,
  getChatListFiltersDataCache,
  hydrateChatListFiltersFromSession,
  loadChatListAtendentesOnce,
  loadChatListFiltersDataOnce,
  setChatListFiltersScope,
} from "./chatListFiltersData";
import {
  hydrateChatListRowsForFilterFromSession,
  hydrateChatListSidebarFromSession,
  persistChatListSidebarToSession,
  persistChatListRowsForFilterToSession,
  removeChatIdFromFilterRowCaches,
  getChatListRowsCacheRevision,
} from "./chatListSidebarCache";
import {
  resetAuxBadgeRequestsForScope,
  runAuxBadgeFetch,
} from "./chatListAuxBadgeRequests";
import ChatListBody from "./ChatListBody";
import ChatListHeaderBar from "./ChatListHeaderBar";
import ChatListAdvancedFiltersPanel from "./ChatListAdvancedFiltersPanel";
import { useWhatsappInstancesStore } from "./whatsappInstancesStore";
import { useMinhasPendencias } from "./hooks/useMinhasPendencias";
import { useWhatsappInstanceStatus } from "./hooks/useWhatsappInstanceStatus";
import { useChatListFilterState } from "./hooks/useChatListFilterState";
import { useChatListResync } from "./hooks/useChatListResync";
import { useChatListPagination } from "./hooks/useChatListPagination";
import { markPushEntryReady } from "../push/deferredPushSync";
import { getClientesPendentesSupervisao, getResumoSupervisao } from "../api/supervisaoService";
import {
  clearConversation,
  deleteConversation,
  resultadoExclusaoNoWhatsapp,
  toggleBlockContact,
  rememberContactBlockState,
} from "./conversationActionsService";
import { friendlyApiError } from "../utils/friendlyApiError";
import {
  isAppAdmin,
  countDistinctConversas,
  TABS_HIDE_OPTIMISTIC_CLOSED,
  shouldHideOptimisticClosedFromTab,
  shouldRemoveChatFromViewerList,
  shouldInsertChatRowInActiveList,
  isClosedAttendancePatch,
  conversaPertenceAMinhaFila,
  getOptimisticRemovedRow,
  pruneExpiredOptimisticRemoved,
  sortChatRowsByOrder,
  dedupeChatRowsByStableKey,
  mergeActiveTabBackgroundRows,
  buildChatListPageState,
  buildCountsQueryParams,
  buildChatListFetchParams,
  buildActiveChatListViewFromStore,
  getAdminAtendenteFilterScope,
  isAbortError,
  isNetworkError,
  chatRowChipCountKeys,
  applyChatFilterCountsDelta,
} from "./chatListQueryHelpers";

/** Admin UI (filtro lateral por funcionário): aceita role/perfil legado. */
const CONFIRM_LOTE_AUSENCIA = "FINALIZAR_LOTE_AUSENCIA_CLIENTE";
const MOBILE_SECONDARY_REFRESH_DELAY_MS = 2800;
const MOBILE_COUNTS_DELAY_MS = 2600;
const MOBILE_FILTERS_BOOT_DELAY_MS = 3600;
const MOBILE_FILTERS_PREWARM_DELAY_MS = 5200;
const MOBILE_SUPERVISAO_POLL_DELAY_MS = 6000;
const MOBILE_PENDENCIAS_INITIAL_DELAY_MS = 2600;
const MOBILE_PENDENCIAS_RESYNC_DELAY_MS = 1400;
const OPTIMISTIC_MINHA_FILA_REMOVE_TTL_MS = 90_000;

/** Filas menores que "Todas/Hoje": 1ª página na hora, resto em background. */
const PROGRESSIVE_QUEUE_TABS = new Set([
  "em_atendimento",
  "aguardando_cliente",
  "aguardando_atendente",
  "pagamentos_pendentes",
  "em_atraso",
]);

function progressiveQueueTabCount(tab, counts, fallbacks = {}) {
  const c = counts && typeof counts === "object" ? counts : {};
  if (tab === "em_atendimento") return Number(c.em_atendimento ?? fallbacks.emAtendimento) || 0;
  if (tab === "aguardando_cliente") return Number(c.aguardando_cliente ?? fallbacks.aguardandoCliente) || 0;
  if (tab === "aguardando_atendente") return Number(c.aguardando_atendente) || 0;
  if (tab === "pagamentos_pendentes") return Number(c.pagamentos_pendentes ?? fallbacks.pagamentosPendentes) || 0;
  if (tab === "em_atraso") return Number(c.em_atraso ?? fallbacks.emAtraso) || 0;
  return 0;
}

/** IDs de conversas individuais em atendimento (para assistente de lote por ausência). */
function collectEmAtendimentoIdsFromChats(list, max = 50) {
  return (Array.isArray(list) ? list : [])
    .filter((c) => !isGroupConversation(c) && c?.id && !c.sem_conversa)
    .filter((c) => getStatusAtendimentoEffective(c) === "em_atendimento" && c.atendente_id != null)
    .map((c) => Number(c.id))
    .filter((n) => Number.isFinite(n) && n > 0)
    .slice(0, max);
}

export default function ChatList() {
  const { setChats, setLoading, setUnread, addChat } = useChatStore(
    (s) => ({
      setChats: s.setChats,
      setLoading: s.setLoading,
      setUnread: s.setUnread,
      addChat: s.addChat,
    }),
    shallow
  );

  const navigate = useNavigate();
  const location = useLocation();

  const carregarConversa = useConversaStore((s) => s.carregarConversa);
  const queueComposerAppend = useConversaStore((s) => s.queueComposerAppend);
  const isMobileLayout = useMatchMedia("(max-width: 640px)");
  const { zapiConnected, zapiStatusLoaded } = useWhatsappInstanceStatus(isMobileLayout);
  const listLoading = useChatStore((s) => s.loading);
  const hasListRows = useChatStore((s) => (s.chats?.length ?? 0) > 0);

  const { user, rowCurrentUserId, separarMensagensDisparadasLigado, userRole } = useAuthStore(
    (s) => {
      const u = s.user;
      return {
        user: u,
        rowCurrentUserId: u?.id != null ? Number(u.id) : null,
        separarMensagensDisparadasLigado: u?.separar_mensagens_disparadas === true,
        userRole: String(u?.role || u?.perfil || "").toLowerCase(),
      };
    },
    shallow
  );

  const filterScopeKey = useMemo(() => buildChatListFiltersScopeKey(user), [user]);
  const {
    pendenciaAtiva,
    conversaIdsPendenciaAtiva,
    clearPendenciaAtiva,
  } = useMinhasPendencias(filterScopeKey, {
    // UI de Minhas Pendências / Suporte ZapERP removida da lista.
    enabled: false,
    skipInitial: true,
    initialDelayMs: isMobileLayout ? MOBILE_PENDENCIAS_INITIAL_DELAY_MS : 0,
    resyncDelayMs: isMobileLayout ? MOBILE_PENDENCIAS_RESYNC_DELAY_MS : 0,
  });
  const conversaIdsPendenciaQuery = useMemo(() => {
    if (conversaIdsPendenciaAtiva == null) return null;
    const ids = Array.from(conversaIdsPendenciaAtiva)
      .map((x) => Number(x))
      .filter((n) => Number.isFinite(n) && n > 0);
    return ids.length > 0 ? ids.join(",") : "0";
  }, [conversaIdsPendenciaAtiva]);
  const [listRefreshing, setListRefreshing] = useState(false);
  const sessionBootRef = useRef(null);
  const auxScopeKeyRef = useRef(null);
  // Orçamento avulso: mesmo gate de módulo+permissão do botão da conversa (doc 36, D2/D7).
  const canCriarOrcamentoWm = canCriarOrcamento(user);

  const {
    selectedUserId: adminAtendenteFilterId,
    setSelectedUserId: setAdminAtendenteFilterId,
    panelOpen: adminAtendentePanelOpen,
    setPanelOpen: setAdminAtendentePanelOpen,
    clearSelection: clearAdminAtendenteFilter,
  } = useAdminAtendenteFilter();

  const searchRef = useRef(null);

  /* Pedido programático "ir para a Minha fila" (ex.: busca → envio): sai também do recorte
     por atendente do admin e da pendência ativa, que se sobrepõem à aba. */
  const handleTabRequestResetScope = useCallback(() => {
    if (pendenciaAtiva) clearPendenciaAtiva?.();
    if (adminAtendenteFilterId != null && String(adminAtendenteFilterId).trim() !== "") {
      clearAdminAtendenteFilter();
    }
  }, [pendenciaAtiva, clearPendenciaAtiva, adminAtendenteFilterId, clearAdminAtendenteFilter]);

  const scrollRef = useRef(null);
  const scrollSaveRef = useRef(0);
  const openByPhoneBusyRef = useRef(false);
  const scrollTopNoncePrevRef = useRef(0);
  const loadRequestIdRef = useRef(0);
  const loadAbortRef = useRef(null);
  const countsAbortRef = useRef(null);
  const countsRequestIdRef = useRef(0);
  const mobileCountsBootSkippedRef = useRef(false);
  /** Evita GET /chats paralelos quando vários resyncs disparam load() na mesma janela */
  const loadInFlightRef = useRef(false);
  const loadQueuedRef = useRef(null);
  /** Evita resync do socket logo após load() principal (login/F5). */
  const lastLoadFinishedAtRef = useRef(0);
  const loadSecondaryScheduleCancelRef = useRef(null);
  const lastListParamsRef = useRef(null);
  /** Evita loop se várias páginas consecutivas vierem vazias após filtro in-memory. */
  const emptyPageAdvanceRef = useRef(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => { scrollSaveRef.current = el.scrollTop; };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const [allTags, setAllTags] = useState([]);
  const [atendentes, setAtendentes] = useState([]);
  const [departamentos, setDepartamentos] = useState(() => {
    const cached = getChatListFiltersDataCache()?.departamentos;
    return Array.isArray(cached) ? cached : [];
  });
  const isFinanceiroUser = useMemo(
    () => isUsuarioSetorFinanceiro(user, departamentos),
    [user, departamentos]
  );
  const isFinanceiroUserRef = useRef(isFinanceiroUser);
  isFinanceiroUserRef.current = isFinanceiroUser;
  const financeiroBadgesPrimedRef = useRef(false);
  const [filtersAuxLoading, setFiltersAuxLoading] = useState(false);

  const {
    searchInput,
    debouncedSearch,
    searchClearNonce,
    handleSearchDebounced,
    handleSearchInputChange,
    clearChatSearch,
    statusFilter,
    setStatusFilter,
    tagFilter,
    dataInicio,
    dataFim,
    atendenteFilter,
    whatsappInstanceFilter,
    departamentoFilter,
    mineOnly,
    order,
    showFilters,
    setShowFilters,
    onlyFinalizadasAusencia,
    aguardandoClienteOnly,
    pagamentosPendentesOnly,
    emAtrasoOnly,
    tempoParadoFilter,
    tab,
    setTab,
    tabRef,
    filterRequestKey,
    filterRequestBaseKey,
    handleStatusFilterChange,
    handleTagFilterChange,
    handleDepartamentoFilterChange,
    handleAtendenteFilterChange,
    handleWhatsappInstanceFilterChange,
    handleDataInicioChange,
    handleDataFimChange,
    handleMineOnlyChange,
    handleOnlyFinalizadasAusenciaChange,
    handleAguardandoClienteOnlyChange,
    handlePagamentosPendentesOnlyChange,
    handleEmAtrasoOnlyChange,
    handleOrderChange,
    handleTempoParadoFilterChange,
    handleToggleFilters,
    resetFiltersToDefault,
  } = useChatListFilterState({
    user,
    separarMensagensDisparadasLigado,
    isFinanceiroUser,
    adminAtendenteFilterId,
    conversaIdsPendenciaQuery,
    filterScopeKey,
    onTabRequestResetScope: handleTabRequestResetScope,
  });

  // Multi-instância: números ativos da empresa para o filtro por número (visível só quando há 2+).
  const whatsappInstances = useWhatsappInstancesStore((s) => s.instances);
  const showWhatsappInstanceFilter = useWhatsappInstancesStore((s) => s.hasMultiple);
  useEffect(() => {
    useWhatsappInstancesStore.getState().load();
  }, []);

  const [chatListPage, setChatListPage] = useState({
    hasMore: false,
    nextCursor: null,
    nextCursorId: null,
    totalCount: null,
    pagesLoaded: 1,
    loading: false,
    error: "",
  });
  const [chatFilterCounts, setChatFilterCounts] = useState(null);
  const [activeListTotalCount, setActiveListTotalCount] = useState(null);
  const chatListPageRef = useRef(chatListPage);
  chatListPageRef.current = chatListPage;
  const [loteAusenciaBusy, setLoteAusenciaBusy] = useState(false);
  const [loteAusenciaMsg, setLoteAusenciaMsg] = useState("");
  const [loteAusenciaConfirm, setLoteAusenciaConfirm] = useState("");

  const [novoContatoModalOpen, setNovoContatoModalOpen] = useState(false);
  const [showOrcamentoAvulso, setShowOrcamentoAvulso] = useState(false);
  const [confirmClear, setConfirmClear] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  /** Bloquear/desbloquear: `{ chatId, bloquear, nome }` — ConfirmDialog em vez do window.confirm (A3-03). */
  const [confirmBlock, setConfirmBlock] = useState(null);

  // menu "Novo" (botão +)
  const [showNovoMenu, setShowNovoMenu] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 });
  const novoBtnRef = useRef(null);
  const novoMenuRef = useRef(null);

  const [zapFilterSkeleton, setZapFilterSkeleton] = useState(false);

  /** GET /chats?minha_fila=1 — fila do atendente (abertas + em atendimento comigo); sem status_atendimento na query. */
  const [minhaFilaList, setMinhaFilaList] = useState(null);
  const minhaFilaListRef = useRef(null);
  const optimisticRemovedMinhaFilaRef = useRef(new Map());
  const filterRequestKeyRef = useRef("");
  const filterRequestBaseKeyRef = useRef("");
  const filterRequestSearchRef = useRef("");
  minhaFilaListRef.current = minhaFilaList;
  const filterOptimisticRemovedMinhaFila = useCallback((list) => {
    const arr = Array.isArray(list) ? list : [];
    const removed = optimisticRemovedMinhaFilaRef.current;
    if (!removed?.size) return arr;
    pruneExpiredOptimisticRemoved(removed);
    if (!removed.size) return arr;
    return arr.filter((c) => !removed.has(String(c?.id)));
  }, []);
  /** Tombstone da Minha fila não pode esconder card em Em atendimento / outras abas (só encerrar). */
  const filterOptimisticRemovedForTab = useCallback((list, activeTab) => {
    const arr = Array.isArray(list) ? list : [];
    if (getAdminAtendenteFilterScope({ adminAtendenteFilterId })) return arr;
    const removed = optimisticRemovedMinhaFilaRef.current;
    if (!removed?.size) return arr;
    pruneExpiredOptimisticRemoved(removed);
    if (!removed.size) return arr;
    const minhaFila = String(activeTab || "") === "minha_fila";
    return arr.filter((c) => {
      const entry = removed.get(String(c?.id));
      if (!entry) return true;
      if (minhaFila) return false;
      return entry.reason !== "encerrar_conversa";
    });
  }, [adminAtendenteFilterId]);

  const [minhaFilaCount, setMinhaFilaCount] = useState(0);
  /** Fallback de sessão / delta otimista. Fonte dos chips: GET /chats/counts. */
  const [emAtendimentoBadgeCount, setEmAtendimentoBadgeCount] = useState(0);
  const [aguardandoClienteBadgeCount, setAguardandoClienteBadgeCount] = useState(0);
  const [pagamentosPendentesBadgeCount, setPagamentosPendentesBadgeCount] = useState(0);
  const [emAtrasoBadgeCount, setEmAtrasoBadgeCount] = useState(0);
  const [mensagensDisparadasCount, setMensagensDisparadasCount] = useState(0);

  useLayoutEffect(() => {
    const applyCachedFilterRows = (cachedRows) => {
      if (!Array.isArray(cachedRows)) return false;
      let cachedList = sortChatRowsByOrder(dedupeChatRowsByStableKey(cachedRows), order);
      const searchActive = Boolean(String(debouncedSearch || "").trim());
      if (!searchActive) cachedList = filterOptimisticRemovedForTab(cachedList, tab);
      if (!searchActive && !getAdminAtendenteFilterScope({ adminAtendenteFilterId }) && TABS_HIDE_OPTIMISTIC_CLOSED.has(String(tab || ""))) {
        cachedList = cachedList.filter((c) => !isClosedAttendance(c));
      }
      if (!searchActive && tab === "minha_fila" && !getAdminAtendenteFilterScope({ adminAtendenteFilterId })) {
        cachedList = withOpenConversationInMinhaFila(withPinnedGroupsInMinhaFila(cachedList));
      }
      setChats(cachedList);
      if (!searchActive && tab === "minha_fila") setMinhaFilaList(cachedList);
      return true;
    };

    /*
     * O cache de sessão da Minha fila é de ANTES da troca de aba. Quando o atendente chega
     * aqui vindo da busca (envio que assumiu/reabriu a conversa), a conversa aberta ainda
     * não está nele e só "pularia" para o topo quando o GET respondesse. Se ela já pertence
     * à Minha fila (mesma regra da lista/socket), entra desde o primeiro frame, na posição
     * que a ordenação lhe dá; o GET em seguida confirma ou corrige.
     */
    const withOpenConversationInMinhaFila = (list) => {
      const openId = useConversaStore.getState().selectedId;
      if (openId == null) return list;
      if (list.some((c) => String(c?.id) === String(openId))) return list;
      const openRow = (useChatStore.getState().chats || []).find((c) => String(c?.id) === String(openId));
      if (!openRow || openRow.sem_conversa) return list;
      if (!conversaPertenceAMinhaFila(openRow, useAuthStore.getState().user?.id)) return list;
      return sortChatRowsByOrder(dedupeChatRowsByStableKey([openRow, ...list]), order);
    };

    /*
     * Grupo fixado pelo atendente pertence à Minha fila. Fixar/desafixar na aba anterior muda
     * a linha do store, mas o cache de sessão da Minha fila é de antes: sem isto o grupo recém-
     * fixado só aparecia quando o GET respondia. As linhas que ainda estão no store (aba
     * anterior, com `fixada` ao vivo) mandam no `fixada` dos grupos; o GET confirma em seguida.
     */
    const withPinnedGroupsInMinhaFila = (list) => {
      const liveGroups = new Map();
      for (const c of useChatStore.getState().chats || []) {
        if (c?.id != null && !c.sem_conversa && isGroupConversation(c)) liveGroups.set(String(c.id), c);
      }
      if (liveGroups.size === 0) return list;
      let changed = false;
      const seen = new Set();
      const next = list.map((c) => {
        const live = isGroupConversation(c) ? liveGroups.get(String(c?.id)) : null;
        if (!live) return c;
        seen.add(String(c.id));
        if ((live.fixada === true) === (c.fixada === true)) return c;
        changed = true;
        return { ...c, fixada: live.fixada === true, fixada_em: live.fixada_em ?? null };
      });
      for (const [id, live] of liveGroups) {
        if (seen.has(id) || live.fixada !== true) continue;
        next.push(live);
        changed = true;
      }
      return changed ? sortChatRowsByOrder(dedupeChatRowsByStableKey(next), order) : list;
    };

    if (!filterRequestKeyRef.current) {
      filterRequestKeyRef.current = filterRequestKey;
      filterRequestBaseKeyRef.current = filterRequestBaseKey;
      filterRequestSearchRef.current = debouncedSearch;
      if (!applyCachedFilterRows(hydrateChatListRowsForFilterFromSession(filterScopeKey, filterRequestKey))) {
        setChats([]);
        setZapFilterSkeleton(true);
      }
      return;
    }
    if (filterRequestKeyRef.current === filterRequestKey) return;
    const previousBaseKey = filterRequestBaseKeyRef.current;
    const previousSearch = filterRequestSearchRef.current;
    const onlySearchChanged =
      previousBaseKey === filterRequestBaseKey &&
      String(previousSearch || "") !== String(debouncedSearch || "");
    const hasRowsToPreserve = (useChatStore.getState().chats?.length ?? 0) > 0;
    /*
     * Digitar na busca só troca o termo — a aba e os filtros continuam os mesmos. Limpar as
     * linhas e mostrar esqueleto a cada lote de teclas fazia a lista piscar no desktop a
     * cada 350 ms. Mantemos as linhas atuais até a resposta chegar (o `load` corre em
     * background e substitui-as); o esqueleto fica reservado a mudanças reais de filtro/aba.
     */
    /*
     * Saindo da busca (termo zerado) com a lista da aba em cache: mostra-a já, como o
     * WhatsApp ao fechar a pesquisa — manter os resultados até o GET deixava contatos
     * fora da aba visíveis por um instante. Sem cache, preserva as linhas como antes.
     */
    const searchCleared = onlySearchChanged && !String(debouncedSearch || "").trim();
    const cachedAfterSearchCleared = searchCleared
      ? hydrateChatListRowsForFilterFromSession(filterScopeKey, filterRequestKey)
      : null;
    const preserveRowsDuringSearch =
      onlySearchChanged && hasRowsToPreserve && !Array.isArray(cachedAfterSearchCleared);
    const cachedNextFilterRows = !preserveRowsDuringSearch
      ? (Array.isArray(cachedAfterSearchCleared)
          ? cachedAfterSearchCleared
          : hydrateChatListRowsForFilterFromSession(filterScopeKey, filterRequestKey))
      : null;
    const hasCachedNextFilter = Array.isArray(cachedNextFilterRows);
    filterRequestKeyRef.current = filterRequestKey;
    filterRequestBaseKeyRef.current = filterRequestBaseKey;
    filterRequestSearchRef.current = debouncedSearch;
    /*
     * Outra aba/filtro/busca = outra lista: começa do topo, como no WhatsApp. Antes o
     * scrollTop da lista anterior ficava, e a nova abria "no meio". Zera também o scroll
     * salvo (senão o voltar da conversa no mobile devolvia a posição da lista anterior).
     * Escrita direta aqui (antes da pintura) + nonce do store, que o ChatListRows reaplica
     * no frame seguinte e que impede a âncora de reordenação de desfazer o zero.
     */
    scrollSaveRef.current = 0;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    useChatStore.getState().requestChatListScrollToTop?.();
    setActiveListTotalCount(null);
    setChatListPage({
      hasMore: false,
      nextCursor: null,
      nextCursorId: null,
      totalCount: null,
      pagesLoaded: 1,
      loading: false,
      error: "",
    });
    chatListPageRef.current = {
      ...(chatListPageRef.current || {}),
      hasMore: false,
      nextCursor: null,
      nextCursorId: null,
      totalCount: null,
      pagesLoaded: 1,
      loading: false,
      error: "",
    };
    if (preserveRowsDuringSearch) {
      setZapFilterSkeleton(false);
    } else if (hasCachedNextFilter) {
      setZapFilterSkeleton(false);
      applyCachedFilterRows(cachedNextFilterRows);
    } else {
      setZapFilterSkeleton(true);
      setChats([]);
      if (tab === "minha_fila") setMinhaFilaList(null);
    }
  }, [filterRequestKey, filterRequestBaseKey, debouncedSearch, tab, setChats, filterScopeKey, order, filterOptimisticRemovedForTab]);

  /** Hidratação antes da pintura: lista + Minha fila + filtros auxiliares (F5). */
  useLayoutEffect(() => {
    if (!filterScopeKey) return;
    if (auxScopeKeyRef.current !== filterScopeKey) {
      auxScopeKeyRef.current = filterScopeKey;
      resetAuxBadgeRequestsForScope(filterScopeKey);
    }
    setChatListFiltersScope(filterScopeKey);
    if (hydrateChatListFiltersFromSession(filterScopeKey)) {
      const cached = getChatListFiltersDataCache();
      setAllTags(cached.tags ?? []);
      setAtendentes(cached.atendentes ?? []);
      setDepartamentos(cached.departamentos ?? []);
    }
    if (sessionBootRef.current === filterScopeKey) return;
    sessionBootRef.current = filterScopeKey;
    const boot = hydrateChatListSidebarFromSession(filterScopeKey);
    // Rows vêm apenas do cache identificado por filterRequestKey acima.
    if (!boot) return;
    if (boot.minhaFila != null) {
      setMinhaFilaList((prev) => (prev == null ? filterOptimisticRemovedMinhaFila(boot.minhaFila) : prev));
    }
    if (boot.minhaFilaCount != null) {
      setMinhaFilaCount(boot.minhaFilaCount);
    }
    if (boot.emAtendimentoBadgeCount != null) {
      setEmAtendimentoBadgeCount(boot.emAtendimentoBadgeCount);
    }
    if (boot.aguardandoClienteBadgeCount != null) {
      setAguardandoClienteBadgeCount(boot.aguardandoClienteBadgeCount);
    }
    if (boot.mensagensDisparadasCount != null) {
      setMensagensDisparadasCount(boot.mensagensDisparadasCount);
    }
  }, [filterScopeKey, setChats, filterOptimisticRemovedMinhaFila]);

  /** Supervisão: resumo para badge e lista de conversas pendentes do funcionário. */
  const [supervisaoResumo, setSupervisaoResumo] = useState(null);
  const [pendentesFuncionarioIds, setPendentesFuncionarioIds] = useState([]);
  const pendentesFuncionarioSet = useMemo(
    () => new Set((pendentesFuncionarioIds || []).map((x) => String(x))),
    [pendentesFuncionarioIds]
  );
  const pendentesFuncionarioIdsRef = useRef(pendentesFuncionarioIds);
  pendentesFuncionarioIdsRef.current = pendentesFuncionarioIds;

  useEffect(() => {
    useChatStore.getState().setChatListView({
      tab,
      searchActive: Boolean(String(searchInput || "").trim()),
      searchDebounced: Boolean(String(debouncedSearch || "").trim()),
      adminAtendenteFilterId,
      pendentesFuncionarioIds,
      departamentoFilter,
      onlyFinalizadasAusencia,
      aguardandoClienteOnly,
    });
  }, [tab, searchInput, debouncedSearch, adminAtendenteFilterId, pendentesFuncionarioIds, departamentoFilter, onlyFinalizadasAusencia, aguardandoClienteOnly]);

  const showToast = useNotificationStore((s) => s.showToast);

  useEffect(() => {
    if (location.state?.openNovoContatoModal) {
      setNovoContatoModalOpen(true);
      navigate(location.pathname, { replace: true, state: {} });
    }
  }, [location.state, location.pathname, navigate]);

  useEffect(() => {
    const onFocusSearch = () => {
      searchRef.current?.focus?.();
      searchRef.current?.select?.();
    };
    window.addEventListener(ZAPERP_FOCUS_CHAT_SEARCH_EVENT, onFocusSearch);
    return () => window.removeEventListener(ZAPERP_FOCUS_CHAT_SEARCH_EVENT, onFocusSearch);
  }, []);

  useEffect(() => {
    setAdminAtendentePanelOpen(false);
  }, [location.pathname, setAdminAtendentePanelOpen]);

  useEffect(() => {
    if (!isAppAdmin(user)) clearAdminAtendenteFilter();
  }, [user?.perfil, user?.role, clearAdminAtendenteFilter]);

  const lastCountsFetchedAtRef = useRef(0);
  const lastCountsParamsKeyRef = useRef("");
  const countsInFlightKeyRef = useRef(null);
  const refreshChatFilterCounts = useCallback(async (opts = {}) => {
    const params = buildCountsQueryParams({
      tagFilter,
      departamentoFilter,
      dataInicio,
      dataFim,
      debouncedSearch,
      adminAtendenteFilterId,
      whatsappInstanceFilter,
    });
    const paramsKey = JSON.stringify(params);
    const now = Date.now();
    // Só pula GET após troca de aba/load secundário. Resync e mudança de filtro continuam buscando.
    if (
      opts.reuseIfFresh === true &&
      paramsKey === lastCountsParamsKeyRef.current &&
      now - lastCountsFetchedAtRef.current < 8000
    ) {
      return;
    }
    // Mesmo GET já em voo: reaproveita em vez de abortar e recomeçar (o servidor processa
    // requests abortadas mesmo assim — abortar aqui só duplicava a carga).
    if (opts.reuseIfFresh === true && countsInFlightKeyRef.current === paramsKey) {
      return;
    }
    countsInFlightKeyRef.current = paramsKey;
    const requestId = ++countsRequestIdRef.current;
    countsAbortRef.current?.abort();
    const controller = new AbortController();
    countsAbortRef.current = controller;
    try {
      const data = await fetchChatCounts(params, {
        signal: controller.signal,
        silent: opts.silent === true,
      });
      if (requestId === countsRequestIdRef.current) countsInFlightKeyRef.current = null;
      if (requestId !== countsRequestIdRef.current) return;
      lastCountsFetchedAtRef.current = Date.now();
      lastCountsParamsKeyRef.current = paramsKey;
      setChatFilterCounts(data || null);
      if (data?.minha_fila != null) {
        setMinhaFilaCount((prev) => {
          const next = Number(data.minha_fila) || 0;
          return prev === next ? prev : next;
        });
      }
    } catch (e) {
      if (requestId === countsRequestIdRef.current) countsInFlightKeyRef.current = null;
      if (isAbortError(e)) return;
      if (import.meta.env?.DEV && opts.silent !== true) {
        console.warn("Contadores de conversas indisponiveis; mantendo valores atuais.", e);
      }
    }
  }, [
    tagFilter,
    departamentoFilter,
    dataInicio,
    dataFim,
    debouncedSearch,
    adminAtendenteFilterId,
    whatsappInstanceFilter,
  ]);

  // Preserva a identidade do array quando os ids não mudaram: um array novo a cada poll de 30s
  // recriava o Set derivado, quebrava o memo de TODAS as rows e re-estimava o virtualizador.
  const setPendentesFuncionarioIdsIfChanged = useCallback((ids) => {
    setPendentesFuncionarioIds((prev) => {
      const prevArr = Array.isArray(prev) ? prev : [];
      if (prevArr.length === ids.length && prevArr.every((v, i) => v === ids[i])) return prev;
      return ids;
    });
  }, []);

  const refreshSupervisaoData = useCallback(async () => {
    if (!isSupervisorOrAdmin(user)) {
      setSupervisaoResumo(null);
      setPendentesFuncionarioIdsIfChanged([]);
      return;
    }
    try {
      const [resumoData, pendentesData] = await Promise.all([
        getResumoSupervisao(),
        getClientesPendentesSupervisao(),
      ]);
      setSupervisaoResumo(resumoData || {});
      const ids = (Array.isArray(pendentesData) ? pendentesData : [])
        .map((item) => String(item?.conversa_id ?? item?.conversaId ?? ""))
        .filter(Boolean)
        .sort();
      setPendentesFuncionarioIdsIfChanged(ids);
    } catch {
      setPendentesFuncionarioIdsIfChanged([]);
    }
  }, [user, setPendentesFuncionarioIdsIfChanged]);

  /** Primeira carga de supervisão vem após GET principal (runSecondaryRefreshes); aqui só o polling periódico. */
  useEffect(() => {
    if (!isSupervisorOrAdmin(user)) return undefined;
    let intervalId;
    const delay = isMobileLayout ? MOBILE_SUPERVISAO_POLL_DELAY_MS : 800;
    const cancelSchedule = scheduleAfterInitialPaint(() => {
      intervalId = window.setInterval(() => {
        // Aba oculta: pausa o poll de supervisão (30s) — dados voltam a atualizar no foco.
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        void runAuxBadgeFetch(filterScopeKey, "supervisao", () => refreshSupervisaoData());
      }, 30000);
    }, delay);
    return () => {
      cancelSchedule();
      if (intervalId) window.clearInterval(intervalId);
    };
  }, [user, refreshSupervisaoData, filterScopeKey, isMobileLayout]);

  async function load(opts = {}) {
    const hasVisibleChatsAtStart = (useChatStore.getState().chats?.length ?? 0) > 0;
    if (loadInFlightRef.current) {
      const foreground = opts.background !== true;
      if (!foreground) {
        loadQueuedRef.current = { background: true };
        return;
      }
      if (!hasVisibleChatsAtStart) {
        setZapFilterSkeleton(true);
      }
    }
    loadInFlightRef.current = true;
    const requestId = ++loadRequestIdRef.current;
    const cacheRevision = getChatListRowsCacheRevision(filterScopeKey);
    loadAbortRef.current?.abort();
    const abortController = new AbortController();
    loadAbortRef.current = abortController;
    loadSecondaryScheduleCancelRef.current?.();
    loadSecondaryScheduleCancelRef.current = null;
    const hasVisibleChats = hasVisibleChatsAtStart;
    const background =
      opts.background === true || (opts.background !== false && hasVisibleChats);
    if (!background) {
      setLoading(true);
      setListRefreshing((prev) => (prev ? false : prev));
    } else {
      setListRefreshing((prev) => (prev ? prev : true));
    }
    try {
      const {
        params,
        searchTerm,
        pageLimit,
        adminPorFuncionario,
        aguardandoQuery,
        aguardandoAtendenteQuery,
      } = buildChatListFetchParams({
        tab,
        statusFilter,
        tagFilter,
        departamentoFilter,
        atendenteFilter,
        whatsappInstanceFilter,
        dataInicio,
        dataFim,
        debouncedSearch,
        adminAtendenteFilterId,
        onlyFinalizadasAusencia,
        aguardandoClienteOnly,
        pagamentosPendentesOnly,
        emAtrasoOnly,
        tempoParadoFilter,
        conversaIdsPendenciaQuery,
        separarMensagensDisparadasLigado,
        isFinanceiroUser,
        isMobileLayout,
        user,
        pendentesFuncionarioIds: pendentesFuncionarioIdsRef.current,
        isSupervisorOrAdminFn: isSupervisorOrAdmin,
      });
      lastListParamsRef.current = { ...params };

      /** Lista estrita: só o que a API devolveu — o merge com `prev` não pode reintroduzir conversas de outras abas. */
      const strictMensagemDisparadaQuery =
        separarMensagensDisparadasLigado &&
        String(params.status_atendimento || "").toLowerCase() === "mensagem_disparada";

      const minhaFilaTab = !adminPorFuncionario && tab === "minha_fila" && !searchTerm;
      const progressiveQueueTab =
        !adminPorFuncionario && !searchTerm && PROGRESSIVE_QUEUE_TABS.has(tab);
      if (!background) {
        const cachedRows = hydrateChatListRowsForFilterFromSession(filterScopeKey, filterRequestKey);
        if (cachedRows?.length) {
          const cachedList = sortChatRowsByOrder(dedupeChatRowsByStableKey(cachedRows), order);
          if (minhaFilaTab) {
            setMinhaFilaList((prev) => (Array.isArray(prev) && prev.length > 0 ? prev : cachedList));
            setChats((prev) => (Array.isArray(prev) && prev.length > 0 ? prev : cachedList));
          } else {
            setChats((prev) => (Array.isArray(prev) && prev.length > 0 ? prev : cachedList));
          }
        }
      }
      // Após "Carregar mais", resync/background não pode voltar só a 1ª página
      // (isso fazia conversas antigas "sumirem" da lista).
      const pagesLoadedTarget = Math.min(
        CHAT_LIST_PRESERVE_MAX_PAGES,
        Math.max(1, Number(chatListPageRef.current?.pagesLoaded) || 1)
      );
      const applyMinhaFilaFirstPage = (firstPage) => {
        if (requestId !== loadRequestIdRef.current) return;
        /*
         * A 1ª página é PARCIAL: serve só para pintar uma lista vazia mais cedo. Com a Minha
         * fila já na tela (cache de sessão no F5, ou resync em segundo plano), trocá-la pela
         * 1ª página encolhia a lista (11 cards → 1, porque o backend devolve páginas esparsas)
         * até a lista completa chegar e devolver os outros. A lista completa repinta por cima.
         */
        const visivel = minhaFilaListRef.current;
        if (Array.isArray(visivel) && visivel.length > 0) return;
        let partial = filterOptimisticRemovedMinhaFila(firstPage);
        partial = sortChatRowsByOrder(dedupeChatRowsByStableKey(partial), order);
        setMinhaFilaList(partial);
        setChats(partial);
        setLoading(false);
        setZapFilterSkeleton(false);
      };
      const applyQueueFirstPage = (firstPage) => {
        if (requestId !== loadRequestIdRef.current) return;
        let partial = Array.isArray(firstPage) ? firstPage : [];
        if (TABS_HIDE_OPTIMISTIC_CLOSED.has(String(tabRef.current || ""))) {
          partial = filterOptimisticRemovedForTab(partial, tabRef.current);
        }
        partial = sortChatRowsByOrder(dedupeChatRowsByStableKey(partial), order);
        setChats(partial);
        setLoading(false);
        setZapFilterSkeleton(false);
      };
      const prefetchedMinhaFila = minhaFilaTab
        ? takePrefetchedDefaultChatList(user, filterRequestKey)
        : null;
      // Pinta a 1ª página do GET do boot sem esperar a fila inteira. O `data` abaixo
      // continua a ser a lista COMPLETA: a aba não tem "Carregar mais", então o que
      // sobrar do laço tem de chegar na mesma. `applyMinhaFilaFirstPage` já ignora
      // resultado de `load()` antigo (requestId), e a lista completa repinta por cima.
      if (prefetchedMinhaFila) {
        const primeiraPaginaPrefetch = takePrefetchedDefaultChatListPrimeiraPagina(
          user,
          filterRequestKey
        );
        if (primeiraPaginaPrefetch) {
          void primeiraPaginaPrefetch
            .then((primeira) => {
              if (!Array.isArray(primeira) || primeira.length === 0) return;
              applyMinhaFilaFirstPage(primeira);
            })
            .catch(() => {});
        }
      }
      const queueBadgeCount = progressiveQueueTab
        ? progressiveQueueTabCount(tab, chatFilterCounts, {
            emAtendimento: emAtendimentoBadgeCount,
            aguardandoCliente: aguardandoClienteBadgeCount,
            pagamentosPendentes: pagamentosPendentesBadgeCount,
            emAtraso: emAtrasoBadgeCount,
          })
        : 0;
      const queueMaxPages = progressiveQueueTab
        ? Math.min(
            CHAT_LIST_PRESERVE_MAX_PAGES,
            Math.max(
              pagesLoadedTarget,
              queueBadgeCount > 0
                ? Math.ceil(queueBadgeCount / pageLimit)
                : CHAT_LIST_PRESERVE_MAX_PAGES
            )
          )
        : pagesLoadedTarget;
      const data = minhaFilaTab
        ? prefetchedMinhaFila
          ? await prefetchedMinhaFila.then((list) => {
              if (!Array.isArray(list)) {
                return fetchMinhaFilaChatsProgressivo(
                  params,
                  { signal: abortController.signal },
                  applyMinhaFilaFirstPage,
                  minhaFilaCount
                );
              }
              applyMinhaFilaFirstPage(list);
              return list;
            })
          : await fetchMinhaFilaChatsProgressivo(
              params,
              { signal: abortController.signal },
              applyMinhaFilaFirstPage,
              minhaFilaCount
            )
        : progressiveQueueTab
          ? await fetchChatsProgressivo(
              params,
              {
                signal: abortController.signal,
                pageLimit,
                maxPages: queueMaxPages,
              },
              applyQueueFirstPage
            )
        : pagesLoadedTarget > 1
          ? await fetchChatsPages(params, {
              signal: abortController.signal,
              pageLimit,
              maxPages: pagesLoadedTarget,
            })
          : await fetchChats(params, { signal: abortController.signal });
      if (requestId !== loadRequestIdRef.current) return;
      // Resposta CRUA do backend (antes de qualquer filtro de tombstone) — necessária para
      // decidir com segurança quando liberar o tombstone de encerramento (ver abaixo).
      const rawApiList = Array.isArray(data) ? data : [];
      let list = rawApiList;
      if (minhaFilaTab) {
        list = filterOptimisticRemovedMinhaFila(list);
        const removed = optimisticRemovedMinhaFilaRef.current;
        if (removed?.size) {
          // fromApi TEM que vir da lista CRUA (rawApiList), não da `list` já filtrada pelo
          // tombstone — senão nenhum id de encerramento jamais aparece em fromApi e todo
          // tombstone é apagado já no 1º resync. Isso reabria a proteção pós-resync e uma
          // conversa finalizada podia voltar à Minha fila via evento de socket atrasado
          // (conversa_atualizada com status ainda aberto). Só soltamos o tombstone quando o
          // backend PAROU de devolver a conversa (ele já a exclui da Minha fila ao fechar).
          const fromApi = new Set(rawApiList.map((c) => String(c?.id)).filter(Boolean));
          for (const [hid, entry] of [...removed.entries()]) {
            if (entry?.reason === "encerrar_conversa" && !fromApi.has(hid)) {
              removed.delete(hid);
            }
          }
        }
      } else if (!searchTerm && TABS_HIDE_OPTIMISTIC_CLOSED.has(String(tabRef.current || ""))) {
        list = filterOptimisticRemovedForTab(list, tabRef.current);
      }
      const pageState = buildChatListPageState(
        data,
        minhaFilaTab ? 1 : pagesLoadedTarget
      );
      setChatListPage(pageState);
      if (pageState.totalCount != null) {
        setActiveListTotalCount(pageState.totalCount);
      }
      if (!adminPorFuncionario && mineOnly && user?.id && !isAppAdmin(user)) {
        list = list.filter((c) => String(c.atendente_id) === String(user.id));
      }
      // Desduplicar por id (conversas) ou por cliente_id (clientes sem conversa) — NÃO descartar itens com id null
      list = sortChatRowsByOrder(dedupeChatRowsByStableKey(list), order);
      const hiddenIds = new Set(optimisticRemovedMinhaFilaRef.current.keys());
      if (!adminPorFuncionario && tabRef.current === "minha_fila" && !searchTerm) {
        if (background) {
          list = mergeActiveTabBackgroundRows(minhaFilaListRef.current || [], list, order, {
            tab: "minha_fila",
            user,
            adminAtendenteFilterId,
            pendentesFuncionarioSet,
            hiddenIds,
            incomingIsComplete: true,
          });
        }
        setMinhaFilaList(list);
      }
      // Merge defensivo: nunca sobrescrever contato_nome/foto_perfil com undefined ou string vazia. Preserva chats locais não retornados pela API.
      setChats((prev) => {
        if (requestId !== loadRequestIdRef.current) return prev;
        const arr = Array.isArray(prev) ? prev : [];
        const byIdPrev = new Map(arr.map((c) => [String(c.id), c]));
        const fromApi = new Set(list.map((c) => String(c?.id)).filter(Boolean));
        const nomeUsuario = (user?.nome ?? user?.name ?? "").trim().toLowerCase();
        const merged = list.map((c) => {
          const existing = c?.id != null ? byIdPrev.get(String(c.id)) : null;
          let nomeApi = (c?.contato_nome ?? c?.nome ?? "").trim();
          const nomeContatoCache = (c?.nome_contato_cache ?? "").trim();
          const nomeCliente = (c?.cliente?.nome ?? c?.clientes?.nome ?? "").trim();
          if (nomeUsuario && nomeApi.toLowerCase() === nomeUsuario) {
            nomeApi = nomeContatoCache || nomeCliente || nomeApi;
          }
          const nomeJaExiste = (existing?.contato_nome || existing?.nome || "").trim();
          // Outra pessoa no mesmo id de conversa (cliente_id/telefone): não herdar nome, foto nem cliente aninhado.
          const identidadeTrocou = Boolean(
            existing && !isGroupConversation(c) && contactIdentitiesConflict(existing, c)
          );
          const contato_nome = identidadeTrocou
            ? (nomeApi || nomeContatoCache || nomeCliente || "")
            : (nomeApi || nomeJaExiste || nomeContatoCache || nomeCliente || existing?.contato_nome || c?.contato_nome || c?.nome);
          // Respostas parciais podem voltar com foto_perfil=null. Isso não significa remoção
          // quando ainda é a mesma pessoa. Troca de identidade zera a foto antiga.
          const foto_perfil = identidadeTrocou
            ? pickPreferredAvatarUrl(c, null)
            : pickPreferredAvatarUrl(c, existing);
          const mergedRow = mergeChatRowListaAtividade(
            {
              ...c,
              contato_nome,
              nome_contato_cache: identidadeTrocou ? (contato_nome || null) : (c?.nome_contato_cache ?? existing?.nome_contato_cache),
              cliente_nome: identidadeTrocou ? (contato_nome || null) : (c?.cliente_nome ?? existing?.cliente_nome),
              foto_perfil,
              foto_perfil_contato_cache: identidadeTrocou
                ? (foto_perfil || null)
                : (c?.foto_perfil_contato_cache ?? existing?.foto_perfil_contato_cache),
              nome_grupo: c?.nome_grupo || existing?.nome_grupo,
              foto_grupo: c?.foto_grupo || existing?.foto_grupo,
              cliente: identidadeTrocou ? (c?.cliente || null) : (c?.cliente || existing?.cliente),
              clientes: identidadeTrocou ? (c?.clientes || null) : (c?.clientes || existing?.clientes),
            },
            existing
          );
          return mergedRow;
        });
        const extra = arr.filter((c) => c?.id != null && !fromApi.has(String(c.id)));
        const strictListTabs = new Set([
          "todas",
          "minha_fila",
          "campanhas",
          "hoje",
          "abertas",
          "em_atendimento",
          "finalizadas",
          "finalizadas_auto",
          "aguardando_cliente",
          "aguardando_atendente",
          "aguardando_funcionario",
          "pagamentos_pendentes",
          "em_atraso",
        ]);
        // Busca substitui o resultado anterior; extras da aba não pertencem ao termo.
        if (searchTerm) return sortChatRowsByOrder(merged, order);
        if (strictListTabs.has(tab) && background) {
          return mergeActiveTabBackgroundRows(arr, merged, order, {
            tab,
            user,
            adminAtendenteFilterId,
            pendentesFuncionarioSet,
            departamentoFilter,
            onlyFinalizadasAusencia,
            aguardandoClienteOnly,
            searchActive: Boolean(searchTerm),
            hiddenIds: adminPorFuncionario ? undefined : new Set(optimisticRemovedMinhaFilaRef.current.keys()),
            incomingIsComplete: minhaFilaTab || (progressiveQueueTab && !getChatsPageMeta(data).hasMore),
          });
        }
        if (strictListTabs.has(tab)) return sortChatListByRecent(merged);
        if (aguardandoQuery || aguardandoAtendenteQuery) return sortChatListByRecent(merged);
        if (tempoParadoFilter) return sortChatListByRecent(merged);
        if (strictMensagemDisparadaQuery) return sortChatListByRecent(merged);
        if (extra.length === 0) return sortChatListByRecent(merged);
        const combined = sortChatListByRecent([...merged, ...extra]);
        return order === "antigas" ? [...combined].reverse() : combined;
      });
      if (requestId === loadRequestIdRef.current) {
        if (!background) markPushEntryReady();
        const storeChats = useChatStore.getState().chats || [];
        persistChatListRowsForFilterToSession(filterScopeKey, filterRequestKey, storeChats, { revision: cacheRevision });
        persistChatListSidebarToSession(filterScopeKey, storeChats, {
          emAtendimentoBadgeCount,
          aguardandoClienteBadgeCount,
          mensagensDisparadasCount,
        });
      }
      const rid = requestId;
      const minhaFilaAuxPrimed =
        minhaFilaTab;
      /** Lista já veio deste load(); chips/Minha fila no badge vêm só de GET /chats/counts. */
      const runSecondaryRefreshes = () => {
        if (rid !== loadRequestIdRef.current) return;
        const scope = filterScopeKey;
        void runAuxBadgeFetch(scope, "chatCounts", () => refreshChatFilterCounts({ silent: true, reuseIfFresh: true }));
        void runAuxBadgeFetch(scope, "supervisao", () => refreshSupervisaoData());
      };
      if (minhaFilaAuxPrimed) {
        persistChatListSidebarToSession(filterScopeKey, useChatStore.getState().chats || [], {
          minhaFila: list,
          chatFilterCounts,
        });
      }
      const secondaryRefreshDelay = isMobileLayout
        ? MOBILE_SECONDARY_REFRESH_DELAY_MS
        : tabRef.current === "todas" ? 450 : 120;
      loadSecondaryScheduleCancelRef.current = scheduleAfterInitialPaint(
        runSecondaryRefreshes,
        secondaryRefreshDelay
      );
    } catch (e) {
      if (isAbortError(e)) return;
      if (requestId !== loadRequestIdRef.current) return;
      if (!isNetworkError(e)) {
        console.error("Erro ao carregar conversas:", e);
      }
      if (!(useChatStore.getState().chats?.length > 0)) {
        setChats([]);
      }
      // Texto amigável (A3-01/A3-02): o painel de erro da lista mostra isto — nunca o
      // "Network Error" cru do axios.
      setChatListPage((prev) => ({
        ...prev,
        loading: false,
        error: friendlyApiError(e, "Não foi possível carregar as conversas."),
      }));
      // OFFLINE: troca de filtro sem rede cai no snapshot DAQUELA aba (gravado quando ela
      // foi vista online). Só sem resposta HTTP (rede), fora de busca e fora de load em
      // segundo plano; se não houver snapshot da aba, fica o erro padrão acima.
      if (!e?.response && !searchTerm && !background) {
        const tabAtual = String(tabRef.current || "");
        void import("../conversa/offlineSnapshots")
          .then(async ({ carregarSnapshotLista }) => {
            if (requestId !== loadRequestIdRef.current) return;
            const snap = await carregarSnapshotLista(tabAtual);
            if (!snap?.chats?.length) return;
            if (requestId !== loadRequestIdRef.current) return;
            if (String(tabRef.current || "") !== tabAtual) return;
            if (tabAtual === "minha_fila") setMinhaFilaList(snap.chats);
            setChats(snap.chats);
            setChatListPage((prev) => ({ ...prev, loading: false, error: null }));
          })
          .catch(() => {});
      }
    } finally {
      if (requestId === loadRequestIdRef.current) {
        setLoading(false);
        setListRefreshing((prev) => (prev ? false : prev));
        setZapFilterSkeleton(false);
        lastLoadFinishedAtRef.current = Date.now();
        loadInFlightRef.current = false;
        if (loadQueuedRef.current) {
          const queuedOpts = loadQueuedRef.current;
          loadQueuedRef.current = null;
          queueMicrotask(() => loadRef.current?.(queuedOpts));
        }
      }
    }
  }

  useEffect(() => {
    load();
  }, [
    tab,
    debouncedSearch,
    tagFilter,
    departamentoFilter,
    statusFilter,
    atendenteFilter,
    whatsappInstanceFilter,
    dataInicio,
    dataFim,
    mineOnly,
    order,
    adminAtendenteFilterId,
    onlyFinalizadasAusencia,
    aguardandoClienteOnly,
    pagamentosPendentesOnly,
    emAtrasoOnly,
    tempoParadoFilter,
    conversaIdsPendenciaQuery,
    separarMensagensDisparadasLigado,
    isFinanceiroUser,
    filterScopeKey,
  ]);

  // loadRef para sync/interval — deve estar definido antes dos effects que o usam
  const loadRef = useRef(load);
  loadRef.current = load;

  useChatListResync({
    loadRef,
    loadInFlightRef,
    loadQueuedRef,
    lastLoadFinishedAtRef,
    tabRef,
    refreshChatFilterCounts,
    filterScopeKey,
    atendimentoModoSimples: user?.atendimento_modo_simples,
  });

  const { handleLoadMoreChats } = useChatListPagination({
    chatListPage,
    setChatListPage,
    chatListPageRef,
    lastListParamsRef,
    loadRequestIdRef,
    emptyPageAdvanceRef,
    tab,
    tabRef,
    listLoading,
    hasListRows,
    isMobileLayout,
    adminAtendenteFilterId,
    mineOnly,
    user,
    order,
    setChats,
    setMinhaFilaList,
    filterScopeKey,
    filterRequestKey,
    emAtendimentoBadgeCount,
    aguardandoClienteBadgeCount,
    mensagensDisparadasCount,
    filterOptimisticRemovedForTab,
  });

  useEffect(() => {
    return () => {
      loadSecondaryScheduleCancelRef.current?.();
      loadSecondaryScheduleCancelRef.current = null;
    };
  }, []);

  const handleLoteAusenciaSimular = useCallback(async () => {
    setLoteAusenciaMsg("");
    const ids = collectEmAtendimentoIdsFromChats(useChatStore.getState().chats);
    if (!ids.length) {
      setLoteAusenciaMsg("Nenhuma conversa em atendimento na lista atual.");
      return;
    }
    setLoteAusenciaBusy(true);
    try {
      const r = await postFinalizacaoAusenciaLote({ conversa_ids: ids, dry_run: true });
      const res = Array.isArray(r?.resultados) ? r.resultados : [];
      const ok = res.filter((x) => x.ok).length;
      setLoteAusenciaMsg(
        `Simulação: ${ok} de ${ids.length} ${ids.length === 1 ? "conversa elegível" : "conversas elegíveis"} pelo critério do servidor.`
      );
    } catch (e) {
      const msg = friendlyApiError(e, "Não foi possível simular o lote.");
      showToast({ type: "error", title: "Lote por ausência", message: String(msg) });
      setLoteAusenciaMsg(String(msg));
    } finally {
      setLoteAusenciaBusy(false);
    }
  }, [showToast]);

  const handleLoteAusenciaExecutar = useCallback(async () => {
    setLoteAusenciaMsg("");
    const ids = collectEmAtendimentoIdsFromChats(useChatStore.getState().chats);
    if (!ids.length) {
      setLoteAusenciaMsg("Nenhuma conversa em atendimento na lista atual.");
      return;
    }
    if (String(loteAusenciaConfirm).trim() !== CONFIRM_LOTE_AUSENCIA) {
      showToast({
        type: "info",
        title: "Confirmação necessária",
        message: `Digite exatamente: ${CONFIRM_LOTE_AUSENCIA}`,
      });
      return;
    }
    setLoteAusenciaBusy(true);
    try {
      const r = await postFinalizacaoAusenciaLote({
        conversa_ids: ids,
        dry_run: false,
        execute: true,
        confirm: CONFIRM_LOTE_AUSENCIA,
      });
      const res = Array.isArray(r?.resultados) ? r.resultados : [];
      const ok = res.filter((x) => x.ok).length;
      setLoteAusenciaMsg(`Concluído: ${ok} ${ok === 1 ? "conversa processada" : "conversas processadas"}.`);
      setLoteAusenciaConfirm("");
      loadRef.current?.();
    } catch (e) {
      const msg = friendlyApiError(e, "Não foi possível executar o lote.");
      showToast({ type: "error", title: "Lote por ausência", message: String(msg) });
      setLoteAusenciaMsg(String(msg));
    } finally {
      setLoteAusenciaBusy(false);
    }
  }, [showToast, loteAusenciaConfirm]);

  /** Supervisão: ao atualizar IDs pendentes, refetch da aba "Aguardando atendente". */
  useEffect(() => {
    if (tabRef.current !== "aguardando_funcionario") return;
    if (!isSupervisorOrAdmin(user)) return;
    loadRef.current?.({ background: true });
  }, [pendentesFuncionarioIds, user]);

  const chatListOptimisticMutationNonce = useChatStore((s) => s.chatListOptimisticMutationNonce);
  const lastOptimisticMutationNonceRef = useRef(0);
  useEffect(() => {
    if (!chatListOptimisticMutationNonce) return;
    // Guard: deps como `user` mudam de identidade (refresh do auth) e re-executavam o efeito
    // com o MESMO nonce — a última mutação era reaplicada (delta dos chips somado 2×).
    if (chatListOptimisticMutationNonce === lastOptimisticMutationNonceRef.current) return;
    lastOptimisticMutationNonceRef.current = chatListOptimisticMutationNonce;
    const mutation = useChatStore.getState().chatListOptimisticMutation;
    if (!mutation?.id) return;
    const id = String(mutation.id);
    const patch = mutation.patch && typeof mutation.patch === "object" ? mutation.patch : null;
    const activeView = buildActiveChatListViewFromStore(useChatStore.getState(), user);
    const hideClosedFromActiveList = shouldHideOptimisticClosedFromTab(tabRef.current, mutation, activeView);
    const closedPatch = isClosedAttendancePatch(patch);
    const isReopen =
      mutation.type === "encerrar_conversa_revert" || mutation.type === "reabrir_conversa";
    const isAssumeRevert = mutation.type === "assumir_conversa_revert";
    const membershipAfter =
      patch && mutation.previousRow ? { ...mutation.previousRow, ...patch, id } : patch ? { id, ...patch } : null;
    const dropAssumedFromActiveList =
      !isAssumeRevert &&
      membershipAfter &&
      shouldRemoveChatFromViewerList(
        membershipAfter,
        activeView
      );

    const bumpChipCounts = (row, delta) => {
      const keys = chatRowChipCountKeys(row);
      if (!keys.length) return;
      setChatFilterCounts((prev) => applyChatFilterCountsDelta(prev, keys, delta));
      if (keys.includes("em_atendimento")) {
        setEmAtendimentoBadgeCount((n) => Math.max(0, (Number(n) || 0) + delta));
      }
      if (keys.includes("aguardando_cliente")) {
        setAguardandoClienteBadgeCount((n) => Math.max(0, (Number(n) || 0) + delta));
      }
      if (keys.includes("pagamentos_pendentes")) {
        setPagamentosPendentesBadgeCount((n) => Math.max(0, (Number(n) || 0) + delta));
      }
      if (keys.includes("em_atraso")) {
        setEmAtrasoBadgeCount((n) => Math.max(0, (Number(n) || 0) + delta));
      }
      if (keys.includes("mensagens_disparadas")) {
        setMensagensDisparadasCount((n) => Math.max(0, (Number(n) || 0) + delta));
      }
    };
    // Reabertura: a trava local de encerramento sai mesmo que o card só chegue depois, pelo GET.
    if (isReopen) optimisticRemovedMinhaFilaRef.current.delete(id);

    const bumpMinhaFilaChip = (delta) => {
      setChatFilterCounts((prev) => applyChatFilterCountsDelta(prev, ["minha_fila"], delta));
    };

    if (closedPatch) {
      const before = mutation.previousRow;
      if (before && !isClosedAttendance(before)) {
        bumpChipCounts(before, -1);
        bumpChipCounts({ status_atendimento: "fechada", status_atendimento_real: "fechada" }, 1);
      }
    } else if (isReopen) {
      if (mutation.previousRow && isClosedAttendance(mutation.previousRow)) {
        bumpChipCounts(mutation.previousRow, -1);
      } else {
        bumpChipCounts({ status_atendimento: "fechada", status_atendimento_real: "fechada" }, -1);
      }
      const after = mutation.row || patch;
      if (after && !isClosedAttendance(after)) bumpChipCounts(after, 1);
    } else if (patch && mutation.previousRow && !isAssumeRevert) {
      const after = { ...mutation.previousRow, ...patch, id };
      const beforeKeys = chatRowChipCountKeys(mutation.previousRow);
      const afterKeys = chatRowChipCountKeys(after);
      const lost = beforeKeys.filter((k) => !afterKeys.includes(k));
      const myId = user?.id;
      const afterMine =
        after.atendente_id != null && myId != null && String(after.atendente_id) === String(myId);
      const gained = afterKeys.filter(
        (k) => !beforeKeys.includes(k) && (k !== "em_atendimento" || afterMine)
      );
      if (lost.length) setChatFilterCounts((prev) => applyChatFilterCountsDelta(prev, lost, -1));
      if (gained.length) {
        setChatFilterCounts((prev) => applyChatFilterCountsDelta(prev, gained, 1));
        if (gained.includes("em_atendimento")) {
          setEmAtendimentoBadgeCount((n) => Math.max(0, (Number(n) || 0) + 1));
        }
        if (gained.includes("aguardando_cliente")) {
          setAguardandoClienteBadgeCount((n) => Math.max(0, (Number(n) || 0) + 1));
        }
      }
    }

    if (closedPatch || dropAssumedFromActiveList) {
      removeChatIdFromFilterRowCaches(filterScopeKey, id);
    }

    const dropFromMinhaFilaList = (chatId) => {
      const current = Array.isArray(minhaFilaListRef.current) ? minhaFilaListRef.current : null;
      if (!current?.some((c) => String(c?.id) === String(chatId))) return;
      setMinhaFilaList(current.filter((c) => String(c?.id) !== String(chatId)));
    };

    if (hideClosedFromActiveList) {
      setChats((prev) => (Array.isArray(prev) ? prev.filter((c) => String(c?.id) !== id) : []));
      dropFromMinhaFilaList(id);
    } else if (isAssumeRevert && mutation.previousRow) {
      setChats((prev) => {
        const list = Array.isArray(prev) ? prev : [];
        if (list.some((c) => String(c?.id) === id)) {
          return list.map((c) => (String(c?.id) === id ? { ...c, ...mutation.previousRow, id } : c));
        }
        return [mutation.previousRow, ...list];
      });
    } else if (dropAssumedFromActiveList) {
      setChats((prev) => (Array.isArray(prev) ? prev.filter((c) => String(c?.id) !== id) : []));
      dropFromMinhaFilaList(id);
    } else if (patch) {
      const mergePatched = (c) => {
        if (String(c?.id) !== id) return c;
        const next = {
          ...c,
          ...patch,
          tags: Array.isArray(patch.tags) ? patch.tags : c.tags,
        };
        applyNewerOptimisticMembershipTo(next, patch, c);
        return next;
      };
      setChats((prev) => (Array.isArray(prev) ? prev : []).map(mergePatched));
      const currentMinhaFila = Array.isArray(minhaFilaListRef.current) ? minhaFilaListRef.current : null;
      if (currentMinhaFila?.some((c) => String(c?.id) === id)) {
        setMinhaFilaList(currentMinhaFila.map(mergePatched));
      }
    }

    if (mutation.removeFromMinhaFila) {
      const current = Array.isArray(minhaFilaListRef.current) ? minhaFilaListRef.current : null;
      const rowForRestore = mutation.row || (patch ? { id, ...patch } : null);
      const existingRemovedEntry = optimisticRemovedMinhaFilaRef.current.get(id);
      const removalReason =
        existingRemovedEntry?.reason === "encerrar_conversa" ? "encerrar_conversa" : mutation.type || null;
      const removalExpiresAt =
        existingRemovedEntry?.reason === "encerrar_conversa" && existingRemovedEntry?.expiresAt != null
          ? existingRemovedEntry.expiresAt
          : Date.now() + OPTIMISTIC_MINHA_FILA_REMOVE_TTL_MS;
      if (rowForRestore) {
        optimisticRemovedMinhaFilaRef.current.set(id, {
          row: rowForRestore,
          reason: removalReason,
          expiresAt: removalExpiresAt,
        });
      }
      if (current) {
        const removed = current.find((c) => String(c?.id) === id);
        const next = current.filter((c) => String(c?.id) !== id);
        if (removed) {
          optimisticRemovedMinhaFilaRef.current.set(id, {
            row: removed,
            reason: removalReason,
            expiresAt: removalExpiresAt,
          });
        }
        if (removed && next.length !== current.length) {
          setMinhaFilaList(next);
          const nextCount = countDistinctConversas(next);
          setMinhaFilaCount((prev) => (prev === nextCount ? prev : nextCount));
          bumpMinhaFilaChip(-1);
        }
      }
    }

    if (mutation.restoreMinhaFila) {
      const removedEntry = optimisticRemovedMinhaFilaRef.current.get(id);
      const isCloseTombstone = removedEntry?.reason === "encerrar_conversa";
      const isAllowedCloseRestore =
        mutation.type === "encerrar_conversa_revert" || mutation.type === "reabrir_conversa";
      if (isCloseTombstone && !isAllowedCloseRestore) {
        return;
      }
      optimisticRemovedMinhaFilaRef.current.delete(id);
      const current = Array.isArray(minhaFilaListRef.current) ? minhaFilaListRef.current : [];
      if (!current.some((c) => String(c?.id) === id)) {
        const restored = mutation.row || getOptimisticRemovedRow(removedEntry);
        // Defesa em profundidade (correção na origem): só entra na Minha fila quem PERTENCE de
        // fato ao usuário logado — status + atendente_id, espelhando a regra estrita do backend
        // (rowVisibleInPostFilteredList / conversaPertenceAMinhaFila). Este é o único ponto por
        // onde um evento realtime insere uma linha NOVA na minhaFilaList; qualquer emissor que
        // peça `restoreMinhaFila: true` sem revalidar (assumir/auto-assumir revert, etc.) é
        // barrado aqui, garantindo que uma conversa de OUTRO atendente nunca apareça na Minha fila.
        if (restored && !conversaPertenceAMinhaFila(restored, user?.id)) {
          return;
        }
        if (restored) {
          const activeView = buildActiveChatListViewFromStore(useChatStore.getState(), user);
          if (activeView.tab === "minha_fila" && shouldInsertChatRowInActiveList(restored, activeView)) {
            useChatStore.getState().addChat(restored);
          }
          const next = [restored, ...current];
          setMinhaFilaList(next);
          const nextCount = countDistinctConversas(next);
          setMinhaFilaCount((prev) => (prev === nextCount ? prev : nextCount));
          if (
            activeView.tab === "minha_fila" &&
            activeView.searchActive !== true &&
            Array.isArray(minhaFilaListRef.current)
          ) {
            /* Lista ao vivo: o chip alcança o nº de cards, não soma 1 às cegas. O contador do
               servidor pode já ter incluído esta conversa — somar deixava "4" com 3 cards. */
            setChatFilterCounts((prev) => {
              const falta = nextCount - (Number(prev?.minha_fila) || 0);
              return falta > 0 ? applyChatFilterCountsDelta(prev, ["minha_fila"], falta) : prev;
            });
          } else {
            bumpMinhaFilaChip(1);
          }
          if (!isReopen && !closedPatch && mutation.bumpStatusChips) bumpChipCounts(restored, 1);
        }
      }
    }
  }, [chatListOptimisticMutationNonce, setChats, filterScopeKey, user]);

  const applyFiltersDataToState = useCallback((data) => {
    setAllTags(data?.tags ?? []);
    setAtendentes(data?.atendentes ?? []);
    setDepartamentos(data?.departamentos ?? []);
  }, []);

  /**
   * Departamentos no mount: chips/filtros Financeiro dependem do nome "Financeiro" na lista.
   * Antes só carregava ao abrir o painel de filtros ou após F5 (sessionStorage).
   */
  useEffect(() => {
    if (!filterScopeKey) return undefined;
    financeiroBadgesPrimedRef.current = false;
    const cached = getChatListFiltersDataCache();
    if (Array.isArray(cached?.departamentos) && cached.departamentos.length > 0) {
      setDepartamentos(cached.departamentos);
      return undefined;
    }
    let cancelled = false;
    const run = () => {
      loadChatListFiltersDataOnce({ listarTags, api, scopeKey: filterScopeKey }).then((data) => {
        if (cancelled || !data) return;
        if (Array.isArray(data.departamentos) && data.departamentos.length > 0) {
          setDepartamentos(data.departamentos);
        }
      });
    };
    if (isMobileLayout) {
      const cancel = scheduleAfterInitialPaint(run, MOBILE_FILTERS_BOOT_DELAY_MS);
      return () => {
        cancelled = true;
        cancel();
      };
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [filterScopeKey, isMobileLayout]);

  useEffect(() => {
    if (!filterScopeKey) return undefined;
    if (isMobileLayout && !hasListRows) {
      mobileCountsBootSkippedRef.current = true;
      return undefined;
    }
    if (isMobileLayout && mobileCountsBootSkippedRef.current) {
      mobileCountsBootSkippedRef.current = false;
      return undefined;
    }
    let cancelled = false;
    const delay = isMobileLayout ? MOBILE_COUNTS_DELAY_MS : 0;
    const run = () => {
      // reuseIfFresh: a lista esvaziar/encher (hasListRows) re-dispara este efeito com os mesmos
      // parâmetros — sem isso saíam 2-3 GET /chats/counts por troca de aba.
      if (!cancelled) void refreshChatFilterCounts({ reuseIfFresh: true });
    };
    if (delay > 0) {
      const cancel = scheduleAfterInitialPaint(run, delay);
      return () => {
        cancelled = true;
        cancel();
      };
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [
    filterScopeKey,
    tagFilter,
    departamentoFilter,
    dataInicio,
    dataFim,
    debouncedSearch,
    adminAtendenteFilterId,
    refreshChatFilterCounts,
    isMobileLayout,
    hasListRows,
  ]);

  /** Tags/atendentes/setores: sob demanda ao abrir painel; fetch imediato se cache incompleto. */
  useEffect(() => {
    if (!showFilters) return undefined;
    const cached = getChatListFiltersDataCache();
    if (cached.tags != null) setAllTags(cached.tags);
    if (cached.atendentes != null) setAtendentes(cached.atendentes);
    if (cached.departamentos != null) setDepartamentos(cached.departamentos);
    if (cached.tags != null && cached.atendentes != null && cached.departamentos != null) {
      setFiltersAuxLoading(false);
      return undefined;
    }
    let cancelled = false;
    setFiltersAuxLoading(true);
    loadChatListFiltersDataOnce({ listarTags, api, scopeKey: filterScopeKey })
      .then((data) => {
        if (cancelled) return;
        applyFiltersDataToState(data);
      })
      .finally(() => {
        if (!cancelled) setFiltersAuxLoading(false);
      });
    return () => {
      cancelled = true;
      setFiltersAuxLoading(false);
    };
  }, [showFilters, filterScopeKey, applyFiltersDataToState]);

  /** Pré-aquece tags/atendentes em idle (departamentos já no mount para chips Financeiro). */
  useEffect(() => {
    if (listLoading && !hasListRows) return undefined;
    const cached = getChatListFiltersDataCache();
    if (cached.tags != null && cached.atendentes != null && cached.departamentos != null) {
      return undefined;
    }
    let cancelled = false;
    const delay = isMobileLayout
      ? MOBILE_FILTERS_PREWARM_DELAY_MS
      : hasListRows ? 400 : 900;
    const cancel = scheduleAfterInitialPaint(() => {
      loadChatListFiltersDataOnce({ listarTags, api, scopeKey: filterScopeKey }).then((data) => {
        if (cancelled) return;
        if (Array.isArray(data?.departamentos) && data.departamentos.length > 0) {
          setDepartamentos((prev) => (prev.length > 0 ? prev : data.departamentos));
        }
      });
    }, delay);
    return () => {
      cancelled = true;
      cancel();
    };
  }, [listLoading, hasListRows, filterScopeKey, isMobileLayout]);

  /** Admin “Por funcionário”: só /usuarios, ao abrir o painel (não no mount). */
  useEffect(() => {
    if (!adminAtendentePanelOpen || !isAppAdmin(user)) return undefined;
    const cached = getChatListFiltersDataCache();
    if (cached.atendentes != null) {
      if (atendentes.length === 0) setAtendentes(cached.atendentes);
      return undefined;
    }
    let cancelled = false;
    loadChatListAtendentesOnce(api, filterScopeKey).then((list) => {
      if (!cancelled) setAtendentes(list);
    });
    return () => {
      cancelled = true;
    };
  }, [adminAtendentePanelOpen, user, atendentes.length, filterScopeKey]);

  // atalhos
  useEffect(() => {
    function onKeyDown(e) {
      const k = e.key.toLowerCase();

      if (e.ctrlKey && k === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }

      if (e.ctrlKey && k === "f") {
        e.preventDefault();
        setShowFilters((v) => !v);
      }

      if (k === "escape") {
        if (novoContatoModalOpen) {
          setNovoContatoModalOpen(false);
          return;
        }
        if (adminAtendentePanelOpen) {
          setAdminAtendentePanelOpen(false);
          return;
        }
        if (showNovoMenu) {
          setShowNovoMenu(false);
          return;
        }
        /* Com conversa aberta, ESC sai da conversa (ConversaView) — não reseta filtros da lista. */
        if (useConversaStore.getState().selectedId != null) return;
        // ESC: fecha filtros e limpa busca
        clearAdminAtendenteFilter();
        resetFiltersToDefault();
        setLoteAusenciaMsg("");
        setLoteAusenciaConfirm("");
        setShowNovoMenu(false);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    novoContatoModalOpen,
    adminAtendentePanelOpen,
    setAdminAtendentePanelOpen,
    clearAdminAtendenteFilter,
    resetFiltersToDefault,
    showNovoMenu,
    user?.atendimento_modo_simples,
  ]);

  // posiciona menu abaixo do botão Novo
  useEffect(() => {
    if (!showNovoMenu || !novoBtnRef.current) return;
    const updatePosition = () => {
      const btn = novoBtnRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const menuWidth = Math.min(240, Math.max(160, window.innerWidth - 16));
      const left = Math.min(
        Math.max(8, rect.right - menuWidth),
        Math.max(8, window.innerWidth - menuWidth - 8)
      );
      const top = Math.min(
        Math.max(8, rect.bottom + 6),
        Math.max(8, window.innerHeight - 168)
      );
      setMenuPosition({ top, left, width: menuWidth });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [showNovoMenu]);

  // fecha menu "Novo" ao clicar fora
  useEffect(() => {
    if (!showNovoMenu) return;

    function onPointerDown(e) {
      const btn = novoBtnRef.current;
      const menu = novoMenuRef.current;
      const target = e.target;
      if (!target) return;

      if (btn && btn.contains(target)) return;
      if (menu && menu.contains(target)) return;

      setShowNovoMenu(false);
    }

    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [showNovoMenu]);

  const emitNovoAction = useCallback(
    (type) => {
      setShowNovoMenu(false);

      if (type === "novo_contato") {
        setNovoContatoModalOpen(true);
        return;
      }

      const routes = {
        novo_grupo: "/atendimento/novo-grupo",
        nova_comunidade: "/comunidades",
      };

      const path = routes[type];
      if (path) navigate(path);
    },
    [navigate]
  );

  const handleToggleNovoMenu = useCallback((e) => {
    e.stopPropagation();
    setShowNovoMenu((v) => !v);
  }, []);


  const handleOpenOrcamentoAvulso = useCallback(() => {
    setShowOrcamentoAvulso(true);
  }, []);

  const handleNovoContatoMenu = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      emitNovoAction("novo_contato");
    },
    [emitNovoAction]
  );

  const handleNovoGrupoMenu = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      emitNovoAction("novo_grupo");
    },
    [emitNovoAction]
  );

  const handleNovaComunidadeMenu = useCallback(
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      emitNovoAction("nova_comunidade");
    },
    [emitNovoAction]
  );

  const handleSelecionarConversa = useCallback((chatId) => {
    if (chatId == null || chatId === undefined || chatId === "") return;
    const st = useConversaStore.getState();
    if (
      String(st.selectedId ?? "") === String(chatId) &&
      st.conversa?.id != null &&
      String(st.conversa.id) === String(chatId) &&
      !st.loading &&
      !st.loadError
    ) {
      return;
    }
    if (isMobileLayout) {
      scrollSaveRef.current = scrollRef.current?.scrollTop ?? 0;
    }
    carregarConversa(chatId);
  }, [carregarConversa, isMobileLayout]);

  const handleOpenClienteSemConversa = useCallback(async (cliente_id, whatsapp_instance_id) => {
    if (!cliente_id) return;
    try {
      const { conversa } = await abrirConversaCliente(cliente_id, whatsapp_instance_id);
      if (conversa?.id) {
        addChat(conversa);
        if (typeof window !== "undefined" && window.matchMedia("(max-width: 640px)").matches) {
          scrollSaveRef.current = 0;
          if (scrollRef.current) scrollRef.current.scrollTop = 0;
        }
        carregarConversa(conversa.id);
      }
    } catch (e) {
      console.error("Erro ao abrir conversa do cliente:", e);
      // O interceptor global só avisa em 5xx/403/429. Sem isto, um 400 (ex.: telefone do
      // contato inválido para WhatsApp) deixava o clique sem nenhuma resposta na tela.
      const status = e?.response?.status;
      const motivo = e?.response?.data?.error;
      if (status && status !== 403 && status < 500 && status !== 429) {
        showToast({
          type: "error",
          title: "Abrir conversa",
          message: String(motivo || "Não foi possível abrir a conversa deste contato."),
        });
      }
    }
  }, [addChat, carregarConversa, showToast]);

  /**
   * Clicou num telefone dentro de um balão → abre (ou cria) a conversa desse número.
   * Reutiliza `abrirConversaPorTelefone` — o MESMO caminho "estilo WhatsApp" do cartão de
   * contato compartilhado: primeiro procura conversa existente por variantes do número
   * (com/sem o 9), depois cria via /chats/contato e só então cai no /clientes. O ChatList
   * está sempre montado na página de atendimento, então o evento chega no desktop e no mobile.
   */
  useEffect(() => {
    async function onOpenByPhone(event) {
      const telefone = event?.detail?.telefone;
      if (!telefone) return;
      // Este ouvinte atendeu: o pedido do deep link (se era ele) não fica pendurado.
      consumirAberturaPendente();
      if (openByPhoneBusyRef.current) return;
      openByPhoneBusyRef.current = true;
      try {
        // Abre o número na mesma linha WhatsApp da conversa em que ele foi clicado
        // (empresas com vários números exigem instância; single-instance resolve sozinho).
        const abertaAtual = useConversaStore.getState().conversa;
        const instanceId =
          abertaAtual?.whatsapp_instance_id ?? abertaAtual?.whatsappInstanceId ?? undefined;
        const { conversa } = await abrirConversaPorTelefone(null, telefone, instanceId);
        if (conversa?.id != null) {
          addChat(conversa);
          loadRef.current?.();
          if (isMobileLayout) {
            scrollSaveRef.current = 0;
            if (scrollRef.current) scrollRef.current.scrollTop = 0;
          }
          carregarConversa(conversa.id);
          setUnread(conversa.id, 0);
          return;
        }
        showToast({
          type: "warning",
          title: "Conversa",
          message: "Não foi possível abrir a conversa deste número.",
        });
      } catch (err) {
        const data = err?.response?.data;
        const msg =
          (typeof data?.erro === "string" && data.erro.trim()) ||
          (typeof data?.error === "string" && data.error.trim()) ||
          (typeof data?.detalhe === "string" && data.detalhe.trim()) ||
          friendlyApiError(err, "Não foi possível abrir a conversa deste número.");
        showToast({ type: "error", title: "Não foi possível abrir a conversa", message: String(msg) });
      } finally {
        openByPhoneBusyRef.current = false;
      }
    }
    window.addEventListener(OPEN_CONVERSA_BY_PHONE_EVENT, onOpenByPhone);
    // Link do CRM (`/atendimento?telefone=`) que chegou antes de a lista montar.
    const pendente = consumirAberturaPendente();
    if (pendente) onOpenByPhone({ detail: { telefone: pendente } });
    return () => window.removeEventListener(OPEN_CONVERSA_BY_PHONE_EVENT, onOpenByPhone);
  }, [addChat, carregarConversa, setUnread, showToast, isMobileLayout]);

  /*
   * Foco depois de Limpar/Apagar/Bloquear (revisão A3-03): quem abriu o diálogo é o item do
   * menu, que já saiu da tela — o foco caía no body e o teclado recomeçava do topo. O plano B
   * do ConfirmDialog é o chevron da MESMA linha, procurado só na hora de fechar (a lista é
   * virtual: o nó do momento da abertura pode já ter sido trocado). Linha apagada → nada.
   */
  const confirmChatIdRef = useRef(null);
  const confirmReturnFocusRef = useMemo(
    () => ({
      get current() {
        const id = confirmChatIdRef.current;
        if (id == null || typeof document === "undefined") return null;
        const sel = `.chat-list-root .chat-list-row[data-chat-id="${String(id).replace(/["\\]/g, "")}"]`;
        const row = document.querySelector(sel);
        return row?.querySelector(".chat-row-action-trigger") || row || null;
      },
    }),
    []
  );

  const onRequestConfirmClear = useCallback((payload) => {
    confirmChatIdRef.current = payload?.chatId ?? null;
    setConfirmClear(payload);
  }, []);

  const onRequestConfirmDelete = useCallback((payload) => {
    confirmChatIdRef.current = payload?.chatId ?? null;
    setConfirmDelete(payload);
  }, []);

  const onRequestConfirmBlock = useCallback((payload) => {
    confirmChatIdRef.current = payload?.chatId ?? null;
    setConfirmBlock(payload);
  }, []);

  const onReloadList = useCallback(() => {
    loadRef.current?.({ background: true });
  }, []);

  /**
   * "Tentar de novo" do painel de erro da lista (A3-01). Sem `background` forçado: lista vazia
   * recarrega em primeiro plano (o esqueleto aparece e o atendente vê que algo aconteceu);
   * com linhas antigas à vista, recarrega por trás sem apagá-las.
   */
  const onRetryList = useCallback(() => {
    loadRef.current?.();
  }, []);

  const runConfirmedBlock = useCallback(async () => {
    if (!confirmBlock?.chatId) return;
    const { chatId, bloquear } = confirmBlock;
    setConfirmBlock(null);
    try {
      const data = await toggleBlockContact(chatId, bloquear);
      rememberContactBlockState(chatId, data?.bloqueado ?? bloquear);
      showToast({
        type: "success",
        title: bloquear ? "Contato bloqueado" : "Contato desbloqueado",
        message: bloquear
          ? "O contato foi bloqueado no seu WhatsApp."
          : "O contato foi desbloqueado no seu WhatsApp.",
      });
    } catch (e) {
      showToast({
        type: "error",
        title: bloquear ? "Não foi possível bloquear" : "Não foi possível desbloquear",
        message: friendlyApiError(e, "Não foi possível concluir esta ação. Tente de novo."),
      });
    }
  }, [confirmBlock, showToast]);

  const runConfirmedClear = useCallback(async () => {
    if (!confirmClear?.chatId) return;
    const { chatId, isOpenConversation } = confirmClear;
    setConfirmClear(null);
    try {
      await clearConversation(chatId);
      useChatStore.getState().updateChat({
        id: chatId,
        ultima_mensagem: null,
        ultima_mensagem_preview: null,
        unread_count: 0,
        tem_novas_mensagens: false,
        tem_novas_mensagens_em_atendimento: false,
      });
      if (isOpenConversation) {
        useConversaStore.setState({ mensagens: [] });
      }
      showToast({
        type: "success",
        title: "Conversa limpa",
        message: "As mensagens foram removidas com sucesso.",
      });
      loadRef.current?.();
    } catch (e) {
      const msg = friendlyApiError(e, "Não foi possível limpar a conversa.");
      showToast({ type: "error", title: "Não foi possível limpar", message: msg });
      loadRef.current?.();
    }
  }, [confirmClear, showToast]);

  const runConfirmedDelete = useCallback(async () => {
    if (!confirmDelete?.chatId) return;
    const { chatId, isOpenConversation } = confirmDelete;
    setConfirmDelete(null);
    try {
      const resp = await deleteConversation(chatId);
      const noWhatsapp = resultadoExclusaoNoWhatsapp(resp);
      useChatStore.getState().removeChat(chatId);
      if (isOpenConversation) {
        useConversaStore.setState({
          selectedId: null,
          conversa: null,
          mensagens: [],
          tags: [],
        });
      }
      showToast(
        noWhatsapp.ok
          ? { type: "success", title: "Conversa apagada", message: "Apagada no sistema e no WhatsApp do celular." }
          : { type: "warning", title: "Apagada só no sistema", message: noWhatsapp.aviso }
      );
      loadRef.current?.();
    } catch (e) {
      const msg = friendlyApiError(e, "Não foi possível apagar a conversa.");
      showToast({ type: "error", title: "Não foi possível apagar", message: msg });
      loadRef.current?.();
    }
  }, [confirmDelete, showToast]);

  const adminPorFuncionarioAtivo =
    adminAtendenteFilterId != null && String(adminAtendenteFilterId).trim() !== "";

  const showSetorFilter = isAppAdmin(user);
  const showAusenciaLote = isSupervisorOrAdmin(user);
  // Só quem passa no gate de /configuracoes/whatsapp pode cair direto no QR Code.
  const podeAbrirConexaoWhatsapp = isSupervisorOrAdmin(user);

  const handleClearAdminAtendenteFilter = useCallback(() => {
    clearChatSearch();
    clearAdminAtendenteFilter();
  }, [clearAdminAtendenteFilter, clearChatSearch]);

  const advancedFiltersSlot = useMemo(
    () => (
      <ChatListAdvancedFiltersPanel
        open={showFilters}
        filtersAuxLoading={filtersAuxLoading}
        separarMensagensDisparadasLigado={separarMensagensDisparadasLigado}
        statusFilter={statusFilter}
        onStatusFilterChange={handleStatusFilterChange}
        tagFilter={tagFilter}
        onTagFilterChange={handleTagFilterChange}
        allTags={allTags}
        showSetorFilter={showSetorFilter}
        departamentoFilter={departamentoFilter}
        onDepartamentoFilterChange={handleDepartamentoFilterChange}
        departamentos={departamentos}
        atendenteFilter={atendenteFilter}
        onAtendenteFilterChange={handleAtendenteFilterChange}
        atendentes={atendentes}
        showWhatsappInstanceFilter={showWhatsappInstanceFilter}
        whatsappInstanceFilter={whatsappInstanceFilter}
        onWhatsappInstanceFilterChange={handleWhatsappInstanceFilterChange}
        whatsappInstances={whatsappInstances}
        dataInicio={dataInicio}
        onDataInicioChange={handleDataInicioChange}
        dataFim={dataFim}
        onDataFimChange={handleDataFimChange}
        mineOnly={mineOnly}
        onMineOnlyChange={handleMineOnlyChange}
        onlyFinalizadasAusencia={onlyFinalizadasAusencia}
        onOnlyFinalizadasAusenciaChange={handleOnlyFinalizadasAusenciaChange}
        aguardandoClienteOnly={aguardandoClienteOnly}
        onAguardandoClienteOnlyChange={handleAguardandoClienteOnlyChange}
        showFinanceiroFilters={isFinanceiroUser}
        pagamentosPendentesOnly={pagamentosPendentesOnly}
        onPagamentosPendentesOnlyChange={handlePagamentosPendentesOnlyChange}
        emAtrasoOnly={emAtrasoOnly}
        onEmAtrasoOnlyChange={handleEmAtrasoOnlyChange}
        order={order}
        onOrderChange={handleOrderChange}
        tempoParadoFilter={tempoParadoFilter}
        onTempoParadoFilterChange={handleTempoParadoFilterChange}
        showAusenciaLote={showAusenciaLote}
        loteAusenciaBusy={loteAusenciaBusy}
        loteAusenciaMsg={loteAusenciaMsg}
        loteAusenciaConfirm={loteAusenciaConfirm}
        onLoteAusenciaConfirmChange={setLoteAusenciaConfirm}
        loteAusenciaConfirmPhrase={CONFIRM_LOTE_AUSENCIA}
        onLoteAusenciaSimular={handleLoteAusenciaSimular}
        onLoteAusenciaExecutar={handleLoteAusenciaExecutar}
      />
    ),
    [
      showFilters,
      filtersAuxLoading,
      separarMensagensDisparadasLigado,
      statusFilter,
      handleStatusFilterChange,
      tagFilter,
      handleTagFilterChange,
      allTags,
      showSetorFilter,
      departamentoFilter,
      handleDepartamentoFilterChange,
      departamentos,
      atendenteFilter,
      handleAtendenteFilterChange,
      atendentes,
      showWhatsappInstanceFilter,
      whatsappInstanceFilter,
      handleWhatsappInstanceFilterChange,
      whatsappInstances,
      dataInicio,
      handleDataInicioChange,
      dataFim,
      handleDataFimChange,
      mineOnly,
      handleMineOnlyChange,
      onlyFinalizadasAusencia,
      handleOnlyFinalizadasAusenciaChange,
      aguardandoClienteOnly,
      handleAguardandoClienteOnlyChange,
      isFinanceiroUser,
      pagamentosPendentesOnly,
      handlePagamentosPendentesOnlyChange,
      emAtrasoOnly,
      handleEmAtrasoOnlyChange,
      order,
      handleOrderChange,
      tempoParadoFilter,
      handleTempoParadoFilterChange,
      showAusenciaLote,
      loteAusenciaBusy,
      loteAusenciaMsg,
      loteAusenciaConfirm,
      handleLoteAusenciaSimular,
      handleLoteAusenciaExecutar,
    ]
  );

  return (
    <div className="chat-list-root">
      <ChatListHeaderBar
        novoBtnRef={novoBtnRef}
        showNovoMenu={showNovoMenu}
        showFilters={showFilters}
        menuPosition={menuPosition}
        novoMenuRef={novoMenuRef}
        onToggleNovoMenu={handleToggleNovoMenu}
        onToggleFilters={handleToggleFilters}
        onNovoContato={handleNovoContatoMenu}
        onNovoGrupo={handleNovoGrupoMenu}
        onNovaComunidade={handleNovaComunidadeMenu}
        canCriarOrcamentoWm={canCriarOrcamentoWm}
        onOpenOrcamentoAvulso={handleOpenOrcamentoAvulso}
      />

      <ChatListBody
        scrollRef={scrollRef}
        scrollSaveRef={scrollSaveRef}
        scrollTopNoncePrevRef={scrollTopNoncePrevRef}
        searchRef={searchRef}
        searchClearNonce={searchClearNonce}
        searchInput={searchInput}
        onSearchInputChange={handleSearchInputChange}
        onSearchDebounced={handleSearchDebounced}
        onClearSearch={clearChatSearch}
        isMobileLayout={isMobileLayout}
        rowCurrentUserId={rowCurrentUserId}
        user={user}
        separarMensagensDisparadasLigado={separarMensagensDisparadasLigado}
        debouncedSearch={debouncedSearch}
        statusFilter={statusFilter}
        tagFilter={tagFilter}
        departamentoFilter={departamentoFilter}
        atendenteFilter={atendenteFilter}
        whatsappInstanceFilter={whatsappInstanceFilter}
        mineOnly={mineOnly}
        order={order}
        tab={tab}
        minhaFilaList={minhaFilaList}
        chatFilterCounts={chatFilterCounts}
        activeListTotalCount={activeListTotalCount}
        adminAtendenteFilterId={adminAtendenteFilterId}
        onlyFinalizadasAusencia={onlyFinalizadasAusencia}
        aguardandoClienteOnly={aguardandoClienteOnly}
        pagamentosPendentesOnly={pagamentosPendentesOnly}
        emAtrasoOnly={emAtrasoOnly}
        isFinanceiroUser={isFinanceiroUser}
        pendentesFuncionarioSet={pendentesFuncionarioSet}
        minhaFilaCount={minhaFilaCount}
        emAtendimentoBadgeCount={emAtendimentoBadgeCount}
        aguardandoClienteBadgeCount={aguardandoClienteBadgeCount}
        pagamentosPendentesBadgeCount={pagamentosPendentesBadgeCount}
        emAtrasoBadgeCount={emAtrasoBadgeCount}
        mensagensDisparadasCount={mensagensDisparadasCount}
        supervisaoResumo={supervisaoResumo}
        pendentesFuncionarioIds={pendentesFuncionarioIds}
        zapFilterSkeleton={zapFilterSkeleton}
        setZapFilterSkeleton={setZapFilterSkeleton}
        adminPorFuncionarioAtivo={adminPorFuncionarioAtivo}
        atendentes={atendentes}
        adminAtendentePanelOpen={adminAtendentePanelOpen}
        setAdminAtendentePanelOpen={setAdminAtendentePanelOpen}
        setAdminAtendenteFilterId={setAdminAtendenteFilterId}
        clearAdminAtendenteFilter={handleClearAdminAtendenteFilter}
        setShowNovoMenu={setShowNovoMenu}
        setShowFilters={setShowFilters}
        setTab={setTab}
        onClearPendenciaAtiva={clearPendenciaAtiva}
        setNovoContatoModalOpen={setNovoContatoModalOpen}
        onSelect={handleSelecionarConversa}
        onOpenClienteSemConversa={handleOpenClienteSemConversa}
        onRequestConfirmClear={onRequestConfirmClear}
        onRequestConfirmDelete={onRequestConfirmDelete}
        onRequestConfirmBlock={onRequestConfirmBlock}
        onReloadList={onReloadList}
        onRetryList={onRetryList}
        canLoadMoreChats={chatListPage.hasMore}
        loadingMoreChats={chatListPage.loading}
        loadMoreChatsError={chatListPage.error}
        onLoadMoreChats={handleLoadMoreChats}
        listRefreshing={listRefreshing}
        middleSlot={null}
        filtersPanelSlot={advancedFiltersSlot}
        conversaIdsPendenciaAtiva={conversaIdsPendenciaAtiva}
        hasActivePendencia={!!pendenciaAtiva}
      />
      {/*
        Aviso "WhatsApp desconectado" no RODAPÉ da coluna (27/11/2026). O status só é lido depois
        da 1.ª pintura (400ms; 3,2s no celular), então no topo ele chegava DEPOIS da lista e
        empurrava todas as conversas 49px para baixo — debaixo do cursor de quem ia clicar
        (clique na conversa errada; também era a causa do "flake" do toggle do menu de ações no
        e2e). No rodapé só a área de rolagem encolhe: nada do que está à vista se mexe.
      */}
      {zapiStatusLoaded && zapiConnected === false && (
        <div className="chat-list-zapi-alert" role="alert">
          <TriangleAlert className="chat-list-zapi-alert__icon" size={16} strokeWidth={2} aria-hidden="true" />
          <span>
            WhatsApp desconectado — mensagens não serão entregues.{" "}
            <button
              type="button"
              className="chat-list-zapi-alert__link"
              onClick={() =>
                // Quem pode abrir a tela de conexão vai direto para o QR Code
                // (a página gera o código sozinha); os demais, para Configurações.
                navigate(
                  podeAbrirConexaoWhatsapp ? "/configuracoes/whatsapp" : "/configuracoes"
                )
              }
            >
              Reconectar
            </button>
          </span>
        </div>
      )}

      {/* `danger` (A3-07): limpar é irreversível e limpa também no WhatsApp conectado. */}
      <ConfirmDialog
        open={confirmClear != null}
        title="Limpar esta conversa?"
        confirmLabel="Limpar mensagens"
        cancelLabel="Cancelar"
        danger
        returnFocusRef={confirmReturnFocusRef}
        onCancel={() => setConfirmClear(null)}
        onConfirm={() => {
          void runConfirmedClear();
        }}
      >
        <p style={{ margin: 0 }}>
          Todas as mensagens serão removidas. A conversa permanece na lista.
          As mensagens também serão limpas no seu WhatsApp (o número conectado); não afeta o aparelho do cliente.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmDelete != null}
        title="Apagar conversa permanentemente?"
        confirmLabel="Apagar"
        cancelLabel="Cancelar"
        danger
        returnFocusRef={confirmReturnFocusRef}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          void runConfirmedDelete();
        }}
      >
        <p style={{ margin: 0 }}>
          Esta ação não pode ser desfeita. O histórico e dados vinculados podem ser removidos conforme as regras do sistema.
          A conversa também será apagada no seu WhatsApp (o número conectado). Isso não apaga a conversa no aparelho do cliente.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmBlock != null}
        title={
          confirmBlock?.bloquear
            ? `Bloquear ${confirmBlock?.nome || "este contato"}?`
            : `Desbloquear ${confirmBlock?.nome || "este contato"}?`
        }
        confirmLabel={confirmBlock?.bloquear ? "Bloquear" : "Desbloquear"}
        cancelLabel="Cancelar"
        danger={confirmBlock?.bloquear === true}
        returnFocusRef={confirmReturnFocusRef}
        onCancel={() => setConfirmBlock(null)}
        onConfirm={() => {
          void runConfirmedBlock();
        }}
      >
        <p style={{ margin: 0 }}>
          {confirmBlock?.bloquear
            ? "O contato será bloqueado no seu WhatsApp (o número conectado): ele não poderá enviar mensagens nem ligar para você. Você pode desbloquear depois."
            : "O contato será desbloqueado no seu WhatsApp (o número conectado) e voltará a poder trocar mensagens normalmente."}
        </p>
      </ConfirmDialog>


      {/*
        Orçamento AVULSO (balcão): o MESMO OrcamentoDrawer da conversa, montado aqui sem conversa.
        `conversaId={null}` liga o modo avulso no drawer (corpo de preparar sem conversa_id, e o
        backend pula a checagem de acesso à conversa). Sem `clienteNomeSugerido` (o atendente
        escolhe o cliente) e sem `onEnviarAoCliente` (não há conversa para onde enviar — o
        resultado cai no "Copiar resumo"). Gate de módulo+permissão idêntico ao botão da conversa.
      */}
      {showOrcamentoAvulso && canCriarOrcamentoWm ? (
        <Suspense fallback={null}>
          <OrcamentoDrawer
            open
            onClose={() => setShowOrcamentoAvulso(false)}
            conversaId={null}
            companyId={user?.company_id ?? null}
            userId={user?.id ?? null}
          />
        </Suspense>
      ) : null}

      <NovoContatoModal
        open={novoContatoModalOpen}
        onClose={() => setNovoContatoModalOpen(false)}
        onSuccess={(conversa, extra) => {
          if (conversa?.id) {
            addChat(conversa);
            load();
            carregarConversa(conversa.id);
            setUnread(conversa.id, 0);
            showToast({
              type: "success",
              title: "Contato pronto",
              message: "Conversa iniciada. Você já pode enviar mensagens.",
            });
            return;
          }
          if (extra?.cliente?.id != null) {
            load();
            showToast({
              type: "success",
              title: "Cliente cadastrado",
              message: "O contato foi salvo. Abra a conversa depois pelo telefone ou pela lista de clientes.",
            });
          }
        }}
      />
    </div>
  );
}
