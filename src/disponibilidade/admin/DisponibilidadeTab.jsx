import { useCallback, useEffect, useId, useRef, useState } from "react";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { getEquipe } from "../../api/disponibilidadeService";
import { useDisponibilidadeStore } from "../disponibilidadeStore";
import { Abas } from "../Dialogo";
import EquipePainel from "./EquipePainel";
import RegrasPainel from "./RegrasPainel";
import HistoricoPainel from "./HistoricoPainel";
import IndicadoresPainel from "./IndicadoresPainel";
import "../smartStatus.css";
import "../disponibilidade.css";
import "./disponibilidadeAdmin.css";

/**
 * Aba "Disponibilidade dos Atendentes" (IA / Bot / Automação). As permissões vêm do backend
 * junto com os dados (e são conferidas lá de novo): aqui só decidem o que aparece.
 */
export default function DisponibilidadeTab() {
  const idBase = useId();
  const tick = useDisponibilidadeStore((s) => s.equipeTick);
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState(null);
  const [aba, setAba] = useState("equipe");

  const seq = useRef(0);
  const parado = useRef(false);
  const [abriuRegras, setAbriuRegras] = useState(false);
  const carregar = useCallback(async () => {
    const meu = ++seq.current;
    try {
      const d = await getEquipe();
      if (meu !== seq.current) return;
      parado.current = false;
      setDados(d);
      setErro(null);
    } catch (e) {
      if (meu !== seq.current) return;
      const status = e?.response?.status;
      // Sem permissão ou servidor antigo: não fica perguntando a cada minuto.
      parado.current = status === 403 || status === 404;
      setErro({
        status,
        texto:
          status === 403
            ? "Você não tem permissão para ver a disponibilidade da equipe."
            : status === 404
              ? "A disponibilidade inteligente ainda não foi publicada no servidor."
              : friendlyApiError(e, "Não foi possível carregar a disponibilidade da equipe."),
      });
    }
  }, []);

  // Tempo real: cada mudança de disponibilidade emite um "mudou"; agrupa rajadas.
  useEffect(() => {
    const t = setTimeout(() => void carregar(), tick === 0 ? 0 : 600);
    return () => clearTimeout(t);
  }, [carregar, tick]);

  // Sem socket (rede ruim) o painel ainda se atualiza; aba em segundo plano não consulta.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible" && !parado.current) void carregar();
    }, 60_000);
    return () => clearInterval(t);
  }, [carregar]);

  const perms = dados?.permissoes || {};
  const abas = [
    { id: "equipe", rotulo: "Equipe" },
    ...(perms.historico ? [{ id: "historico", rotulo: "Histórico" }, { id: "indicadores", rotulo: "Indicadores" }] : []),
    ...(perms.regras ? [{ id: "regras", rotulo: "Configurações gerais" }] : []),
  ];
  const ativa = abas.some((a) => a.id === aba) ? aba : "equipe";
  useEffect(() => {
    if (ativa === "regras") setAbriuRegras(true);
  }, [ativa]);

  return (
    <div className="dspa">
      <header className="dspa-topo">
        <div>
          <h2>Disponibilidade dos Atendentes</h2>
          <p>Gerencie horários, pausas, respostas automáticas e acompanhe a disponibilidade da sua equipe em tempo real.</p>
        </div>
        {dados?.ativo ? <span className="dsp-selo dsp-cor--verde"><span className="dsp-selo-ponto" aria-hidden="true" /><span className="dsp-selo-texto">Smart Status ativo</span></span> : null}
        {dados && !dados.ativo ? <span className="dsp-selo dsp-cor--cinza"><span className="dsp-selo-ponto" aria-hidden="true" /><span className="dsp-selo-texto">Desativado</span></span> : null}
      </header>

      {erro && !dados ? (
        <div className="dsp-vazio" role="alert">
          <strong>{erro.texto}</strong>
          {erro.status === 403 ? null : <button type="button" className="dsp-btn" onClick={() => void carregar()}>Tentar novamente</button>}
        </div>
      ) : !dados ? (
        <div className="dspa-esqueleto" aria-busy="true" aria-label="Carregando a equipe">
          <div className="dspa-cards">{Array.from({ length: 8 }, (_, i) => <span key={i} className="dsp-sk dspa-sk-card" />)}</div>
          {[0, 1, 2, 3].map((i) => <span key={i} className="dsp-sk dspa-sk-linha" />)}
        </div>
      ) : (
        <>
          {!dados.modulo_ligado ? (
            <p className="dspa-faixa" role="status">O Smart Status está desligado no servidor. Nenhuma automação está em execução.</p>
          ) : !dados.instalado ? (
            <p className="dspa-faixa" role="status">O Smart Status ainda não está instalado no banco de dados (migration pendente). Fale com o suporte.</p>
          ) : !dados.ativo ? (
            <p className="dspa-faixa" role="status">
              O Smart Status está desativado para a empresa: nada é executado e os atendentes não veem o botão.
              {perms.regras ? (
                <button type="button" className="dsp-link" onClick={() => setAba("regras")}>Ativar em Configurações gerais</button>
              ) : null}
            </p>
          ) : null}

          <Abas abas={abas} ativa={ativa} onTrocar={setAba} rotulo="Seções" idBase={idBase} />
          <div role="tabpanel" id={`${idBase}-painel-${ativa}`} aria-labelledby={`${idBase}-aba-${ativa}`}>
            {ativa === "equipe" ? <EquipePainel dados={dados} recarregar={carregar} /> : null}
            {ativa === "historico" ? <HistoricoPainel equipe={dados} podeExportar={!!perms.exportar} /> : null}
            {ativa === "indicadores" ? <IndicadoresPainel equipe={dados} /> : null}
            {/* Montado depois de aberto: trocar de sub-aba não descarta o que está sendo editado. */}
            {perms.regras && (abriuRegras || ativa === "regras") ? (
              <div hidden={ativa !== "regras"}><RegrasPainel onSalvo={carregar} /></div>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
