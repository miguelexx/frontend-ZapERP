import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { IconCircleCheck, IconToolsKitchen2, IconX } from "@tabler/icons-react";
import { useNotificationStore } from "../notifications/notificationStore";
import { friendlyApiError } from "../utils/friendlyApiError";
import { adiarAlmoco, iniciarAusencia, marcarRetornoVisto } from "../api/disponibilidadeService";
import { useCompanyTimezone } from "../utils/useCompanyTimezone";
import { useDisponibilidadeStore } from "./disponibilidadeStore";
import { formatarHora } from "./disponibilidadeUtils";
import "./smartStatus.css";
import "./disponibilidade.css";

const ADIAR_MIN = 10;

function Cartao({ icone, cor, titulo, texto, onFechar, rotuloFechar, children }) {
  return (
    <section className={`dsp-aviso dsp-cor--${cor}`} role="status" aria-live="polite" aria-label={titulo}>
      <span className="dsp-aviso-icone">{icone}</span>
      <div className="dsp-aviso-corpo">
        <strong>{titulo}</strong>
        <p>{texto}</p>
        <div className="dsp-aviso-acoes">{children}</div>
      </div>
      <button type="button" className="dsp-fechar dsp-fechar--menor" onClick={onFechar} aria-label={rotuloFechar} title={rotuloFechar}>
        <IconX size={15} stroke={1.9} aria-hidden="true" />
      </button>
    </section>
  );
}

function AvisoAlmoco({ aviso }) {
  const fechar = useDisponibilidadeStore((s) => s.fecharAviso);
  const carregar = useDisponibilidadeStore((s) => s.carregar);
  const showToast = useNotificationStore((s) => s.showToast);
  const tz = useCompanyTimezone();
  const [ocupado, setOcupado] = useState(false);

  // Some sozinho quando o horário chega (o próprio início avisa).
  useEffect(() => {
    const agora = Date.now() + useDisponibilidadeStore.getState().offsetMs;
    const ms = new Date(aviso.inicio).getTime() - agora + 5000;
    const t = setTimeout(fechar, Math.min(Math.max(ms, 5000), 60 * 60_000));
    return () => clearTimeout(t);
  }, [aviso, fechar]);

  const agir = async (fn, ok) => {
    if (ocupado) return;
    setOcupado(true);
    try {
      await fn();
      fechar();
      void carregar();
      if (ok) showToast?.({ type: "success", ...ok });
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível concluir", message: friendlyApiError(e) });
      // Já iniciado/adiado em outro lugar: o lembrete não vale mais.
      if (e?.response?.status === 409) {
        fechar();
        void carregar();
      }
    } finally {
      setOcupado(false);
    }
  };
  const min = aviso.minutos;
  return (
    <Cartao
      icone={<IconToolsKitchen2 size={20} stroke={1.7} aria-hidden="true" />}
      cor="laranja"
      titulo={`Seu horário de almoço começará em ${min === 1 ? "1 minuto" : `${min} minutos`}.`}
      texto={aviso.automatico ? `Início automático às ${formatarHora(aviso.inicio, tz)}.` : `Programado para ${formatarHora(aviso.inicio, tz)}. O início é manual.`}
      onFechar={fechar}
      rotuloFechar="Dispensar lembrete"
    >
      <button type="button" className="dsp-btn dsp-btn--pequeno dsp-btn--primario" disabled={ocupado} onClick={() => agir(() => iniciarAusencia({ tipo: "almoco" }), { title: "Almoço iniciado", message: "Bom almoço!" })}>
        Iniciar agora
      </button>
      {aviso.automatico ? (
        <button type="button" className="dsp-btn dsp-btn--pequeno" disabled={ocupado} onClick={() => agir(() => adiarAlmoco(ADIAR_MIN), { title: "Almoço adiado", message: `Começa ${ADIAR_MIN} minutos depois. O horário de volta continua o mesmo.` })}>
          Adiar {ADIAR_MIN} min
        </button>
      ) : null}
      <button type="button" className="dsp-btn dsp-btn--pequeno dsp-btn--fantasma" disabled={ocupado} onClick={fechar}>
        {aviso.automatico ? "Manter horário" : "Agora não"}
      </button>
    </Cartao>
  );
}

function CartaoRetorno({ retorno }) {
  const fecharRetorno = useDisponibilidadeStore((s) => s.fecharRetorno);
  const abrirPendentes = useDisponibilidadeStore((s) => s.abrirPendentes);
  const n = retorno.clientes_aguardando;
  const fechar = () => {
    fecharRetorno(retorno.sessao.id);
    // Se a gravação falhar, o aviso reaparece na próxima abertura — inofensivo.
    marcarRetornoVisto(retorno.sessao.id).catch(() => {});
  };
  return (
    <Cartao
      icone={<IconCircleCheck size={20} stroke={1.7} aria-hidden="true" />}
      cor="verde"
      titulo="Bem-vindo de volta!"
      texto={
        n === 0
          ? "Nenhum cliente está aguardando seu retorno."
          : n === 1
            ? "Durante sua ausência, 1 cliente enviou mensagem e está aguardando seu retorno."
            : `Durante sua ausência, ${n} clientes enviaram mensagens e estão aguardando seu retorno.`
      }
      onFechar={fechar}
      rotuloFechar="Fechar aviso de retorno"
    >
      {n > 0 ? (
        <button type="button" className="dsp-btn dsp-btn--pequeno dsp-btn--primario" onClick={() => { fechar(); abrirPendentes(); }}>
          Visualizar atendimentos pendentes
        </button>
      ) : (
        <button type="button" className="dsp-btn dsp-btn--pequeno" onClick={fechar}>Entendi</button>
      )}
    </Cartao>
  );
}

/** Cartões no canto da tela: nunca bloqueiam o trabalho e um por vez por assunto. */
export default function AvisoFlutuante({ aviso, retorno }) {
  return createPortal(
    <div className="dsp-avisos">
      {retorno ? <CartaoRetorno retorno={retorno} /> : null}
      {aviso?.tipo === "almoco_proximo" ? <AvisoAlmoco aviso={aviso} /> : null}
    </div>,
    document.body
  );
}
