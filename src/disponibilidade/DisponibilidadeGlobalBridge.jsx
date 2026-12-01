import { Suspense, useEffect } from "react";
import { lazyWithRetry as lazy } from "../runtime/lazyWithRetry";
import { useAuthStore } from "../auth/authStore";
import { getSocket } from "../socket/socket";
import { useNotificationStore } from "../notifications/notificationStore";
import { getCompanyTimezone } from "../utils/companyTimezone";
import { ehMensagemRespostaAusencia } from "../utils/respostaAusencia";
import { ultimaCargaEm, useDisponibilidadeStore } from "./disponibilidadeStore";
import { formatarRetorno } from "./disponibilidadeUtils";

const MinhaDisponibilidadeModal = lazy(() => import("./MinhaDisponibilidadeModal"));
const PendentesModal = lazy(() => import("./PendentesModal"));
const AvisoFlutuante = lazy(() => import("./AvisoFlutuante"));

// Boot: o resumo não disputa rede com a lista de conversas.
const ATRASO_BOOT_MS = 2500;
const DEBOUNCE_MS = 500;
const FOLGA_AGENDADOR_MS = 40_000;
/** Rajada de clientes escrevendo durante a ausência: no máximo um resumo a cada 12 s. */
const INTERVALO_CLIENTES_MS = 12_000;
/** Recargas "por garantia" (voltou à aba, reconectou): ligado 30 s, desligado 10 min. */
const GARANTIA_LIGADO_MS = 30_000;
const GARANTIA_DESLIGADO_MS = 10 * 60_000;
/** Depois destes eventos o lembrete de almoço perdeu o sentido. */
const ENCERRAM_LEMBRETE = new Set(["iniciada", "almoco_adiado", "config"]);

/** Avisos que pedem decisão viram cartão com botões; os demais, toast padrão do sistema. */
function tratarAviso(p) {
  const tz = getCompanyTimezone();
  const toast = (t) => useNotificationStore.getState().showToast(t);
  const ate = p.retorno_previsto ? ` Retorno previsto: ${formatarRetorno(p.retorno_previsto, tz)}.` : "";
  if (p.tipo === "almoco_proximo") {
    useDisponibilidadeStore.getState().mostrarAviso({ ...p, recebidoEm: Date.now() });
  } else if (p.tipo === "almoco_iniciado") {
    toast({ type: "info", title: "Seu horário de almoço começou", message: `Bom almoço!${ate}` });
  } else if (p.tipo === "retorno_proximo") {
    toast({
      type: "info",
      title: p.minutos === 1 ? "Você retorna em 1 minuto" : `Você retorna em ${p.minutos} minutos`,
      message: "Precisa de mais tempo? Prorrogue em Minha disponibilidade.",
      actionLabel: "Abrir",
      onAction: () => useDisponibilidadeStore.getState().abrirModal(),
    });
  } else if (p.tipo === "sem_cobertura") {
    toast({
      type: "warning",
      title: `${p.departamento}: nenhum atendente disponível`,
      message: p.atendentes === 1 ? "O único atendente do setor está ausente." : `Os ${p.atendentes} atendentes do setor estão ausentes.`,
    });
  }
}

/**
 * Ponte global do Smart Status (montada no MainLayout, como as do Ranking e do HelpDesk).
 * Listeners de socket ficam aqui por convenção — nunca no botão nem nos cards.
 */
export default function DisponibilidadeGlobalBridge() {
  const user = useAuthStore((s) => s.user);
  const modalAberto = useDisponibilidadeStore((s) => s.modalAberto);
  const pendentesAberto = useDisponibilidadeStore((s) => s.pendentesAberto);
  const aviso = useDisponibilidadeStore((s) => s.aviso);
  const resumo = useDisponibilidadeStore((s) => s.resumo);
  const retornoFechado = useDisponibilidadeStore((s) => s.retornoFechado);
  const userId = user?.id;
  const companyId = user?.company_id;

  useEffect(() => {
    if (!userId || !companyId) return undefined;
    const st = useDisponibilidadeStore;
    let timer = null;
    let timerEm = 0;
    // O pedido mais cedo vence: um "daqui a 12 s" nunca atrasa um "agora".
    const recarregar = (ms = DEBOUNCE_MS) => {
      const em = Date.now() + ms;
      if (timer && timerEm <= em && timerEm > Date.now()) return;
      clearTimeout(timer);
      timerEm = em;
      timer = setTimeout(() => {
        timer = null;
        void st.getState().carregar();
      }, ms);
    };
    const recarregarPorGarantia = (ms) => {
      const { resumo } = st.getState();
      if (!resumo) return;
      const minimo = resumo.ativo ? GARANTIA_LIGADO_MS : GARANTIA_DESLIGADO_MS;
      if (Date.now() - ultimaCargaEm >= minimo) recarregar(ms);
    };
    const daEmpresa = (p) => p?.company_id == null || Number(p.company_id) === Number(companyId);

    const onMinha = (p = {}) => {
      if (!daEmpresa(p)) return;
      // Mensagem de cliente durante a ausência só mexe nas pendências: não recarrega o formulário.
      if (p.motivo === "cliente_aguardando") {
        recarregar(Math.max(DEBOUNCE_MS, ultimaCargaEm + INTERVALO_CLIENTES_MS - Date.now()));
        return;
      }
      if (ENCERRAM_LEMBRETE.has(p.motivo)) st.getState().fecharAviso();
      st.getState().bumpMinha();
      recarregar();
      if (p.motivo === "iniciada" && p.origem === "gestor") {
        useNotificationStore.getState().showToast({ type: "info", title: "Um gestor alterou seu status", message: "Você está em ausência. Para voltar, abra Minha disponibilidade.", actionLabel: "Abrir", onAction: () => st.getState().abrirModal() });
      } else if (p.motivo === "encerrada" && p.motivo_fim === "retorno_automatico") {
        useNotificationStore.getState().showToast({ type: "success", title: "Você está disponível novamente", message: "Sua ausência terminou no horário previsto." });
      } else if (p.motivo === "encerrada" && p.motivo_fim === "encerrada_gestor") {
        useNotificationStore.getState().showToast({ type: "info", title: "Sua ausência foi finalizada", message: "Um gestor encerrou sua ausência." });
      } else if (p.motivo === "prorrogada" && !st.getState().modalAberto) {
        useNotificationStore.getState().showToast({ type: "info", title: "Ausência prorrogada", message: "O novo horário de retorno está em Minha disponibilidade." });
      }
    };
    const onEquipe = (p = {}) => {
      if (!daEmpresa(p)) return;
      st.getState().bumpEquipe();
      // Regras da empresa mudaram (ligou/desligou): o botão de todos precisa saber.
      if (p.motivo === "config" && p.usuario_id == null) {
        st.getState().bumpMinha();
        if (p.ativo === false) st.getState().fecharAviso();
        recarregar(DEBOUNCE_MS + Math.random() * 2000);
      }
    };
    const onAviso = (p = {}) => {
      if (daEmpresa(p)) tratarAviso(p);
    };
    // Respondi (ou encerraram/transferiram) uma conversa pendente: some da lista.
    const pendente = (id) => id != null && st.getState().pendentesIds.has(String(id));
    const onMensagem = (m = {}) => {
      const saida = m.direcao === "out" || m.fromMe === true;
      if (saida && pendente(m.conversa_id) && !ehMensagemRespostaAusencia(m)) recarregar(1500);
    };
    const onConversa = (p = {}) => {
      if (pendente(p.conversa_id ?? p.id)) recarregar(1500);
    };
    const onConnect = () => recarregarPorGarantia(800);
    const onVisivel = () => {
      // Voltou para a aba: o celular/notebook pode ter perdido eventos dormindo.
      if (document.visibilityState === "visible") recarregarPorGarantia(800);
    };

    const boot = setTimeout(() => void st.getState().carregar(), ATRASO_BOOT_MS);
    const eventos = [
      ["disponibilidade:minha", onMinha],
      ["disponibilidade:equipe", onEquipe],
      ["disponibilidade:aviso", onAviso],
      ["nova_mensagem", onMensagem],
      ["conversa_encerrada", onConversa],
      ["conversa_transferida", onConversa],
      ["connect", onConnect],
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
    document.addEventListener("visibilitychange", onVisivel);

    return () => {
      clearTimeout(boot);
      clearTimeout(timer);
      clearInterval(retry);
      document.removeEventListener("visibilitychange", onVisivel);
      if (socket) for (const [ev, fn] of eventos) socket.off(ev, fn);
      st.getState().limpar();
    };
  }, [userId, companyId]);

  // Rede de segurança: passou do retorno e nenhum evento chegou (socket caído) → confere.
  const retornoPrevisto = resumo?.sessao?.retorno_previsto;
  useEffect(() => {
    if (!retornoPrevisto) return undefined;
    const falta = new Date(retornoPrevisto).getTime() - (Date.now() + useDisponibilidadeStore.getState().offsetMs) + FOLGA_AGENDADOR_MS;
    if (!(falta > 0) || falta > 24 * 3600_000) return undefined;
    const t = setTimeout(() => void useDisponibilidadeStore.getState().carregar(), falta);
    return () => clearTimeout(t);
  }, [retornoPrevisto]);

  if (!resumo?.ativo && !modalAberto) return null;
  const retorno = resumo?.retorno && resumo.retorno.sessao?.id !== retornoFechado ? resumo.retorno : null;

  return (
    <Suspense fallback={null}>
      {modalAberto ? <MinhaDisponibilidadeModal onClose={() => useDisponibilidadeStore.getState().fecharModal()} /> : null}
      {pendentesAberto ? <PendentesModal onClose={() => useDisponibilidadeStore.getState().fecharPendentes()} /> : null}
      {(aviso || retorno) && !modalAberto && !pendentesAberto ? <AvisoFlutuante aviso={aviso} retorno={retorno} /> : null}
    </Suspense>
  );
}
