import { create } from "zustand";
import { getResumo } from "../api/disponibilidadeService";

/**
 * Estado global mínimo do Smart Status: o resumo do próprio atendente (ativo? ausência? retorno
 * não visto? clientes pendentes?), as janelas abertas e "ticks" que telas usam para recarregar.
 * Alimentado pela DisponibilidadeGlobalBridge.
 */

let emVoo = null;
let pedirDeNovo = false;
/** Muda a cada logout/troca de usuário: resposta de uma sessão anterior é descartada. */
let geracao = 0;
/** Quando a última resposta chegou (ms) — quem quer recarregar por "garantia" consulta antes. */
export let ultimaCargaEm = 0;

export const useDisponibilidadeStore = create((set, get) => ({
  resumo: null,
  /** relógio do servidor − relógio local (ms): contagem regressiva não depende do PC. */
  offsetMs: 0,
  /** Set<string> de conversa_id aguardando o retorno deste atendente. */
  pendentesIds: new Set(),
  minhaTick: 0,
  equipeTick: 0,
  modalAberto: false,
  pendentesAberto: false,
  aviso: null,
  /** id da sessão cujo "Bem-vindo de volta" já foi fechado nesta aba. */
  retornoFechado: null,

  /** Recarrega o resumo. Chamadas simultâneas viram uma (e mais uma no fim, se pedida no meio). */
  carregar: async () => {
    if (emVoo) {
      pedirDeNovo = true;
      return emVoo;
    }
    const minha = geracao;
    emVoo = (async () => {
      try {
        const resumo = await getResumo();
        if (minha !== geracao) return;
        ultimaCargaEm = Date.now();
        const srv = new Date(resumo?.agora || "").getTime();
        const ids = new Set((resumo?.pendentes || []).map((p) => String(p.conversa_id)));
        const antes = get().pendentesIds;
        const iguais = ids.size === antes.size && [...ids].every((id) => antes.has(id));
        set({
          resumo: resumo && typeof resumo === "object" ? resumo : { ativo: false },
          ...(Number.isFinite(srv) ? { offsetMs: srv - Date.now() } : {}),
          ...(iguais ? {} : { pendentesIds: ids }),
        });
      } catch {
        // Acessório: falha (ou backend ainda sem a rota) nunca afeta o atendimento. Mantém o
        // último estado conhecido; sem nenhum, fica invisível.
        ultimaCargaEm = Date.now();
        if (minha === geracao && !get().resumo) set({ resumo: { ativo: false } });
      } finally {
        if (minha === geracao) emVoo = null;
        if (minha === geracao && pedirDeNovo) {
          pedirDeNovo = false;
          void get().carregar();
        }
      }
    })();
    return emVoo;
  },

  limpar: () => {
    geracao += 1;
    emVoo = null;
    pedirDeNovo = false;
    ultimaCargaEm = 0;
    set({ resumo: null, pendentesIds: new Set(), modalAberto: false, pendentesAberto: false, aviso: null, retornoFechado: null });
  },
  bumpMinha: () => set((s) => ({ minhaTick: s.minhaTick + 1 })),
  bumpEquipe: () => set((s) => ({ equipeTick: s.equipeTick + 1 })),
  abrirModal: () => set({ modalAberto: true }),
  fecharModal: () => set({ modalAberto: false }),
  abrirPendentes: () => set({ pendentesAberto: true }),
  fecharPendentes: () => set({ pendentesAberto: false }),
  mostrarAviso: (aviso) => set({ aviso }),
  fecharAviso: () => set({ aviso: null }),
  fecharRetorno: (id) => set({ retornoFechado: id }),
}));
