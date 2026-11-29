import { useCallback, useMemo, useState } from "react";
import {
  isClosedAttendance,
  isModoSimplesAguardandoAtendente,
} from "../../utils/conversaUtils";
import { canAssumir, canReabrir } from "../../auth/permissions";
import { viewerPodePuxarConversaNovamente } from "../utils/conversaAccessHelpers";
import { marcarLidaModoSimplesChat } from "../conversaService";
import { carregarMensagensAntigasContato } from "../../chats/chatService";
import { useConversaStore } from "../conversaStore";
import { useChatStore } from "../../chats/chatsStore";
// A3-02: toast de erro nunca mostra o texto cru do axios ("Network Error", "timeout of …").
import { friendlyErrorMessage } from "../../utils/friendlyApiError";

/**
 * "3 mensagens importadas, 1 atualizada e 2 carregadas na conversa." — só as partes > 0, plural
 * de verdade (antes: "3 mensagem(ns) importada(s), 0 atualizada(s)..."). 27/11/2026.
 */
function resumoHistoricoCarregado({ importadas, atualizadas, carregadas }) {
  const partes = [
    [importadas, "importada", "importadas"],
    [atualizadas, "atualizada", "atualizadas"],
    [carregadas, "carregada na conversa", "carregadas na conversa"],
  ]
    .filter(([n]) => n > 0)
    .map(([n, sing, plur], i) => {
      const nome = i === 0 ? (n === 1 ? "mensagem " : "mensagens ") : "";
      return `${n} ${nome}${n === 1 ? sing : plur}`;
    });
  if (!partes.length) return "";
  const texto = partes.length === 1 ? partes[0] : `${partes.slice(0, -1).join(", ")} e ${partes[partes.length - 1]}`;
  return `${texto}.`;
}

export function useConversationThreadActions({
  conversa,
  conversaId,
  isGroup,
  user,
  modoSimplesAtivo,
  conversaModoSimplesUi,
  isLidValue,
  assumirConversa,
  reabrirConversa,
  refresh,
  showToast,
}) {
  const showAssumeEmptyCta = useMemo(() => {
    if (modoSimplesAtivo) return false;
    if (isGroup) return false;
    if (!conversa?.id || conversa?.mensagens_bloqueadas) return false;
    if (conversa?.exibir_cta_assumir_sem_mensagens !== true) return false;
    if (!canAssumir(user)) return false;
    // Qualquer status encerrado (fechada/encerrada/finalizada/finalizado) esconde a CTA —
    // conversa finalizada só volta por "Reabrir" ou nova mensagem do cliente.
    if (isClosedAttendance(conversa)) return false;
    const atendenteId = conversa?.atendente_id ?? null;
    const hasAtendente = atendenteId !== null && atendenteId !== "";
    if (hasAtendente) return false;
    const userRole = String(user?.role || user?.perfil || "").toLowerCase();
    const isPrivileged = userRole === "admin" || userRole === "supervisor";
    const convDepId = conversa?.departamento_id ?? null;
    const userDepIds = Array.isArray(user?.departamento_ids)
      ? user.departamento_ids.map((id) => Number(id))
      : user?.departamento_id != null
        ? [Number(user.departamento_id)]
        : [];
    const mesmaSetorOuSemRestricao =
      isPrivileged ||
      convDepId == null ||
      (userDepIds.length > 0 && userDepIds.includes(Number(convDepId)));
    return mesmaSetorOuSemRestricao;
  }, [modoSimplesAtivo, conversa, user, isGroup]);

  const showMarcarLidaModoSimplesBar = useMemo(() => {
    if (!modoSimplesAtivo) return false;
    if (!conversaId || isClosedAttendance(conversaModoSimplesUi)) return false;
    return isModoSimplesAguardandoAtendente(conversaModoSimplesUi, user);
  }, [modoSimplesAtivo, conversaId, conversaModoSimplesUi, user]);

  const [marcarLidaModoSimplesBusy, setMarcarLidaModoSimplesBusy] = useState(false);

  const handleMarcarLidaModoSimples = useCallback(async () => {
    if (!conversa?.id || marcarLidaModoSimplesBusy) return;
    setMarcarLidaModoSimplesBusy(true);
    try {
      const data = await marcarLidaModoSimplesChat(conversa.id);
      const patch = {
        modo_simples_aguardando: null,
        lida: true,
        unread_count: 0,
        tem_novas_mensagens: false,
        tem_novas_mensagens_em_atendimento: false,
        atendimento_modo_simples: true,
        ...(data?.conversa && typeof data.conversa === "object" ? data.conversa : {}),
      };
      useConversaStore.getState().patchConversa(patch);
      useChatStore.getState().setUnread(conversa.id, 0);
      useChatStore.getState().updateChat({ id: conversa.id, ...patch });
      useChatStore.getState().requestChatListResync?.();
      showToast({
        type: "success",
        title: data?.already_cleared ? "Já estava marcada como lida" : "Marcada como lida",
        message: data?.already_cleared
          ? "Conversa fora da fila Aguardando atendente."
          : "Conversa removida da fila Aguardando atendente.",
      });
    } catch (e) {
      console.error("Erro ao marcar como lida (modo simples):", e);
      showToast({
        type: "error",
        title: "Não foi possível marcar como lida",
        message: friendlyErrorMessage(e, "Tente novamente."),
      });
    } finally {
      setMarcarLidaModoSimplesBusy(false);
    }
  }, [conversa?.id, marcarLidaModoSimplesBusy, showToast]);

  const [assumeEmptyBusy, setAssumeEmptyBusy] = useState(false);
  const [reopenClosedBusy, setReopenClosedBusy] = useState(false);
  const [oldContactSyncBusy, setOldContactSyncBusy] = useState(false);
  const [puxarNovamenteBusy, setPuxarNovamenteBusy] = useState(false);

  /**
   * Mostra o botão "Puxar conversa novamente" no card de bloqueio (o atendente que
   * transferiu vê a conversa bloqueada) — e também para supervisor/admin.
   */
  const showPuxarNovamenteCta = useMemo(
    () => viewerPodePuxarConversaNovamente(conversa, user),
    [conversa, user]
  );

  const handlePuxarNovamente = useCallback(async () => {
    if (!conversaId || puxarNovamenteBusy) return;
    setPuxarNovamenteBusy(true);
    try {
      await useConversaStore.getState().puxarConversaNovamente(conversaId);
      showToast({
        type: "success",
        title: "Você voltou a atender",
        message: "Agora você atende esta conversa junto com o atendente atual.",
      });
    } catch (e) {
      showToast({
        type: "error",
        title: "Não foi possível puxar a conversa",
        message: friendlyErrorMessage(e, "Tente novamente."),
      });
    } finally {
      setPuxarNovamenteBusy(false);
    }
  }, [conversaId, puxarNovamenteBusy, showToast]);

  const showReopenClosedCta = useMemo(() => {
    if (modoSimplesAtivo) return false;
    if (isGroup) return false;
    if (!conversa?.id) return false;
    if (!canReabrir(user)) return false;
    return isClosedAttendance(conversa);
  }, [modoSimplesAtivo, conversa, user, isGroup]);

  const contactDisplayPhone = useMemo(() => {
    const candidates = [
      conversa?.telefone_exibivel,
      conversa?.cliente_telefone,
      conversa?.cliente?.telefone,
      conversa?.clientes?.telefone,
      isLidValue(conversa?.telefone) ? "" : conversa?.telefone,
    ];
    for (const raw of candidates) {
      const phone = String(raw || "").trim();
      if (phone && !isLidValue(phone)) return phone;
    }
    return "";
  }, [conversa, isLidValue]);

  const showContactOldSyncCta = useMemo(() => {
    if (!conversa?.id || conversa?.mensagens_bloqueadas) return false;
    // Grupo busca histórico pelo JID @g.us (não tem telefone); o backend resolve o chatId.
    if (isGroup) return true;
    return Boolean(contactDisplayPhone);
  }, [conversa, isGroup, contactDisplayPhone]);

  const showLidPhoneMissingHint = useMemo(() => {
    if (isGroup || !conversa?.id || conversa?.mensagens_bloqueadas) return false;
    if (contactDisplayPhone) return false;
    return isLidValue(conversa?.telefone);
  }, [conversa, isGroup, contactDisplayPhone, isLidValue]);

  const handleAssumeEmpty = useCallback(async () => {
    if (!conversaId || assumeEmptyBusy) return;
    setAssumeEmptyBusy(true);
    try {
      await assumirConversa(conversaId);
      if ((useConversaStore.getState().mensagens || []).length === 0) {
        await refresh({ silent: true });
      }
    } catch (e) {
      showToast({
        type: "error",
        title: "Não foi possível assumir a conversa",
        message: friendlyErrorMessage(e, "Tente novamente."),
      });
    } finally {
      setAssumeEmptyBusy(false);
    }
  }, [conversaId, assumeEmptyBusy, assumirConversa, refresh, showToast]);

  const handleReopenClosed = useCallback(async () => {
    if (!conversaId || reopenClosedBusy) return;
    setReopenClosedBusy(true);
    try {
      await reabrirConversa(conversaId);
      await refresh({ silent: true });
      showToast({
        type: "success",
        title: "Atendimento reaberto",
        message: "Você já está em atendimento nesta conversa.",
      });
    } catch (e) {
      showToast({
        type: "error",
        title: "Não foi possível reabrir a conversa",
        message: friendlyErrorMessage(e, "Tente novamente."),
      });
    } finally {
      setReopenClosedBusy(false);
    }
  }, [conversaId, reopenClosedBusy, reabrirConversa, refresh, showToast]);

  const handleCarregarMensagensAntigasContato = useCallback(async () => {
    if (!conversaId || oldContactSyncBusy || useConversaStore.getState().loadingMore) return;
    setOldContactSyncBusy(true);
    try {
      const res = await carregarMensagensAntigasContato(conversaId);
      await refresh({ silent: true });
      const loadResult = await useConversaStore.getState().loadAllMessages?.();
      if (loadResult && loadResult.ok === false && !loadResult.aborted) {
        throw loadResult.error || new Error("Não foi possível carregar todas as mensagens salvas.");
      }
      const importadas = Number(res?.mensagens_importadas || 0);
      const atualizadas = Number(res?.mensagens_atualizadas || 0);
      const alteradas = importadas + atualizadas;
      const carregadas = Number(loadResult?.messagesAdded || 0);
      showToast({
        type: (alteradas + carregadas) > 0 ? "success" : "info",
        title: (alteradas + carregadas) > 0 ? "Histórico carregado" : "Sem mensagens antigas",
        message: alteradas > 0 || carregadas > 0
          ? resumoHistoricoCarregado({ importadas, atualizadas, carregadas })
          : (res?.message || "Nenhuma mensagem antiga encontrada para este contato."),
      });
    } catch (e) {
      showToast({
        type: "error",
        title: "Não foi possível carregar o histórico",
        message: friendlyErrorMessage(e, "Tente novamente."),
      });
    } finally {
      setOldContactSyncBusy(false);
    }
  }, [conversaId, oldContactSyncBusy, refresh, showToast]);

  return {
    showAssumeEmptyCta,
    showMarcarLidaModoSimplesBar,
    marcarLidaModoSimplesBusy,
    handleMarcarLidaModoSimples,
    assumeEmptyBusy,
    reopenClosedBusy,
    oldContactSyncBusy,
    showReopenClosedCta,
    showContactOldSyncCta,
    showLidPhoneMissingHint,
    showPuxarNovamenteCta,
    puxarNovamenteBusy,
    handleAssumeEmpty,
    handleReopenClosed,
    handlePuxarNovamente,
    handleCarregarMensagensAntigasContato,
  };
}
