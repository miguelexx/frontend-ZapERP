import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { IconClock, IconListCheck } from "@tabler/icons-react";
import { getMeusPendentes } from "../api/disponibilidadeService";
import { friendlyApiError } from "../utils/friendlyApiError";
import { getAvatarColor, avatarInitials } from "../utils/avatarColor";
import Dialogo from "./Dialogo";
import { useDisponibilidadeStore } from "./disponibilidadeStore";
import { formatarEspera } from "./disponibilidadeUtils";

/**
 * Conversas que receberam mensagem durante a ausência e ainda precisam de resposta. Lista à
 * parte de propósito: a ordem e os filtros da tela de atendimento não são tocados.
 */
export default function PendentesModal({ onClose }) {
  const navigate = useNavigate();
  const offsetMs = useDisponibilidadeStore((s) => s.offsetMs);
  const resumo = useDisponibilidadeStore((s) => s.resumo);
  const [itens, setItens] = useState(null);
  const [erro, setErro] = useState("");
  const [ordem, setOrdem] = useState("espera");
  const [agora, setAgora] = useState(() => Date.now() + offsetMs);

  const seq = useRef(0);
  const carregar = useCallback(async () => {
    const meu = ++seq.current;
    try {
      const d = await getMeusPendentes();
      if (meu !== seq.current) return;
      setItens(Array.isArray(d?.itens) ? d.itens : []);
      setErro("");
    } catch (e) {
      if (meu === seq.current) setErro(friendlyApiError(e, "Não foi possível carregar os atendimentos pendentes."));
    }
  }, []);

  // Recarrega a cada resumo novo com mudança (respondeu, transferiram, cliente escreveu de novo).
  const chave = (resumo?.pendentes || []).map((p) => `${p.conversa_id}:${p.ultima || p.desde}`).join(",");
  useEffect(() => {
    void carregar();
  }, [carregar, chave]);

  useEffect(() => {
    const t = setInterval(() => setAgora(Date.now() + offsetMs), 30_000);
    return () => clearInterval(t);
  }, [offsetMs]);

  const ordenados = useMemo(() => {
    const l = [...(itens || [])];
    l.sort((a, b) => (ordem === "espera" ? new Date(a.desde) - new Date(b.desde) : new Date(b.ultima) - new Date(a.ultima)));
    return l;
  }, [itens, ordem]);

  const abrir = (id) => {
    onClose();
    // Celular: a janela consome a própria entrada do histórico num back adiado; navegar antes
    // dele deixaria um "voltar" morto no caminho.
    const ir = () => navigate("/atendimento", { state: { openConversaId: Number(id) } });
    if (window.history.state?.waOverlay != null) setTimeout(ir, 200);
    else ir();
  };

  return (
    <Dialogo
      titulo="Atendimentos pendentes"
      subtitulo="Clientes que escreveram durante sua ausência e ainda aguardam resposta."
      icone={<IconListCheck size={20} stroke={1.7} aria-hidden="true" />}
      largura="md"
      chave="pendentes-retorno"
      onClose={onClose}
    >
      {erro && !itens ? (
        <div className="dsp-vazio" role="alert">
          <strong>{erro}</strong>
          <button type="button" className="dsp-btn" onClick={() => void carregar()}>Tentar novamente</button>
        </div>
      ) : !itens ? (
        <div className="dsp-esqueleto" aria-busy="true" aria-label="Carregando">
          {[0, 1, 2].map((i) => <span key={i} className="dsp-sk dsp-sk--opcao" />)}
        </div>
      ) : itens.length === 0 ? (
        <div className="dsp-vazio" role="status">
          <strong>Tudo em dia</strong>
          <span>Nenhum cliente está aguardando seu retorno.</span>
        </div>
      ) : (
        <>
          <div className="dsp-pend-topo">
            <span>{itens.length === 1 ? "1 conversa" : `${itens.length} conversas`}</span>
            <label>
              Ordenar por
              <select className="dsp-input dsp-input--curto" value={ordem} onChange={(e) => setOrdem(e.target.value)}>
                <option value="espera">Maior tempo de espera</option>
                <option value="recente">Mensagem mais recente</option>
              </select>
            </label>
          </div>
          <ul className="dsp-pend-lista">
            {ordenados.map((p) => (
              <li key={p.conversa_id}>
                <button type="button" className="dsp-pend" onClick={() => abrir(p.conversa_id)}>
                  <span className="dsp-avatar" style={{ background: getAvatarColor(p.nome) }} aria-hidden="true">{avatarInitials(p.nome) || "•"}</span>
                  <span className="dsp-pend-info">
                    <strong>{p.nome}</strong>
                    <small>{p.total_mensagens === 1 ? "1 mensagem" : `${p.total_mensagens} mensagens`}</small>
                  </span>
                  <span className="dsp-pend-lado">
                    <span className="dsp-selo dsp-cor--laranja"><span className="dsp-selo-ponto" aria-hidden="true" /><span className="dsp-selo-texto">Aguardando seu retorno</span></span>
                    <small><IconClock size={12} stroke={2} aria-hidden="true" /> {formatarEspera(p.desde, agora)}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Dialogo>
  );
}
