import { useCallback, useEffect, useRef, useState } from "react";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { getIndicadores } from "../../api/disponibilidadeService";
import { formatarMinutos } from "../disponibilidadeUtils";
import FiltrosPeriodo, { filtrosIniciais, paraParams } from "./FiltrosPeriodo";

/** Indicadores complementares: independentes dos do Dashboard, da Supervisão e do SLA. */
export default function IndicadoresPainel({ equipe }) {
  const [filtros, setFiltros] = useState(() => filtrosIniciais(equipe.fuso?.timezone));
  const [d, setD] = useState(null);
  const [erro, setErro] = useState("");
  const reqRef = useRef(0);

  const carregar = useCallback(async () => {
    const req = ++reqRef.current;
    try {
      const r = await getIndicadores(paraParams(filtros));
      if (req !== reqRef.current) return;
      setD(r);
      setErro("");
    } catch (e) {
      if (req === reqRef.current) setErro(friendlyApiError(e, "Não foi possível carregar os indicadores."));
    }
  }, [filtros]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  const r = d?.resumo;
  const ajuste = d?.sla?.considerar_ausencias;
  return (
    <>
      <FiltrosPeriodo equipe={equipe} filtros={filtros} onMudar={setFiltros} />
      {erro ? (
        <div className="dsp-vazio" role="alert">
          <strong>{erro}</strong>
          <button type="button" className="dsp-btn" onClick={() => void carregar()}>Tentar novamente</button>
        </div>
      ) : !d ? (
        <div className="dspa-esqueleto" aria-busy="true" aria-label="Carregando"><div className="dspa-cards">{Array.from({ length: 6 }, (_, i) => <span key={i} className="dsp-sk dspa-sk-card" />)}</div></div>
      ) : (
        <>
          <div className="dspa-cards dspa-cards--indicadores">
            {[
              ["Tempo disponível", r.tempo_disponivel_min == null ? "—" : formatarMinutos(r.tempo_disponivel_min), "Soma da equipe, dentro do horário comercial"],
              ["Tempo em ausência", formatarMinutos(r.tempo_ausencia_min), "Soma de almoços, pausas e demais ausências"],
              ["Almoço dura em média", r.tempo_medio_almoco_min == null ? "—" : formatarMinutos(r.tempo_medio_almoco_min), r.tempo_medio_almoco_min == null ? "Nenhum almoço concluído no período" : "Almoços concluídos no período"],
              ["Clientes que aguardaram", r.clientes_aguardaram, "Escreveram enquanto o atendente estava fora"],
              ["Avisos enviados", r.respostas_automaticas, "Mensagens automáticas. Não contam como atendimento"],
              ["Para responder após voltar", r.tempo_medio_retorno_min == null ? "—" : formatarMinutos(r.tempo_medio_retorno_min), r.tempo_medio_retorno_min == null ? "Nenhuma resposta no período" : "Média, da volta até a primeira resposta"],
              ["Cliente esperou em média", d.sla.espera_media_real_min == null ? "—" : formatarMinutos(d.sla.espera_media_real_min), d.sla.espera_media_real_min == null ? "Nenhuma espera concluída no período" : "Tempo real, sem descontos"],
              ...(ajuste ? [["Espera média ajustada", d.sla.espera_media_ajustada_min == null ? "—" : formatarMinutos(d.sla.espera_media_ajustada_min), "Descontando as ausências autorizadas"]] : []),
            ].map(([rotulo, valor, dica]) => (
              <div key={rotulo} className="dspa-card dsp-cor--cinza">
                <span className="dspa-card-topo">{rotulo}</span>
                <strong>{valor}</strong>
                <small>{dica}</small>
              </div>
            ))}
          </div>

          {d.departamentos.length ? (
            <section className="dspa-bloco">
              <h3>Disponibilidade por departamento</h3>
              <p className="dspa-bloco-dica">Quanto do horário comercial a equipe de cada departamento esteve disponível.</p>
              <ul className="dspa-barras">
                {d.departamentos.map((x) => (
                  <li key={x.id}>
                    <span className="dspa-barra-nome">{x.nome}<small>{x.atendentes === 1 ? "1 atendente" : `${x.atendentes} atendentes`} · {formatarMinutos(x.ausencia_min)} em ausência</small></span>
                    <span className="dspa-barra" role="img" aria-label={x.percentual == null ? "Sem dados" : `${x.percentual}% disponível`}>
                      <span style={{ width: `${Math.max(0, Math.min(100, x.percentual || 0))}%` }} />
                    </span>
                    <strong className="dspa-num">{x.percentual == null ? "—" : `${String(x.percentual).replace(".", ",")}%`}</strong>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="dspa-bloco">
            <h3>Por atendente</h3>
            {d.atendentes.length === 0 ? (
              <div className="dsp-vazio" role="status"><strong>Nenhum atendente para os filtros</strong></div>
            ) : (
              <div className="dspa-tabela-caixa">
                <table className="dspa-tabela">
                  <thead>
                    <tr>
                      {["Atendente", "Disponível", "Em ausência", "Ausências", "Clientes", "Avisos", "Responde após voltar", "Cliente espera", ...(ajuste ? ["Espera ajustada"] : [])].map((h) => <th key={h} scope="col">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {d.atendentes.map((a) => (
                      <tr key={a.id}>
                        <td className="dspa-col-nome"><span className="dspa-nome"><strong>{a.nome}</strong></span></td>
                        <td data-rotulo="Disponível" className="dspa-num">{a.disponivel_min == null ? "—" : formatarMinutos(a.disponivel_min)}</td>
                        <td data-rotulo="Em ausência" className="dspa-num">{formatarMinutos(a.ausencia_min)}</td>
                        <td data-rotulo="Ausências" className="dspa-num">{a.sessoes}</td>
                        <td data-rotulo="Clientes" className="dspa-num">{a.clientes}</td>
                        <td data-rotulo="Avisos" className="dspa-num">{a.respostas}</td>
                        <td data-rotulo="Responde após voltar" className="dspa-num">{formatarMinutos(a.retorno_medio_min)}</td>
                        <td data-rotulo="Cliente espera" className="dspa-num">{formatarMinutos(a.espera_media_real_min)}</td>
                        {ajuste ? <td data-rotulo="Espera ajustada" className="dspa-num">{formatarMinutos(a.espera_media_ajustada_min)}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
