import { useCallback, useEffect, useRef, useState } from "react";
import { friendlyErrorMessage } from "../../utils/friendlyApiError";
import {
  addGrupoParticipante,
  approveGrupoSolicitacao,
  demoteGrupoAdmin,
  getGrupoInvite,
  getGrupoWhatsapp,
  leaveGrupoWhatsapp,
  listGrupoSolicitacoes,
  promoteGrupoAdmin,
  rejectGrupoSolicitacao,
  removeGrupoParticipante,
  revokeGrupoInvite,
  sendGrupoInvite,
  updateGrupoSetting,
  removeGrupoFoto,
  setGrupoFoto,
  updateGrupoWhatsapp,
  enfileirarParticipantesGrupo,
  listarFilaGrupo,
  cancelarFilaGrupo,
  convidarParticipantesGrupo,
} from "../groupWhatsappService";

export function useGroupWhatsapp({ open, conversaId, showToast }) {
  const [grupo, setGrupo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [invite, setInvite] = useState(null);
  const [apps, setApps] = useState([]);

  const loadSeqRef = useRef(0);
  const load = useCallback(async (resync = false) => {
    if (!conversaId) return;
    // Guard de corrida: resposta de um grupo anterior não pode sobrescrever o atual.
    const reqId = ++loadSeqRef.current;
    setLoading(true);
    try {
      const data = await getGrupoWhatsapp(conversaId, { resync });
      if (reqId !== loadSeqRef.current) return;
      setGrupo(data || null);
    } catch (e) {
      if (reqId !== loadSeqRef.current) return;
      setGrupo(null);
      // Nunca "Network Error"/texto de banco no aviso (29/11/2026).
      showToast?.({ type: "error", title: "Grupo", message: friendlyErrorMessage(e, "Não foi possível carregar os dados do grupo.") });
    } finally {
      if (reqId === loadSeqRef.current) setLoading(false);
    }
  }, [conversaId, showToast]);

  useEffect(() => {
    if (!open || !conversaId) {
      setGrupo(null);
      setInvite(null);
      setApps([]);
      return;
    }
    load(true);
  }, [open, conversaId, load]);

  const run = useCallback(async (key, fn, successMsg) => {
    if (busy) return null;
    setBusy(key);
    try {
      const data = await fn();
      if (successMsg) showToast?.({ type: "success", title: "Grupo", message: successMsg });
      await load(true);
      return data;
    } catch (e) {
      showToast?.({ type: "error", title: "Grupo", message: friendlyErrorMessage(e, "Não foi possível concluir a ação.") });
      return null;
    } finally {
      setBusy("");
    }
  }, [busy, load, showToast]);

  return {
    grupo,
    loading,
    busy,
    invite,
    apps,
    reload: load,
    updateInfo: (body) => run("info", () => updateGrupoWhatsapp(conversaId, body), "Dados do grupo atualizados."),
    updateSetting: (setting, policy) => run("set", () => updateGrupoSetting(conversaId, setting, policy), "Configuração atualizada."),
    leave: () => run("leave", () => leaveGrupoWhatsapp(conversaId), "Você saiu do grupo."),
    addParticipant: (telefone) => run("add", () => addGrupoParticipante(conversaId, telefone), "Participante adicionado."),
    removeParticipant: (telefone) => run("rm", () => removeGrupoParticipante(conversaId, telefone), "Participante removido."),
    promote: (telefone) => run("pro", () => promoteGrupoAdmin(conversaId, telefone), "Agora é admin."),
    demote: (telefone) => run("dem", () => demoteGrupoAdmin(conversaId, telefone), "Admin removido."),
    loadInvite: async () => {
      try {
        const data = await getGrupoInvite(conversaId);
        setInvite(data);
        return data;
      } catch (e) {
        showToast?.({ type: "error", title: "Convite", message: friendlyErrorMessage(e, "Não foi possível obter o link de convite.") });
        return null;
      }
    },
    revokeInvite: () => run("inv", async () => {
      const data = await revokeGrupoInvite(conversaId);
      // Re-busca o link NOVO em vez de esconder a caixa de convite (antes sumia e
      // obrigava o usuário a clicar "Link do grupo" de novo).
      try {
        const fresh = await getGrupoInvite(conversaId);
        setInvite(fresh);
      } catch {
        setInvite(null);
      }
      return data;
    }, "Link de convite redefinido."),
    sendInvite: (telefone) => run("sendInv", () => sendGrupoInvite(conversaId, telefone), "Convite enviado."),
    loadApps: async () => {
      try {
        const data = await listGrupoSolicitacoes(conversaId);
        setApps(Array.isArray(data?.applications) ? data.applications : []);
        return data;
      } catch {
        setApps([]);
        return null;
      }
    },
    approveApp: (application) => run("app", () => approveGrupoSolicitacao(conversaId, application), "Solicitação aprovada."),
    rejectApp: (application) => run("app", () => rejectGrupoSolicitacao(conversaId, application), "Solicitação recusada."),
    setPhoto: (media, mimeType) => run("pic", () => setGrupoFoto(conversaId, media, mimeType), "Foto do grupo atualizada."),
    removePhoto: () => run("pic", () => removeGrupoFoto(conversaId), "Foto do grupo removida."),
    // Adição em massa (fila protegida): não usa run() para evitar recarregar o grupo inteiro.
    addMany: async (phones) => {
      try {
        const data = await enfileirarParticipantesGrupo(conversaId, phones);
        return data;
      } catch (e) {
        showToast?.({ type: "error", title: "Grupo", message: friendlyErrorMessage(e, "Não foi possível enfileirar.") });
        return null;
      }
    },
    loadFila: async () => {
      try { const d = await listarFilaGrupo(conversaId); return Array.isArray(d?.operacoes) ? d.operacoes : []; }
      catch { return []; }
    },
    /**
     * Convida quem o WhatsApp recusou adicionar direto. Medido no canal: mesmo com o endereço
     * certo e sendo admin do grupo, a resposta vem com o contato em `failed` — é a privacidade
     * dele ("quem pode me adicionar a grupos"). O link de convite é o caminho que funciona.
     */
    invite: async (phones = []) => {
      try {
        const d = await convidarParticipantesGrupo(conversaId, phones);
        const enviados = Number(d?.enviados) || 0;
        const total = Number(d?.total) || phones.length;
        showToast?.({
          type: enviados > 0 ? "success" : "error",
          title: "Convite do grupo",
          message: enviados > 0
            ? `Convite enviado para ${enviados} de ${total}. Quem entra é a pessoa, pelo link.`
            : (d?.resultados?.[0]?.erro || "Não foi possível enviar o convite."),
        });
        return d;
      } catch (e) {
        showToast?.({ type: "error", title: "Convite do grupo", message: friendlyErrorMessage(e, "Não foi possível enviar o convite.") });
        return null;
      }
    },
    cancelFila: async (opId) => {
      try { await cancelarFilaGrupo(conversaId, opId); showToast?.({ type: "success", title: "Grupo", message: "Adição cancelada." }); return true; }
      catch (e) { showToast?.({ type: "error", title: "Grupo", message: friendlyErrorMessage(e, "Não foi possível cancelar a adição.") }); return false; }
    },
  };
}
