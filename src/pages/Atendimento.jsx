import { Suspense, useEffect, useRef } from "react";
import { lazyWithRetry as lazy } from "../runtime/lazyWithRetry";
import { Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { SkeletonChatList } from "../components/feedback/Skeleton";
import "../components/feedback/skeleton.css";
import { useConversaStore } from "../conversa/conversaStore";
import { useChatStore } from "../chats/chatsStore";
import { useWhatsappInstancesStore } from "../chats/whatsappInstancesStore";
import { applyDocumentTitle } from "../socket/socket";
import { useMatchMedia } from "../hooks/useMatchMedia";
import { WA_ATENDIMENTO_CHAT_HISTORY_KEY } from "../atendimento/atendimentoMobileHistory";
import { depoisDoVoltarEmVoo, haVoltarEmVoo } from "../atendimento/useMobileOverlayBack";
import AtendimentoEmptyState from "../atendimento/AtendimentoEmptyState";
import { agendarAberturaPorTelefone } from "../chats/openConversaByPhoneBridge";

const ChatList = lazy(() => import("../chats/chatList"));
const ConversaView = lazy(() => import("../conversa/ConversaView"));

function ChatListPanelFallback() {
  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        background: "var(--ds-surface-1)",
      }}
      aria-busy="true"
      aria-live="polite"
    >
      <SkeletonChatList />
    </div>
  );
}

function ConversaPanelFallback() {
  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "var(--wa-bg, var(--ds-chat-bg))",
        color: "var(--wa-text-muted, var(--ds-text-muted))",
        fontSize: 14,
      }}
      aria-busy="true"
      aria-live="polite"
    >
      Carregando…
    </div>
  );
}

export default function Atendimento() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const carregarConversa = useConversaStore((s) => s.carregarConversa);
  const selectedId = useConversaStore((s) => s.selectedId);
  /** Mesmo breakpoint do header compacto da conversa — só mobile. */
  const isAtendimentoMobileNav = useMatchMedia("(max-width: 640px)");
  const prevSelectedRef = useRef(null);
  const mobileHistoryArmedRef = useRef(false);

  const unreadTitleTotal = useChatStore((s) => Number(s.unreadTotal) || 0);

  useEffect(() => {
    applyDocumentTitle(unreadTitleTotal);
  }, [unreadTitleTotal]);

  /* Barra final (`/atendimento/`) também é a raiz: antes caía no <Outlet/>, que não tem rota
     aninhada, e a área da conversa ficava vazia mesmo com conversa selecionada. */
  const isRoot = location.pathname.replace(/\/+$/, "") === "/atendimento";
  const openConversaId = location.state?.openConversaId;
  const hasSelectedConversa = selectedId != null && selectedId !== "";

  /*
   * ORDEM IMPORTA: os dois pedidos de abertura (state e ?conversa=) rodam ANTES do efeito que empilha
   * a entrada da conversa. Se já havia conversa selecionada ao montar, empilhar primeiro deixava o
   * pedido preso na entrada de BAIXO (o replace só limpa a do topo), e voltar para ela reabria a
   * conversa — inclusive uma recém-excluída, com tela de erro (30/11/2026).
   */
  useEffect(() => {
    if (openConversaId) {
      carregarConversa(openConversaId);
      navigate("/atendimento", { replace: true, state: {} });
    }
  }, [openConversaId, carregarConversa, navigate]);

  useEffect(() => {
    const q = searchParams.get("conversa");
    if (q) {
      carregarConversa(q);
      /*
       * `replace` é opção do 2.º argumento — dentro do objeto de destino era ignorado e cada
       * abertura por ?conversa= empilhava uma entrada no histórico: o «voltar» do browser
       * caía outra vez no URL com o parâmetro e reabria a conversa em ciclo.
       */
      navigate({ pathname: "/atendimento", search: "" }, { replace: true });
    }
  }, [searchParams, carregarConversa, navigate]);

  /*
   * Deep link do CRM Avançado: `/atendimento?telefone=5534999998888` abre (ou cria) a conversa
   * desse número pelo mesmo caminho do telefone clicável no balão. Limpa a URL com `replace`
   * para o «voltar» não reabrir.
   */
  useEffect(() => {
    const telefone = searchParams.get("telefone");
    if (!telefone) return;
    agendarAberturaPorTelefone(telefone);
    navigate({ pathname: "/atendimento", search: "" }, { replace: true });
  }, [searchParams, navigate]);

  /**
   * Empilha um nível no histórico ao abrir conversa no celular: o «voltar» do aparelho
   * remove só essa camada e volta à lista, em vez de sair do app / fechar o WebView.
   */
  useEffect(() => {
    if (!isAtendimentoMobileNav || typeof window === "undefined") {
      prevSelectedRef.current = selectedId;
      mobileHistoryArmedRef.current = false;
      return;
    }

    const prev = prevSelectedRef.current;
    const url = `${window.location.pathname}${window.location.search}`;
    const currentState =
      window.history.state && typeof window.history.state === "object"
        ? window.history.state
        : {};
    const stateMarker = { ...currentState, [WA_ATENDIMENTO_CHAT_HISTORY_KEY]: 1 };

    const stateHasMarker = !!currentState?.[WA_ATENDIMENTO_CHAT_HISTORY_KEY];

    if (selectedId == null) {
      prevSelectedRef.current = selectedId;
      return;
    }

    /*
     * Abriu com um back nosso ainda a caminho (acabou de excluir um contato e tocou noutra
     * conversa): `history.state` ainda é o da entrada que está saindo. Decidir agora reusaria
     * uma entrada prestes a sumir, e o popstate fecharia a conversa recém-aberta. Espera chegar.
     */
    if (prev == null && haVoltarEmVoo()) {
      prevSelectedRef.current = selectedId;
      depoisDoVoltarEmVoo(() => {
        if (useConversaStore.getState().selectedId == null) return;
        const estado =
          window.history.state && typeof window.history.state === "object" ? window.history.state : {};
        if (!estado[WA_ATENDIMENTO_CHAT_HISTORY_KEY]) {
          window.history.pushState({ ...estado, [WA_ATENDIMENTO_CHAT_HISTORY_KEY]: 1 }, "", url);
        }
        mobileHistoryArmedRef.current = true;
      });
      return;
    }

    if (selectedId != null && prev == null && !stateHasMarker) {
      window.history.pushState(stateMarker, "", url);
      mobileHistoryArmedRef.current = true;
    } else if (
      selectedId != null &&
      prev != null &&
      String(prev) !== String(selectedId)
    ) {
      window.history.replaceState(stateMarker, "", url);
      mobileHistoryArmedRef.current = true;
    } else if (
      selectedId != null &&
      prev != null &&
      String(prev) === String(selectedId) &&
      !stateHasMarker
    ) {
      /* Ex.: conversa já aberta no desktop e rotação para mobile — ainda sem camada no histórico. */
      window.history.pushState(stateMarker, "", url);
      mobileHistoryArmedRef.current = true;
    } else if (stateHasMarker) {
      mobileHistoryArmedRef.current = true;
    }

    prevSelectedRef.current = selectedId;
  }, [selectedId, isAtendimentoMobileNav, location.pathname, location.search]);

  useEffect(() => {
    if (!isAtendimentoMobileNav || typeof window === "undefined") return undefined;

    const onPopState = (event) => {
      if (event?.isTrusted === false) return;

      const sid = useConversaStore.getState().selectedId;
      if (sid == null) return;

      const nextHasMarker = !!event?.state?.[WA_ATENDIMENTO_CHAT_HISTORY_KEY];
      /* Back nosso, não do atendente: consumiu a entrada da conversa que foi excluída. Não fecha a
         que ele abriu nesse meio-tempo. As DUAS checagens são precisas: no `window` o Chrome chama
         os ouvintes de popstate na ordem de registro (mesmo os de captura), e o do hook só nasce
         com a 1.ª camada — rodou antes deste → já marcou o evento; depois → o contador ainda vale. */
      if (!nextHasMarker && (event?.__waOverlayIgnorado || haVoltarEmVoo())) return;
      if (nextHasMarker) {
        mobileHistoryArmedRef.current = true;
        return;
      }

      if (!mobileHistoryArmedRef.current) return;

      mobileHistoryArmedRef.current = false;
      prevSelectedRef.current = null;
      /* Só limpa seleção — não altera status/atendimento/responsável. */
      useConversaStore.getState().setSelectedId(null);
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.has("conversa")) {
          url.searchParams.delete("conversa");
          window.history.replaceState(
            window.history.state,
            "",
            `${url.pathname}${url.search}${url.hash}`
          );
        }
      } catch {
        /* ignore */
      }
    };

    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [isAtendimentoMobileNav]);

  useEffect(() => {
    useWhatsappInstancesStore.getState().load();
  }, []);

  return (
    <div className={`atendimento-layout ${selectedId ? "conversation-open" : ""}`}>
      <aside className="atendimento-sidebar">
        <Suspense fallback={<ChatListPanelFallback />}>
          <ChatList />
        </Suspense>
      </aside>

      <main className="atendimento-chat-area">
        {isRoot ? (
          hasSelectedConversa ? (
            <Suspense fallback={<ConversaPanelFallback />}>
              <ConversaView />
            </Suspense>
          ) : isAtendimentoMobileNav ? null : (
            <AtendimentoEmptyState />
          )
        ) : (
          <Outlet />
        )}
      </main>
    </div>
  );
}
