import { useCallback, useEffect, useRef, useState } from "react";
import { IconAlertTriangle, IconChartBar, IconClockPause, IconFileInvoice, IconMessageCheck, IconMessageForward, IconPlugConnectedX, IconSettings } from "@tabler/icons-react";
import { getEstado } from "../../api/followupService";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { useFollowupStore } from "./followupStore";
import { formatarDuracao } from "./followupFormat";
import FollowupPainel from "./FollowupPainel";
import FollowupConfig from "./FollowupConfig";
import "./followup.css";

const ehCancelado = (e) => e?.code === "ERR_CANCELED" || e?.name === "CanceledError" || e?.name === "AbortError";

/** O caminho de um orçamento, com os valores REAIS desta empresa. */
function Caminho({ estado }) {
  const { config } = estado;
  const real = config.modo_efetivo === "real";
  const passos = [
    { icon: IconFileInvoice, titulo: "Orçamento enviado", texto: "com entrega confirmada" },
    { icon: IconClockPause, titulo: formatarDuracao(config.espera_min), texto: config.somente_horario_comercial ? "e só em horário comercial" : "a qualquer hora" },
    { icon: real ? IconMessageForward : IconChartBar, titulo: real ? "Uma mensagem" : "Simulação", texto: real ? "se o cliente não respondeu" : "registra, sem enviar nada" },
    { icon: IconMessageCheck, titulo: "Cliente respondeu?", texto: "cancela e avisa o vendedor" },
  ];
  return (
    <ol className={`fup-caminho${config.ativo && estado.servidor_ligado ? " is-on" : ""}`}>
      {passos.map(({ icon: Icon, titulo, texto }, i) => (
        <li key={titulo} style={{ "--i": i }}>
          <span className="fup-caminho-icone" aria-hidden="true">
            <Icon size={18} stroke={1.8} />
          </span>
          <strong>{titulo}</strong>
          <small>{texto}</small>
        </li>
      ))}
    </ol>
  );
}

function situacao(estado) {
  const { config, servidor_ligado: servidor } = estado;
  if (!servidor) return { tom: "neutro", rotulo: "Desligado no servidor", frase: "A equipe técnica ainda não ligou o Follow-up Inteligente neste servidor. Nada é acompanhado nem enviado." };
  if (!config.ativo) return { tom: "neutro", rotulo: "Desativado", frase: "Nenhum orçamento está sendo acompanhado." };
  if (config.modo_efetivo === "real") return { tom: "ok", rotulo: "Ativo", frase: "Orçamentos sem resposta recebem uma mensagem automática, uma única vez." };
  return { tom: "violet", rotulo: "Em observação", frase: "Os orçamentos são acompanhados e você vê o que seria enviado. Nenhuma mensagem sai para o cliente." };
}

/** Avisos que impedem o funcionamento, do mais grave ao menos. */
function pendencias(estado) {
  if (!estado.config.ativo || !estado.servidor_ligado) return [];
  const out = [];
  if (estado.participantes_ativos === 0) out.push("Nenhum atendente participa. Escolha quem participa em Configurações.");
  if (estado.config.somente_horario_comercial && estado.horario && !estado.horario.aberto) out.push("O horário comercial da empresa está todo fechado. Nada será enviado.");
  if (!estado.horario) out.push("Não foi possível ler o horário da empresa. O acompanhamento fica parado até normalizar.");
  if (estado.config.modo === "real" && !estado.envio_real_liberado) out.push("O envio real não está liberado para esta empresa. Funcionando em observação.");
  return out;
}

/** Aba "Follow-up Inteligente" em Integrações → Icthus. */
export default function FollowupTab({ onAbrirConversa }) {
  const [estado, setEstado] = useState(null);
  const [erro, setErro] = useState("");
  const [indisponivel, setIndisponivel] = useState(false);
  const [secao, setSecao] = useState("painel");
  const [alterado, setAlterado] = useState(false);
  const tick = useFollowupStore((s) => s.tick);
  const abortRef = useRef(null);

  const carregar = useCallback(async () => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const r = await getEstado({ signal: ac.signal });
      if (ac.signal.aborted) return;
      setEstado(r);
      setErro("");
      setIndisponivel(false);
    } catch (e) {
      if (ehCancelado(e) || ac.signal.aborted) return;
      // 404 = backend ainda sem a rota (front publicado antes): estado, não erro.
      if (e?.response?.status === 404) setIndisponivel(true);
      else setErro(friendlyApiError(e, "Não foi possível carregar o Follow-up Inteligente."));
    }
  }, []);

  useEffect(() => {
    void carregar();
    return () => abortRef.current?.abort();
  }, [carregar]);

  // Outra pessoa mudou a configuração ou algo aconteceu: confere sem piscar a tela.
  useEffect(() => {
    if (!tick) return undefined;
    const t = setTimeout(() => void carregar(), 700);
    return () => clearTimeout(t);
  }, [tick, carregar]);

  const trocarSecao = (s) => {
    if (s === secao) return;
    if (alterado && !window.confirm("Há alterações não salvas nas configurações. Sair sem salvar?")) return;
    setAlterado(false);
    setSecao(s);
  };

  if (indisponivel || (estado && !estado.instalado)) {
    return (
      <div className="intg-card intg-state">
        <span className="intg-state-art" aria-hidden="true">
          <IconPlugConnectedX size={26} stroke={1.6} />
        </span>
        <strong>O Follow-up Inteligente ainda não está instalado</strong>
        <p>A atualização do servidor precisa ser concluída pela equipe técnica. Nenhuma outra função é afetada.</p>
      </div>
    );
  }
  if (!estado && erro) {
    return (
      <div className="intg-card intg-state intg-state--erro" role="alert">
        <IconAlertTriangle size={22} aria-hidden="true" />
        <p>{erro}</p>
        <button type="button" className="intg-btn intg-btn--soft" onClick={() => void carregar()}>
          Tentar de novo
        </button>
      </div>
    );
  }
  if (!estado) {
    return (
      <div className="fup" aria-busy="true" aria-label="Carregando o Follow-up Inteligente">
        <div className="intg-card">
          <div className="intg-skel fup-skel-topo" />
        </div>
        <div className="fup-kpis">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="intg-kpi">
              <span className="intg-skel intg-skel--kpi" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  const st = situacao(estado);
  const avisos = pendencias(estado);
  const podeConfigurar = estado.permissoes.configurar;

  return (
    <div className="fup">
      <section className={`intg-card fup-topo fup-topo--${st.tom}`} aria-label="Situação do Follow-up Inteligente">
        <div className="fup-topo-cab">
          <div>
            <h2>Follow-up Inteligente</h2>
            <p>{st.frase}</p>
          </div>
          <span className={`intg-pill fup-pill fup-pill--${st.tom}`}>
            <i aria-hidden="true" />
            {st.rotulo}
          </span>
        </div>
        <Caminho estado={estado} />
        {avisos.length ? (
          <ul className="fup-avisos">
            {avisos.map((a) => (
              <li key={a}>
                <IconAlertTriangle size={16} stroke={1.9} aria-hidden="true" />
                {a}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {podeConfigurar ? (
        <div className="intg-seg fup-secoes" role="tablist" aria-label="Seções do follow-up">
          <button type="button" role="tab" aria-selected={secao === "painel"} className={secao === "painel" ? "is-on" : ""} onClick={() => trocarSecao("painel")}>
            <IconChartBar size={16} stroke={1.9} aria-hidden="true" /> Acompanhamento
          </button>
          <button type="button" role="tab" aria-selected={secao === "config"} className={secao === "config" ? "is-on" : ""} onClick={() => trocarSecao("config")}>
            <IconSettings size={16} stroke={1.9} aria-hidden="true" /> Configurações
          </button>
        </div>
      ) : null}

      {secao === "config" && podeConfigurar ? (
        <FollowupConfig estado={estado} onSalvo={setEstado} onAlterado={setAlterado} />
      ) : (
        <FollowupPainel estado={estado} tick={tick} onAbrirConversa={onAbrirConversa} />
      )}
    </div>
  );
}
