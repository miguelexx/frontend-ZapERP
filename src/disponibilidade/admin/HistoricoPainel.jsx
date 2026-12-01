import { useCallback, useEffect, useRef, useState } from "react";
import { IconDownload } from "@tabler/icons-react";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { exportarHistorico, getHistorico } from "../../api/disponibilidadeService";
import { StatusSelo } from "../StatusIcone";
import { TIPOS, TIPO_POR_ID, formatarDataHora, formatarMinutos, formatarRetorno } from "../disponibilidadeUtils";
import FiltrosPeriodo, { filtrosIniciais, paraParams } from "./FiltrosPeriodo";

const POR_PAGINA = 20;

/** " · voltou 12min depois" — só quando passou de 1 minuto do previsto. */
function atraso(l) {
  if (!l.fim || !l.retorno_previsto) return "";
  const min = Math.round((new Date(l.fim).getTime() - new Date(l.retorno_previsto).getTime()) / 60000);
  if (min > 1) return ` · voltou ${formatarMinutos(min)} depois`;
  if (min < -1) return ` · voltou ${formatarMinutos(-min)} antes`;
  return "";
}

export default function HistoricoPainel({ equipe, podeExportar }) {
  const showToast = useNotificationStore((s) => s.showToast);
  const tzEquipe = equipe.fuso?.timezone;
  const [filtros, setFiltros] = useState(() => filtrosIniciais(tzEquipe));
  const [pagina, setPagina] = useState(1);
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [exportando, setExportando] = useState(false);
  const reqRef = useRef(0);

  const carregar = useCallback(async () => {
    const req = ++reqRef.current;
    setCarregando(true);
    try {
      const d = await getHistorico({ ...paraParams(filtros), pagina, por_pagina: POR_PAGINA });
      if (req !== reqRef.current) return;
      setDados(d);
      setErro("");
    } catch (e) {
      if (req === reqRef.current) setErro(friendlyApiError(e, "Não foi possível carregar o histórico."));
    } finally {
      if (req === reqRef.current) setCarregando(false);
    }
  }, [filtros, pagina]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  const exportar = async () => {
    setExportando(true);
    try {
      const blob = await exportarHistorico(paraParams(filtros));
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `disponibilidade_${filtros.de}_a_${filtros.ate}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível exportar", message: friendlyApiError(e) });
    } finally {
      setExportando(false);
    }
  };

  const tz = dados?.fuso?.timezone || tzEquipe;
  const paginas = Math.max(1, Math.ceil((dados?.total || 0) / POR_PAGINA));

  return (
    <>
      <FiltrosPeriodo equipe={equipe} filtros={filtros} onMudar={(f) => { setFiltros(f); setPagina(1); }} tipos={TIPOS}>
        {podeExportar ? (
          <button type="button" className="dsp-btn" onClick={exportar} disabled={exportando || !dados?.total}>
            <IconDownload size={16} stroke={1.8} aria-hidden="true" /> {exportando ? "Exportando…" : "Exportar CSV"}
          </button>
        ) : null}
      </FiltrosPeriodo>

      {erro ? (
        <div className="dsp-vazio" role="alert">
          <strong>{erro}</strong>
          <button type="button" className="dsp-btn" onClick={() => void carregar()}>Tentar novamente</button>
        </div>
      ) : !dados ? (
        <div className="dspa-esqueleto" aria-busy="true" aria-label="Carregando">{[0, 1, 2, 3].map((i) => <span key={i} className="dsp-sk dspa-sk-linha" />)}</div>
      ) : dados.itens.length === 0 ? (
        <div className="dsp-vazio" role="status"><strong>Nenhuma ausência no período</strong><span>Altere o período ou os filtros.</span></div>
      ) : (
        <div className="dspa-tabela-caixa" aria-busy={carregando}>
          <table className="dspa-tabela">
            <caption className="dspa-so-leitor">Histórico de ausências</caption>
            <thead>
              <tr>
                {["Atendente", "Ausência", "Saiu e voltou", "Duração", "Clientes", "Como terminou"].map((h) => <th key={h} scope="col">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {dados.itens.map((l) => (
                <tr key={l.id}>
                  <td className="dspa-col-nome"><span className="dspa-nome"><strong>{l.usuario_nome}</strong><small>{l.departamento_nome || "Sem departamento"}</small></span></td>
                  <td data-rotulo="Ausência">
                    <div className="dspa-celula">
                      <StatusSelo tipo={l.tipo} rotulo={l.tipo_rotulo} cor={l.cor || TIPO_POR_ID[l.tipo]?.cor || "cinza"} />
                      <small>{l.origem === "automatica" ? "Começou sozinha" : l.origem === "gestor" ? `Iniciada por ${l.iniciado_por}` : "Iniciada pelo atendente"}</small>
                    </div>
                  </td>
                  <td data-rotulo="Saiu e voltou" className="dspa-num">
                    <div className="dspa-celula">
                      <span>{formatarDataHora(l.inicio, tz)} → {l.fim ? formatarRetorno(l.fim, tz, new Date(l.inicio).getTime()) : "em andamento"}</span>
                      <small>{l.retorno_previsto ? `Previsto ${formatarRetorno(l.retorno_previsto, tz, new Date(l.inicio).getTime())}` : "Sem previsão"}{atraso(l)}</small>
                    </div>
                  </td>
                  <td data-rotulo="Duração" className="dspa-num">
                    <div className="dspa-celula">
                      <span>{formatarMinutos(l.duracao_min)}</span>
                      {l.prorrogacoes ? <small>prorrogou {l.prorrogacoes === 1 ? "1 vez" : `${l.prorrogacoes} vezes`} (+{formatarMinutos(l.minutos_prorrogados)})</small> : null}
                    </div>
                  </td>
                  <td data-rotulo="Clientes" className="dspa-num">
                    <div className="dspa-celula">
                      <span>{l.clientes_mensagens === 0 ? <span className="dspa-vazio-celula">Nenhum escreveu</span> : l.clientes_mensagens === 1 ? "1 escreveu" : `${l.clientes_mensagens} escreveram`}</span>
                      {l.clientes_mensagens ? <small>{l.respostas_enviadas === 0 ? "nenhum aviso enviado" : l.respostas_enviadas === 1 ? "1 aviso enviado" : `${l.respostas_enviadas} avisos enviados`}</small> : null}
                    </div>
                  </td>
                  <td data-rotulo="Como terminou" title={l.encerrado_por ? `Por ${l.encerrado_por}` : undefined}>{l.motivo_fim || <span className="dspa-vazio-celula">Em andamento</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dados && paginas > 1 ? (
        <nav className="dspa-paginacao" aria-label="Paginação do histórico">
          <button type="button" className="dsp-btn dsp-btn--pequeno" disabled={pagina <= 1 || carregando} onClick={() => setPagina(pagina - 1)}>Anterior</button>
          <span>Página {pagina} de {paginas} · {dados.total} registros</span>
          <button type="button" className="dsp-btn dsp-btn--pequeno" disabled={pagina >= paginas || carregando} onClick={() => setPagina(pagina + 1)}>Próxima</button>
        </nav>
      ) : null}
    </>
  );
}
