import { useCallback, useEffect, useRef, useState } from "react";
import { IconArrowLeft, IconChevronRight, IconFileText, IconMessage, IconPhoto, IconLink } from "@tabler/icons-react";
import { getMensagensCandidatas, getPendentes, vincularEnvio } from "../../api/followupService";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { useCompanyTimezone } from "../../utils/useCompanyTimezone";
import { formatMoeda } from "../integracoesFormat";
import { formatarQuando } from "./followupFormat";
import FollowupDialog from "./FollowupDialog";

const ehCancelado = (e) => e?.code === "ERR_CANCELED" || e?.name === "CanceledError" || e?.name === "AbortError";
const ARQUIVO = new Set(["arquivo", "documento", "document"]);
const IMAGEM = new Set(["imagem", "image"]);
const TIPO_ROTULO = { audio: "Áudio", voice: "Áudio", video: "Vídeo", sticker: "Figurinha", contact: "Contato", location: "Localização" };

const iconeDe = (tipo) => (ARQUIVO.has(tipo) ? IconFileText : IMAGEM.has(tipo) ? IconPhoto : IconMessage);
function rotuloDe(m) {
  if (m.arquivo) return m.arquivo;
  if (IMAGEM.has(m.tipo)) return m.texto && !/^\(.+\)$/.test(m.texto) ? m.texto : "Imagem";
  if (TIPO_ROTULO[m.tipo]) return TIPO_ROTULO[m.tipo];
  return m.texto || "Mensagem";
}

/** Dois passos: qual orçamento → qual mensagem o levou ao cliente. */
export default function FollowupVincular({ apenasMeus, onFechar, onVinculado, onAbrirConversa }) {
  const tz = useCompanyTimezone();
  const showToast = useNotificationStore((s) => s.showToast);
  const [pendentes, setPendentes] = useState(null);
  const [op, setOp] = useState(null);
  const [mensagens, setMensagens] = useState(null);
  const [escolhida, setEscolhida] = useState(null);
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const abortRef = useRef(null);

  const buscar = useCallback(async (fn, ok) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setErro("");
    try {
      const r = await fn({ signal: ac.signal });
      if (!ac.signal.aborted) ok(r);
    } catch (e) {
      if (!ehCancelado(e) && !ac.signal.aborted) setErro(friendlyApiError(e, "Não foi possível carregar agora."));
    }
  }, []);

  const carregarPendentes = useCallback(
    () => buscar((o) => getPendentes(apenasMeus ? { apenas_meus: 1 } : undefined, o), (r) => setPendentes(Array.isArray(r?.itens) ? r.itens : [])),
    [buscar, apenasMeus]
  );
  const abrir = (o) => {
    setOp(o);
    setMensagens(null);
    setEscolhida(null);
    void buscar((x) => getMensagensCandidatas(o.operacao_id, x), (r) => setMensagens(Array.isArray(r?.mensagens) ? r.mensagens : []));
  };
  const voltar = () => {
    setOp(null);
    setErro("");
    if (!pendentes) void carregarPendentes();
  };

  useEffect(() => {
    void carregarPendentes();
    return () => abortRef.current?.abort();
  }, [carregarPendentes]);

  const salvar = async () => {
    if (ocupado || !escolhida || !op) return;
    setOcupado(true);
    try {
      const r = await vincularEnvio(op.operacao_id, escolhida);
      showToast?.(
        r?.estado === "substituido"
          ? { type: "info", title: "Envio vinculado, sem follow-up", message: "Este cliente já tem um orçamento mais novo acompanhado. Nada será enviado por este." }
          : { type: "success", title: "Envio vinculado", message: `O orçamento nº ${op.numero_orcamento} já está sendo acompanhado.` }
      );
      onVinculado();
      setPendentes((l) => (l || []).filter((x) => x.operacao_id !== op.operacao_id));
      setOp(null);
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível vincular", message: friendlyApiError(e) });
      if ([404, 409].includes(e?.response?.status)) {
        onVinculado();
        setOp(null);
        setPendentes(null);
        void carregarPendentes();
      }
    } finally {
      setOcupado(false);
    }
  };

  const tentarDeNovo = () => (op ? abrir(op) : void carregarPendentes());

  return (
    <FollowupDialog
      titulo={op ? "Qual mensagem levou o orçamento?" : "Vincular envio"}
      subtitulo={op ? `Nº ${op.numero_orcamento} · ${op.cliente || "Cliente"}` : "Orçamentos criados que o sistema não viu sair para o cliente."}
      travado={ocupado}
      onFechar={onFechar}
      rodape={
        op ? (
          <>
            <button type="button" className="intg-btn intg-btn--ghost" onClick={voltar} disabled={ocupado}>
              <IconArrowLeft size={16} aria-hidden="true" /> Voltar
            </button>
            <button type="button" className="intg-btn intg-btn--primary" onClick={salvar} disabled={ocupado || !escolhida}>
              <IconLink size={16} aria-hidden="true" /> {ocupado ? "Vinculando…" : "Vincular"}
            </button>
          </>
        ) : null
      }
    >
      {erro ? (
        <div className="intg-callout intg-callout--erro" role="alert">
          {erro}{" "}
          <button type="button" className="fup-link" onClick={tentarDeNovo}>
            Tentar de novo
          </button>
        </div>
      ) : null}

      {!op ? (
        pendentes === null ? (
          erro ? null : <div className="intg-skel intg-skel--list" aria-label="Carregando" />
        ) : pendentes.length === 0 ? (
          <div className="intg-state">
            <strong>Tudo vinculado</strong>
            <p>Não há orçamentos recentes aguardando vínculo.</p>
          </div>
        ) : (
          <ul className="fup-escolha">
            {pendentes.map((o) => (
              <li key={o.operacao_id}>
                <button type="button" onClick={() => abrir(o)}>
                  <span>
                    <strong>{o.cliente || "Cliente sem nome"}</strong>
                    <small>
                      Nº {o.numero_orcamento}
                      {o.valor != null ? ` · ${formatMoeda(o.valor)}` : ""}
                      {o.vendedor ? ` · ${o.vendedor}` : ""}
                    </small>
                    <small>Criado {formatarQuando(o.criado_em, tz)}</small>
                  </span>
                  <IconChevronRight size={17} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )
      ) : mensagens === null ? (
        erro ? null : <div className="intg-skel intg-skel--list" aria-label="Carregando" />
      ) : mensagens.length === 0 ? (
        <div className="intg-state">
          <strong>Nenhuma mensagem enviada depois deste orçamento</strong>
          <p>Envie o orçamento pela conversa e volte aqui, se ele não for reconhecido sozinho.</p>
          {op.conversa_id ? (
            <button type="button" className="intg-btn intg-btn--soft" onClick={() => onAbrirConversa(op.conversa_id)}>
              Abrir conversa
            </button>
          ) : null}
        </div>
      ) : (
        <fieldset className="fup-escolha fup-escolha--radio" disabled={ocupado}>
          <legend>A contagem começa no horário da mensagem escolhida.</legend>
          {mensagens.map((m) => {
            const Icon = iconeDe(m.tipo);
            return (
              <label key={m.id} className={escolhida === m.id ? "is-on" : ""}>
                <input type="radio" name="fup-msg" value={m.id} checked={escolhida === m.id} onChange={() => setEscolhida(m.id)} />
                <Icon size={18} stroke={1.8} aria-hidden="true" />
                <span>
                  <strong>{rotuloDe(m)}</strong>
                  <small>{formatarQuando(m.em, tz)}</small>
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
    </FollowupDialog>
  );
}
