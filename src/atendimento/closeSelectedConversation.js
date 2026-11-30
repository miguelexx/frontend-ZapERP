import { useConversaStore } from "../conversa/conversaStore";
import { WA_ATENDIMENTO_CHAT_HISTORY_KEY } from "./atendimentoMobileHistory";
import { voltarAlemDasCamadas, voltarQuandoAsCamadasAssentarem } from "./useMobileOverlayBack";

function clearConversaQueryParam() {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("conversa")) return;
    url.searchParams.delete("conversa");
    const next = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, "", next);
  } catch {
    /* ignore */
  }
}

/**
 * A conversa saiu da tela sem passar pelo "voltar" (contato excluído): no celular sobra no
 * histórico a entrada que ela empilhou ao abrir, e o voltar seguinte, na lista, caía nela sem
 * fazer nada (29/11/2026). Só consome se, na hora, não houver conversa aberta e a entrada atual
 * ainda for a da conversa. Chamada explícita de propósito: numa limpeza de sessão, um back
 * automático cancelaria o redirecionamento para /login (`voltar()` também recusa sem sessão, para
 * a exclusão que responde no meio desse redirecionamento).
 */
export function consumirEntradaDaConversaFechada() {
  voltarQuandoAsCamadasAssentarem(() => {
    const { selectedId } = useConversaStore.getState();
    if (selectedId != null && selectedId !== "") return false;
    try {
      return Boolean(window.history.state?.[WA_ATENDIMENTO_CHAT_HISTORY_KEY]);
    } catch {
      return false;
    }
  });
}

/**
 * Fecha só a conversa selecionada (UI/estado).
 * Não finaliza, não transfere, não altera status nem responsável.
 */
export function closeSelectedConversation({ preferHistoryBack = false } = {}) {
  const store = useConversaStore.getState();
  if (store.selectedId == null || store.selectedId === "") return false;

  if (
    preferHistoryBack &&
    typeof window !== "undefined" &&
    window.history?.state?.[WA_ATENDIMENTO_CHAT_HISTORY_KEY]
  ) {
    /*
     * Celular: cada camada aberta (emojis, seleção, menu ⋯, busca…) empilha a própria entrada
     * por cima da da conversa (useMobileOverlayBack). Um history.back() puro só fecharia a
     * camada do topo e a seta "Voltar para lista de conversas" pediria dois toques. Aqui volta
     * para antes de TODAS as camadas e da conversa num único history.go; cada camada fecha
     * pelo próprio popstate. Sem camadas é exatamente o history.back() de antes.
     */
    voltarAlemDasCamadas();
    return true;
  }

  store.setSelectedId(null);
  clearConversaQueryParam();
  return true;
}
