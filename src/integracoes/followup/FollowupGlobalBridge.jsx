import { Suspense, useEffect } from "react";
import { lazyWithRetry as lazy } from "../../runtime/lazyWithRetry";
import { useAuthStore } from "../../auth/authStore";
import { usePermissoesStore } from "../../auth/permissoesStore";
import { canVerFollowup } from "../../auth/permissions";
import { getSocket } from "../../socket/socket";
import { getAvisos } from "../../api/followupService";
import { useFollowupStore } from "./followupStore";

const FollowupAvisos = lazy(() => import("./FollowupAvisos"));

// Boot: o aviso não disputa rede com a lista de conversas.
const ATRASO_BOOT_MS = 4000;
/** Reconexão/volta à aba: no máximo uma consulta por garantia a cada 2 min. */
const GARANTIA_MS = 2 * 60_000;

/**
 * Ponte global do Follow-up Inteligente (montada no MainLayout). Só existe para quem tem o módulo
 * de orçamento: para os demais não há listener, requisição nem DOM.
 */
export default function FollowupGlobalBridge() {
  const user = useAuthStore((s) => s.user);
  usePermissoesStore((s) => s.permissoes);
  const habilitado = canVerFollowup(user);
  const userId = user?.id;
  const companyId = user?.company_id;
  const temAvisos = useFollowupStore((s) => s.avisos.length > 0);

  useEffect(() => {
    if (!habilitado || !userId || !companyId) return undefined;
    const st = useFollowupStore;
    let vivo = true;
    let ultima = 0;
    const carregar = async () => {
      const pedido = Date.now();
      ultima = pedido;
      try {
        const r = await getAvisos();
        if (vivo && Array.isArray(r?.itens)) st.getState().definirAvisos(r.itens, pedido);
      } catch {
        // Backend antigo, módulo desligado ou rede: sem aviso, nada quebra.
      }
    };
    const garantir = () => {
      // Antes da carga do boot (ultima = 0) quem busca é o timer: o 1.º "connect" do
      // handshake não pode antecipar o GET para junto da lista de conversas.
      if (!ultima) return;
      if (Date.now() - ultima >= GARANTIA_MS) void carregar();
    };
    const daEmpresa = (p) => Number(p?.company_id) === Number(companyId);
    const onResposta = (p = {}) => {
      if (!daEmpresa(p) || p.acompanhamento_id == null) return;
      st.getState().adicionarAviso({ ...p, acompanhamento_id: Number(p.acompanhamento_id) });
    };
    const onMudou = (p = {}) => {
      if (daEmpresa(p)) st.getState().bump();
    };
    const onVisivel = () => {
      if (document.visibilityState === "visible") garantir();
    };
    const eventos = [
      ["followup:resposta", onResposta],
      ["followup:mudou", onMudou],
      ["connect", garantir],
    ];
    let socket = null;
    const ligar = () => {
      socket = getSocket();
      if (!socket) return false;
      for (const [ev, fn] of eventos) socket.on(ev, fn);
      return true;
    };
    let tentativas = 0;
    let retry = null;
    if (!ligar()) {
      retry = setInterval(() => {
        tentativas += 1;
        if (ligar() || tentativas > 30) clearInterval(retry);
      }, 1000);
    }
    const boot = setTimeout(carregar, ATRASO_BOOT_MS);
    document.addEventListener("visibilitychange", onVisivel);
    return () => {
      vivo = false;
      clearTimeout(boot);
      clearInterval(retry);
      document.removeEventListener("visibilitychange", onVisivel);
      if (socket) for (const [ev, fn] of eventos) socket.off(ev, fn);
      st.getState().limpar();
    };
  }, [habilitado, userId, companyId]);

  if (!habilitado || !temAvisos) return null;
  return (
    <Suspense fallback={null}>
      <FollowupAvisos />
    </Suspense>
  );
}
