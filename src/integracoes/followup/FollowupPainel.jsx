import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconCalendarTime,
  IconChevronLeft,
  IconChevronRight,
  IconFileInvoice,
  IconHandStop,
  IconLink,
  IconMessageCheck,
  IconMessageForward,
  IconPercentage,
  IconRadar2,
  IconRefresh,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { getPainel } from "../../api/followupService";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { useCompanyTimezone } from "../../utils/useCompanyTimezone";
import { corDoNome, formatInteiro, formatMoeda, formatTelefone, iniciais } from "../integracoesFormat";
import { formatarQuando, formatarTaxa, GRUPOS, infoEstado, PERIODOS, resumoCancelados, textoMotivo, textoProximaAcao } from "./followupFormat";
import FollowupDetalhe from "./FollowupDetalhe";
import FollowupVincular from "./FollowupVincular";

const ehCancelado = (e) => e?.code === "ERR_CANCELED" || e?.name === "CanceledError" || e?.name === "AbortError";

function Kpi({ icon: Icon, rotulo, valor, sub, tom = "accent", carregando, i = 0, destaque = false }) {
  return (
    <div className={`intg-kpi intg-kpi--${tom}${destaque ? " fup-kpi-destaque" : ""}`} style={{ "--i": i }}>
      <span className="intg-kpi-icon" aria-hidden="true">
        <Icon size={18} stroke={1.9} />
      </span>
      <span className="intg-kpi-label">{rotulo}</span>
      {carregando ? <span className="intg-skel intg-skel--kpi" /> : <strong className="intg-kpi-value">{valor}</strong>}
      <span className="intg-kpi-sub">{carregando ? " " : sub}</span>
    </div>
  );
}

const plural = (n, um, varios) => `${formatInteiro(n)} ${n === 1 ? um : varios}`;

export default function FollowupPainel({ estado, tick, onAbrirConversa }) {
  const tz = useCompanyTimezone();
  const [periodo, setPeriodo] = useState("30");
  const [grupo, setGrupo] = useState("todos");
  const [buscaTxt, setBuscaTxt] = useState("");
  const [busca, setBusca] = useState("");
  const [apenasMeus, setApenasMeus] = useState(false);
  const [pagina, setPagina] = useState(1);
  const [dados, setDados] = useState(null);
  const [offset, setOffset] = useState(0);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [detalheId, setDetalheId] = useState(null);
  const [vincular, setVincular] = useState(false);
  const [manual, setManual] = useState(0);
  const [agora, setAgora] = useState(() => Date.now());
  const abortRef = useRef(null);
  const fecharDetalhe = useCallback(() => setDetalheId(null), []);
  const fecharVincular = useCallback(() => setVincular(false), []);

  // Debounce da busca.
  useEffect(() => {
    const t = setTimeout(() => {
      const b = buscaTxt.trim();
      setBusca((antes) => {
        if (antes !== b) setPagina(1);
        return b;
      });
    }, 320);
    return () => clearTimeout(t);
  }, [buscaTxt]);

  const carregar = useCallback(async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setCarregando(true);
    try {
      const r = await getPainel({ periodo, grupo, pagina, ...(busca ? { busca } : {}), ...(apenasMeus ? { apenas_meus: 1 } : {}) }, { signal: ac.signal });
      if (ac.signal.aborted) return;
      setDados(r);
      setErro("");
      const srv = Date.parse(r?.agora || "");
      if (Number.isFinite(srv)) setOffset(srv - Date.now());
      setAgora(Date.now());
      // A página ficou vazia porque itens mudaram de situação: volta para a última que existe.
      if (r?.paginacao && pagina > r.paginacao.total_paginas) setPagina(r.paginacao.total_paginas);
    } catch (e) {
      if (ehCancelado(e) || ac.signal.aborted) return;
      setErro(friendlyApiError(e, "Não foi possível carregar os acompanhamentos."));
    } finally {
      if (!ac.signal.aborted) setCarregando(false);
    }
  }, [periodo, grupo, pagina, busca, apenasMeus]);

  useEffect(() => {
    void carregar();
    return () => abortRef.current?.abort();
  }, [carregar, manual]);

  // Tempo real: rajada de eventos vira uma recarga.
  useEffect(() => {
    if (!tick) return undefined;
    const t = setTimeout(() => void carregar(), 900);
    return () => clearTimeout(t);
  }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps

  // Contagem regressiva ("em 12 min") sem recarregar do servidor.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible") setAgora(Date.now());
    }, 30_000);
    return () => clearInterval(t);
  }, []);

  const trocar = (fn) => (v) => {
    fn(v);
    setPagina(1);
  };
  const i = dados?.indicadores || {};
  const itens = dados?.itens || [];
  const pag = dados?.paginacao || { pagina: 1, total_paginas: 1, total: 0 };
  const primeira = carregando && !dados;
  const real = estado.config.modo_efetivo === "real";
  const relogio = agora + offset;
  const contagens = useMemo(() => ({ programados: i.programados, falhas: (i.falhas || 0) + (i.incertos || 0) }), [i.programados, i.falhas, i.incertos]);
  const filtrado = !!busca || grupo !== "todos" || apenasMeus;
  const pendentes = Number(i.pendentes_vinculo) || 0;

  return (
    <>
      <div className="intg-toolbar">
        <div className="intg-seg" role="tablist" aria-label="Período">
          {PERIODOS.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={periodo === p.id} className={periodo === p.id ? "is-on" : ""} onClick={() => trocar(setPeriodo)(p.id)}>
              {p.rotulo}
            </button>
          ))}
        </div>
        <button type="button" className="intg-icon-btn" onClick={() => setManual((n) => n + 1)} aria-label="Atualizar" title="Atualizar" disabled={carregando}>
          <IconRefresh size={17} className={carregando && dados ? "intg-spin" : ""} />
        </button>
      </div>

      <div className="fup-kpis">
        <Kpi i={0} icon={IconRadar2} rotulo="Em acompanhamento" valor={formatInteiro(i.em_acompanhamento ?? 0)} sub={i.aguardando_resposta ? `${formatInteiro(i.aguardando_resposta)} aguardando resposta` : "situação de agora"} carregando={primeira} />
        <Kpi i={1} icon={IconCalendarTime} rotulo="Programados" valor={formatInteiro(i.programados ?? 0)} sub={real ? "para enviar" : "para simular"} carregando={primeira} />
        <Kpi i={2} icon={IconMessageForward} tom="ok" rotulo="Enviados" valor={formatInteiro(i.enviados ?? 0)} sub={i.simulados ? plural(i.simulados, "simulado", "simulados") : "no período"} carregando={primeira} />
        <Kpi i={3} icon={IconMessageCheck} tom="ok" rotulo="Cancelados por resposta" valor={formatInteiro(i.cancelados_resposta ?? 0)} sub="responderam antes do envio" carregando={primeira} />
        <Kpi i={4} icon={IconHandStop} tom="muted" rotulo="Cancelados manualmente" valor={formatInteiro(i.cancelados_manual ?? 0)} sub={resumoCancelados(i)} carregando={primeira} />
        <Kpi i={5} icon={IconAlertTriangle} tom={contagens.falhas ? "warn" : "muted"} rotulo="Falhas de envio" valor={formatInteiro(contagens.falhas)} sub={i.incertos ? plural(i.incertos, "sem confirmação", "sem confirmação") : contagens.falhas ? "nada foi reenviado" : "nenhuma no período"} carregando={primeira} />
        <Kpi
          i={6}
          destaque
          icon={IconPercentage}
          tom="violet"
          rotulo="Taxa de resposta após o follow-up"
          valor={formatarTaxa(i.taxa_resposta)}
          sub={i.enviados ? `${plural(i.respondidos_apos || 0, "resposta", "respostas")} em até 7 dias, de ${plural(i.enviados, "envio", "envios")}` : "aparece depois do primeiro envio"}
          carregando={primeira}
        />
      </div>

      {pendentes > 0 ? (
        <div className="fup-faixa" role="status">
          <IconLink size={18} stroke={1.9} aria-hidden="true" />
          <p>
            <strong>{pendentes === 1 ? "1 orçamento sem envio reconhecido." : `${formatInteiro(pendentes)} orçamentos sem envio reconhecido.`}</strong> Se foi por PDF, imagem ou texto próprio, indique a mensagem para começar a contagem.
          </p>
          <button type="button" className="intg-btn intg-btn--soft" onClick={() => setVincular(true)}>
            Vincular envio
          </button>
        </div>
      ) : null}

      <section className="intg-card intg-card--list" aria-labelledby="fup-lista-titulo">
        <header className="intg-list-head">
          <h3 id="fup-lista-titulo">
            Acompanhamentos <span className="intg-count">{formatInteiro(pag.total)}</span>
          </h3>
          <div className="intg-filters">
            <label className="intg-search">
              <IconSearch size={16} aria-hidden="true" />
              <input type="search" value={buscaTxt} onChange={(e) => setBuscaTxt(e.target.value)} placeholder="Buscar cliente, vendedor ou nº" aria-label="Buscar acompanhamentos" />
              {buscaTxt ? (
                <button type="button" onClick={() => setBuscaTxt("")} aria-label="Limpar busca">
                  <IconX size={14} />
                </button>
              ) : null}
            </label>
            {estado.permissoes.ver_empresa ? (
              <label className="intg-switch">
                <input type="checkbox" checked={apenasMeus} onChange={(e) => trocar(setApenasMeus)(e.target.checked)} />
                <span aria-hidden="true" />
                Só os meus
              </label>
            ) : null}
          </div>
        </header>

        <div className="intg-chips" role="tablist" aria-label="Situação">
          {GRUPOS.map((g) => (
            <button key={g.id} type="button" role="tab" aria-selected={grupo === g.id} className={`intg-chip${grupo === g.id ? " is-on" : ""}`} onClick={() => trocar(setGrupo)(g.id)}>
              {g.rotulo}
              {contagens[g.id] ? <span className="intg-chip-badge">{formatInteiro(contagens[g.id])}</span> : null}
            </button>
          ))}
        </div>

        {erro && !dados ? (
          <div className="intg-state intg-state--erro" role="alert">
            <IconAlertTriangle size={22} aria-hidden="true" />
            <p>{erro}</p>
            <button type="button" className="intg-btn intg-btn--soft" onClick={() => setManual((n) => n + 1)}>
              Tentar de novo
            </button>
          </div>
        ) : primeira ? (
          <ul className="intg-rows" aria-busy="true">
            {Array.from({ length: 5 }).map((_, k) => (
              <li key={k} className="intg-row intg-row--skel" aria-hidden="true">
                <span className="intg-skel intg-skel--avatar" />
                <span className="intg-skel intg-skel--line" />
                <span className="intg-skel intg-skel--short" />
              </li>
            ))}
          </ul>
        ) : (
          <>
            {/* Falha numa recarga não apaga o que já está na tela. */}
            {erro ? (
              <p className="fup-erro-linha" role="alert">
                {erro}{" "}
                <button type="button" onClick={() => setManual((n) => n + 1)}>
                  Tentar de novo
                </button>
              </p>
            ) : null}
            {itens.length === 0 ? (
              <div className="intg-state">
                <span className="intg-state-art" aria-hidden="true">
                  <IconFileInvoice size={26} stroke={1.6} />
                </span>
                <strong>{filtrado ? "Nada encontrado" : "Nenhum orçamento acompanhado neste período"}</strong>
                <p>
                  {filtrado
                    ? "Nenhum acompanhamento combina com os filtros escolhidos."
                    : estado.config.ativo
                      ? "Envie um orçamento pela conversa. Ele aparece aqui assim que o WhatsApp confirmar o envio."
                      : "Ative o Follow-up Inteligente para começar. Orçamentos enviados antes da ativação não são acompanhados."}
                </p>
              </div>
            ) : (
              <>
                <div className="intg-rows-head fup-grade" aria-hidden="true">
                  <span>Cliente</span>
                  <span>Orçamento</span>
                  <span>Vendedor</span>
                  <span>Enviado</span>
                  <span>Próxima ação</span>
                  <span>Situação</span>
                </div>
                <ul className={`intg-rows${carregando ? " is-loading" : ""}`}>
                  {itens.map((it, k) => {
                    const e = infoEstado(it);
                    const acao = textoProximaAcao(it, tz, relogio);
                    const motivo = textoMotivo(it);
                    return (
                      <li key={it.id} style={{ "--i": k }}>
                        <button type="button" className="intg-row fup-grade fup-linha" onClick={() => setDetalheId(it.id)}>
                          <span className="fup-cel-cli">
                            <span className="intg-avatar intg-avatar--sm" style={{ "--c": corDoNome(it.cliente) }} aria-hidden="true">
                              {iniciais(it.cliente)}
                            </span>
                            <span>
                              <strong>{it.cliente || "Cliente sem nome"}</strong>
                              <small>{it.telefone ? formatTelefone(it.telefone) : " "}</small>
                            </span>
                          </span>
                          <span className="fup-cel-orc">
                            <strong>{formatMoeda(it.valor)}</strong>
                            <small className="intg-mono">#{it.numero_orcamento}</small>
                          </span>
                          <span className="fup-cel-vend intg-ellipsis">{it.vendedor || "—"}</span>
                          <span className="fup-cel-env">{formatarQuando(it.enviado_em, tz, relogio)}</span>
                          <span className="fup-cel-acao">
                            <strong>{acao.titulo}</strong>
                            <small>{acao.detalhe || (it.followup_enviado_em ? `saiu ${formatarQuando(it.followup_enviado_em, tz, relogio)}` : " ")}</small>
                          </span>
                          <span className="fup-cel-sit">
                            <span className={`intg-pill fup-pill fup-pill--${e.tom}`} title={motivo || undefined}>
                              <i aria-hidden="true" />
                              {e.rotulo}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {pag.total_paginas > 1 ? (
                  <nav className="intg-pager" aria-label="Paginação">
                    <button type="button" className="intg-icon-btn" disabled={pag.pagina <= 1 || carregando} onClick={() => setPagina((p) => Math.max(1, p - 1))} aria-label="Página anterior">
                      <IconChevronLeft size={17} />
                    </button>
                    <span>
                      Página <strong>{pag.pagina}</strong> de {pag.total_paginas}
                    </span>
                    <button type="button" className="intg-icon-btn" disabled={pag.pagina >= pag.total_paginas || carregando} onClick={() => setPagina((p) => p + 1)} aria-label="Próxima página">
                      <IconChevronRight size={17} />
                    </button>
                  </nav>
                ) : null}
              </>
            )}
          </>
        )}
      </section>

      {detalheId != null ? <FollowupDetalhe key={detalheId} id={detalheId} tick={tick} onFechar={fecharDetalhe} onMudou={() => setManual((n) => n + 1)} onAbrirConversa={onAbrirConversa} /> : null}
      {vincular ? <FollowupVincular apenasMeus={apenasMeus} onFechar={fecharVincular} onVinculado={() => setManual((n) => n + 1)} onAbrirConversa={onAbrirConversa} /> : null}
    </>
  );
}
