import { useCallback, useEffect, useRef, useState } from "react";
import { IconAlertTriangle, IconBan, IconCalendarEvent, IconCircleCheck, IconCircleDot, IconMessageCircle } from "@tabler/icons-react";
import { cancelarFollowup, getDetalhe, reprogramarFollowup } from "../../api/followupService";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { useCompanyTimezone } from "../../utils/useCompanyTimezone";
import { formatMoeda, formatTelefone } from "../integracoesFormat";
import { deInputs, formatarQuando, infoEstado, paraInputs, textoEvento, textoMotivo, textoProximaAcao } from "./followupFormat";
import FollowupDialog from "./FollowupDialog";

const ehCancelado = (e) => e?.code === "ERR_CANCELED" || e?.name === "CanceledError" || e?.name === "AbortError";
const BONS = new Set(["enviado", "respondido", "resposta_recebida"]);
const RUINS = new Set(["falhou", "incerto"]);

function Reprogramar({ item, tz, ocupado, onSalvar, onVoltar }) {
  const [form, setForm] = useState(() => paraInputs(Math.max(Date.parse(item.programado_para) || 0, Date.now() + 60 * 60_000), tz));
  const iso = deInputs(form.data, form.hora, tz);
  const passado = iso && Date.parse(iso) < Date.now() + 60_000;
  const longe = iso && Date.parse(iso) > Date.now() + 30 * 86_400_000;
  const erro = !iso ? "Informe a data e o horário." : passado ? "Escolha um horário no futuro." : longe ? "O máximo é 30 dias à frente." : "";
  const campo = (k) => ({ value: form[k], onChange: (e) => setForm((f) => ({ ...f, [k]: e.target.value })), disabled: ocupado, "aria-invalid": erro ? true : undefined });
  return (
    <form
      className="fup-reprogramar"
      onSubmit={(e) => {
        e.preventDefault();
        if (!erro) onSalvar(iso);
      }}
    >
      <h4>Novo horário</h4>
      <div className="fup-linha-campos">
        <label>
          Data
          <input type="date" className="fup-input" min={paraInputs(Date.now(), tz).data} {...campo("data")} />
        </label>
        <label>
          Hora
          <input type="time" className="fup-input" {...campo("hora")} />
        </label>
      </div>
      <p className={erro ? "fup-ajuda fup-ajuda--erro" : "fup-ajuda"} role={erro ? "alert" : undefined}>
        {erro || "Fora do horário comercial, vai para a próxima abertura da empresa."}
      </p>
      <div className="fup-acoes-linha">
        <button type="button" className="intg-btn intg-btn--ghost" onClick={onVoltar} disabled={ocupado}>
          Voltar
        </button>
        <button type="submit" className="intg-btn intg-btn--primary" disabled={ocupado || !!erro}>
          {ocupado ? "Salvando…" : "Reprogramar"}
        </button>
      </div>
    </form>
  );
}

export default function FollowupDetalhe({ id, tick, onFechar, onMudou, onAbrirConversa }) {
  const tz = useCompanyTimezone();
  const showToast = useNotificationStore((s) => s.showToast);
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState("");
  const [modo, setModo] = useState("ver"); // ver | reprogramar | cancelar
  const [ocupado, setOcupado] = useState(false);
  const abortRef = useRef(null);

  const carregar = useCallback(async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const r = await getDetalhe(id, { signal: ac.signal });
      if (ac.signal.aborted) return;
      setDados(r);
      setErro("");
      // Mudou de situação com a tela aberta: a ação em curso não vale mais.
      if (!r.item.pode_alterar) setModo("ver");
    } catch (e) {
      if (!ehCancelado(e) && !ac.signal.aborted) setErro(friendlyApiError(e, "Não foi possível abrir este acompanhamento."));
    }
  }, [id]);

  useEffect(() => {
    const t = setTimeout(() => void carregar(), tick ? 400 : 0);
    return () => clearTimeout(t);
  }, [carregar, tick]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const agir = async (fn, ok) => {
    if (ocupado) return;
    setOcupado(true);
    try {
      const r = await fn();
      showToast?.({ type: "success", ...ok(r) });
      setModo("ver");
      onMudou();
      await carregar();
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível concluir", message: friendlyApiError(e) });
      // 409 = já enviou, respondeu ou alguém mexeu: mostra a situação real.
      if (e?.response?.status === 409) {
        onMudou();
        await carregar();
      }
    } finally {
      setOcupado(false);
    }
  };

  const item = dados?.item;
  const e = item ? infoEstado(item) : null;
  const motivo = textoMotivo(item);
  const acao = item ? textoProximaAcao(item, tz) : null;

  return (
    <FollowupDialog
      titulo={item ? item.cliente || "Cliente sem nome" : "Acompanhamento"}
      subtitulo={item ? `Orçamento nº ${item.numero_orcamento}` : null}
      travado={ocupado}
      onFechar={onFechar}
      topo={
        e ? (
          <span className={`intg-pill fup-pill fup-pill--${e.tom}`}>
            <i aria-hidden="true" />
            {e.rotulo}
          </span>
        ) : null
      }
      rodape={
        item && modo === "ver" && (item.conversa_id || item.pode_alterar) ? (
          <>
            {item.pode_alterar ? (
              <>
                <button type="button" className="intg-btn intg-btn--ghost fup-btn-perigo" onClick={() => setModo("cancelar")}>
                  <IconBan size={16} aria-hidden="true" /> Cancelar
                </button>
                <button type="button" className="intg-btn intg-btn--ghost" onClick={() => setModo("reprogramar")}>
                  <IconCalendarEvent size={16} aria-hidden="true" /> Reprogramar
                </button>
              </>
            ) : null}
            {item.conversa_id ? (
              <button type="button" className="intg-btn intg-btn--primary" onClick={() => onAbrirConversa(item.conversa_id)}>
                <IconMessageCircle size={16} aria-hidden="true" /> Abrir conversa
              </button>
            ) : null}
          </>
        ) : null
      }
    >
      {!item && !erro ? <div className="intg-skel intg-skel--list" aria-label="Carregando" /> : null}
      {erro ? (
        <div className="intg-callout intg-callout--erro" role="alert">
          {erro}{" "}
          <button type="button" className="fup-link" onClick={() => void carregar()}>
            Tentar de novo
          </button>
        </div>
      ) : null}
      {item ? (
        <>
          {modo === "reprogramar" ? (
            <Reprogramar
              item={item}
              tz={tz}
              ocupado={ocupado}
              onVoltar={() => setModo("ver")}
              onSalvar={(iso) =>
                agir(
                  () => reprogramarFollowup(item.id, iso),
                  (r) => ({ title: "Follow-up reprogramado", message: r.ajustado ? `Ajustado para o horário comercial: ${formatarQuando(r.programado_para, tz)}.` : `Novo horário: ${formatarQuando(r.programado_para, tz)}.` })
                )
              }
            />
          ) : null}
          {modo === "cancelar" ? (
            <div className="fup-confirmar" role="alertdialog" aria-label="Confirmar cancelamento">
              <strong>Cancelar este follow-up?</strong>
              <p>O cliente não receberá a mensagem automática deste orçamento. Não dá para desfazer.</p>
              <div className="fup-acoes-linha">
                <button type="button" className="intg-btn intg-btn--ghost" onClick={() => setModo("ver")} disabled={ocupado}>
                  Voltar
                </button>
                <button type="button" className="intg-btn fup-btn-confirmar" disabled={ocupado} onClick={() => agir(() => cancelarFollowup(item.id), () => ({ title: "Follow-up cancelado", message: "O cliente não receberá a mensagem." }))}>
                  {ocupado ? "Cancelando…" : "Cancelar follow-up"}
                </button>
              </div>
            </div>
          ) : null}

          {motivo ? <p className={`intg-callout intg-callout--${e.tom === "violet" ? "info" : e.tom}`}>{motivo}</p> : null}

          <dl className="intg-drawer-meta">
            <div>
              <dt>Valor</dt>
              <dd>{formatMoeda(item.valor)}</dd>
            </div>
            <div>
              <dt>Vendedor</dt>
              <dd>
                {item.vendedor || "—"}
                {item.vendedor_erp && item.vendedor_erp !== item.vendedor ? <small>no ERP: {item.vendedor_erp}</small> : null}
              </dd>
            </div>
            <div>
              <dt>Orçamento enviado</dt>
              <dd>
                {formatarQuando(item.enviado_em, tz)}
                <small>{item.vinculo === "manual" ? "vinculado manualmente" : "reconhecido automaticamente"}</small>
              </dd>
            </div>
            <div>
              <dt>Próxima ação</dt>
              <dd>
                {acao.titulo}
                {acao.detalhe ? <small>{acao.detalhe}</small> : null}
              </dd>
            </div>
            {item.followup_enviado_em ? (
              <div>
                <dt>Follow-up enviado</dt>
                <dd>{formatarQuando(item.followup_enviado_em, tz)}</dd>
              </div>
            ) : null}
            {item.resposta_em ? (
              <div>
                <dt>Cliente respondeu</dt>
                <dd>{formatarQuando(item.resposta_em, tz)}</dd>
              </div>
            ) : null}
            {item.telefone ? (
              <div>
                <dt>Contato</dt>
                <dd>{formatTelefone(item.telefone)}</dd>
              </div>
            ) : null}
          </dl>

          {item.texto ? (
            <section className="fup-msg" aria-label="Mensagem">
              <h4>{item.estado === "simulado" ? "Mensagem que seria enviada" : "Mensagem"}</h4>
              <p>{item.texto}</p>
            </section>
          ) : null}

          <section className="intg-timeline" aria-label="Histórico">
            <h4>Histórico</h4>
            <ol>
              {dados.eventos.map((ev) => {
                const Icon = BONS.has(ev.tipo) ? IconCircleCheck : RUINS.has(ev.tipo) ? IconAlertTriangle : IconCircleDot;
                return (
                  <li key={ev.id} className={BONS.has(ev.tipo) ? "is-ok" : RUINS.has(ev.tipo) ? "is-warn" : ""}>
                    <span className="intg-timeline-icon" aria-hidden="true">
                      <Icon size={14} stroke={2} />
                    </span>
                    <strong>
                      {textoEvento(ev.tipo)}
                      {ev.autor ? ` por ${ev.autor}` : ""}
                    </strong>
                    <small>{formatarQuando(ev.em, tz)}</small>
                  </li>
                );
              })}
            </ol>
          </section>
        </>
      ) : null}
    </FollowupDialog>
  );
}
