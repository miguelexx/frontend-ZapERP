import { create } from "zustand";

/**
 * Estado global mínimo do Follow-up: o "tick" que a aba usa para recarregar e os avisos de resposta
 * ainda não vistos. Alimentado pela FollowupGlobalBridge (listeners de socket só em ponte global).
 */
export const useFollowupStore = create((set) => ({
  tick: 0,
  avisos: [],
  bump: () => set((s) => ({ tick: s.tick + 1 })),
  /**
   * Lista do servidor (vendedor dono), pedida em `desde`. Ficam os avisos que ela não tem como conhecer:
   * o de quem só atende a conversa (existe apenas no tempo real) e o que chegou enquanto ela vinha.
   */
  definirAvisos: (lista, desde = Infinity) =>
    set((s) => ({
      avisos: [
        ...s.avisos.filter((a) => (a.destinatario === "atendente" || a.recebido_em >= desde) && !lista.some((x) => x.acompanhamento_id === a.acompanhamento_id)),
        ...lista,
      ].slice(0, 20),
    })),
  adicionarAviso: (a) =>
    set((s) => ({ avisos: [{ ...a, recebido_em: Date.now() }, ...s.avisos.filter((x) => x.acompanhamento_id !== a.acompanhamento_id)].slice(0, 20) })),
  removerAvisos: (ids) => set((s) => ({ avisos: s.avisos.filter((a) => !ids.includes(a.acompanhamento_id)) })),
  limpar: () => set({ avisos: [] }),
}));
