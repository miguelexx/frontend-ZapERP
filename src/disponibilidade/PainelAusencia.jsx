import { useEffect, useId, useRef, useState } from "react";
import { IconInfoCircle, IconMessageCircle, IconPlus } from "@tabler/icons-react";
import { StatusIcone } from "./StatusIcone";
import {
  CORES,
  DURACOES,
  PRORROGACOES,
  TIPO_POR_ID,
  almocoServeDeRetorno,
  formatarHora,
  formatarMinutos,
  formatarRetorno,
  horaParaIso,
} from "./disponibilidadeUtils";

/** Hora que já passou hoje vale para amanhã: dizer antes de confirmar. */
function DicaHora({ iso, tz, agora }) {
  if (!iso) return null;
  const texto = formatarRetorno(iso, tz, agora);
  return texto.length > 5 ? <span className="dsp-ajuda" style={{ margin: 0 }}>Amanhã, {texto}</span> : null;
}

/** O que o cliente recebe nesta ausência — dito ANTES de confirmar. */
function AvisoAoCliente({ aviso, onConfigurar }) {
  if (!aviso) return null;
  return (
    <div className={`dsp-recebe${aviso.texto ? " is-ligado" : ""}`}>
      {aviso.texto ? <IconMessageCircle size={17} stroke={1.8} aria-hidden="true" /> : <IconInfoCircle size={17} stroke={1.8} aria-hidden="true" />}
      <div>
        <strong>{aviso.texto ? "Quem escrever recebe, uma única vez:" : aviso.motivo}</strong>
        {aviso.texto ? <p>{aviso.texto}</p> : null}
        {onConfigurar ? (
          <button type="button" className="dsp-link" onClick={onConfigurar}>{aviso.texto ? "Alterar mensagem" : "Ligar aviso ao cliente"}</button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Início de uma ausência (a própria ou a de um atendente, pelo gestor): quando volta e o que o
 * cliente recebe. `avisoDe(retornoIso)` devolve { texto } ou { motivo }.
 */
export function PainelIniciar({ tipo, dados, agora, sugestao, ocupado, onConfirmar, onCancelar, trocando, tz, avisoDe, onConfigurarAviso, gestor = false }) {
  const idBase = useId();
  // Nome e cor são DESTA ausência (não são edição das configurações); viram a próxima sugestão.
  const [rotulo, setRotulo] = useState(sugestao.rotulo);
  const [cor, setCor] = useState(sugestao.cor);
  const almocoProgramado = tipo === "almoco" && almocoServeDeRetorno(dados.proximo_almoco, agora);
  const [modo, setModo] = useState(tipo === "almoco" ? (almocoProgramado ? "programado" : 60) : tipo === "pausa" ? 15 : 30);
  const [hora, setHora] = useState("");
  const t = TIPO_POR_ID[tipo];
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [tipo]);

  const retornoIso =
    typeof modo === "number" ? new Date(agora + modo * 60000).toISOString()
      : modo === "hora" ? horaParaIso(hora, tz)
        : modo === "programado" && almocoProgramado
          // Começou antes do horário: vale a DURAÇÃO do almoço (mesma regra do servidor).
          ? new Date(dados.proximo_almoco.inicio).getTime() > agora
            ? new Date(agora + new Date(dados.proximo_almoco.fim).getTime() - new Date(dados.proximo_almoco.inicio).getTime()).toISOString()
            : dados.proximo_almoco.fim
          : null;

  const confirmar = () => {
    const body = { tipo };
    if (typeof modo === "number") body.duracao_min = modo;
    else if (modo === "hora") {
      if (!retornoIso) return;
      body.retorno_previsto = retornoIso;
    } else if (modo === "sem" && tipo === "almoco") body.sem_previsao = true;
    if (tipo === "personalizada") {
      body.rotulo = rotulo.trim() || undefined;
      body.cor = cor;
    }
    onConfirmar(body);
  };
  const acao = trocando ? "Trocar status" : tipo === "almoco" ? "Iniciar almoço agora" : tipo === "pausa" ? "Iniciar pausa" : "Iniciar ausência";

  return (
    <section ref={ref} className={`dsp-iniciar dsp-cor--${tipo === "personalizada" ? cor : t.cor}`} aria-label={`Iniciar: ${t.rotulo}`}>
      <h3><StatusIcone tipo={tipo} size={18} /> {t.rotulo}</h3>
      {tipo === "personalizada" ? (
        <div className="dsp-personalizada">
          <div className="dsp-campo">
            <label htmlFor={`${idBase}-rotulo`}>Nome da ausência</label>
            <input id={`${idBase}-rotulo`} className="dsp-input" maxLength={40} placeholder="Ex.: Visita a cliente" value={rotulo} onChange={(e) => setRotulo(e.target.value)} />
          </div>
          <div className="dsp-cores" role="radiogroup" aria-label="Cor">
            {CORES.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={cor === c.id}
                aria-label={c.nome}
                title={c.nome}
                className={`dsp-cor-opcao dsp-cor--${c.id}${cor === c.id ? " is-ativa" : ""}`}
                onClick={() => setCor(c.id)}
              />
            ))}
          </div>
        </div>
      ) : null}
      <span className="dsp-legenda" id={`${idBase}-ret`}>{gestor ? "Quando volta?" : "Quando você volta?"}</span>
      <div className="dsp-chips" role="radiogroup" aria-labelledby={`${idBase}-ret`}>
        {almocoProgramado ? (
          <button type="button" role="radio" aria-checked={modo === "programado"} className={`dsp-chip${modo === "programado" ? " is-ativo" : ""}`} onClick={() => setModo("programado")}>
            Horário programado ({formatarHora(dados.proximo_almoco.inicio, tz)}–{formatarHora(dados.proximo_almoco.fim, tz)})
          </button>
        ) : null}
        {DURACOES.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={modo === n} className={`dsp-chip${modo === n ? " is-ativo" : ""}`} onClick={() => setModo(n)}>
            {formatarMinutos(n)}
          </button>
        ))}
        <button type="button" role="radio" aria-checked={modo === "hora"} className={`dsp-chip${modo === "hora" ? " is-ativo" : ""}`} onClick={() => setModo("hora")}>
          Escolher horário
        </button>
        <button type="button" role="radio" aria-checked={modo === "sem"} className={`dsp-chip${modo === "sem" ? " is-ativo" : ""}`} onClick={() => setModo("sem")}>
          Sem previsão
        </button>
      </div>
      {modo === "hora" ? (
        <div className="dsp-campo dsp-campo--linha">
          <label htmlFor={`${idBase}-hora`}>Horário de retorno</label>
          <input id={`${idBase}-hora`} type="time" className="dsp-input dsp-input--hora" value={hora} onChange={(e) => setHora(e.target.value)} />
          <DicaHora iso={retornoIso} tz={tz} agora={agora} />
        </div>
      ) : null}
      {modo === "sem" ? <p className="dsp-ajuda">{gestor ? "A pessoa fica" : "Você fica"} em ausência até {gestor ? "retornar" : "clicar em “Retornar ao atendimento”"}. O cliente não recebe um horário.</p> : null}

      <AvisoAoCliente aviso={avisoDe?.(tipo, retornoIso, rotulo.trim())} onConfigurar={onConfigurarAviso ? () => onConfigurarAviso(tipo) : null} />

      {trocando ? <p className="dsp-ajuda">A ausência atual será encerrada e substituída por esta.</p> : null}
      <div className="dsp-acoes">
        <button type="button" className="dsp-btn dsp-btn--fantasma" onClick={onCancelar} disabled={ocupado}>Voltar</button>
        <button type="button" className="dsp-btn dsp-btn--primario" onClick={confirmar} disabled={ocupado || (modo === "hora" && !retornoIso)}>
          {ocupado ? "Iniciando…" : acao}
        </button>
      </div>
    </section>
  );
}

/** Prorrogar / mudar o horário de retorno da ausência em andamento. */
export function PainelProrrogar({ ocupado, onProrrogar, onHorario, onCancelar, pode, tz, agora }) {
  const idBase = useId();
  const [min, setMin] = useState("");
  const [hora, setHora] = useState("");
  const n = Number(min);
  const valido = Number.isInteger(n) && n >= 1 && n <= 480;
  const iso = horaParaIso(hora, tz);
  return (
    <section className="dsp-iniciar" aria-label="Prorrogar ausência">
      <h3><IconPlus size={18} stroke={1.8} aria-hidden="true" /> {pode.prorrogar ? "Preciso de mais tempo" : "Mudar o horário de retorno"}</h3>
      {pode.prorrogar ? (
        <>
          <div className="dsp-chips">
            {PRORROGACOES.map((p) => (
              <button key={p} type="button" className="dsp-chip" disabled={ocupado} onClick={() => onProrrogar(p)}>+{p} min</button>
            ))}
          </div>
          <div className="dsp-campo dsp-campo--linha">
            <label htmlFor={`${idBase}-min`}>Outro tempo (min)</label>
            <input id={`${idBase}-min`} type="number" inputMode="numeric" min={1} max={480} className="dsp-input dsp-input--curto" value={min} onChange={(e) => setMin(e.target.value)} />
            <button type="button" className="dsp-btn" disabled={ocupado || !valido} onClick={() => onProrrogar(n)}>Prorrogar</button>
          </div>
        </>
      ) : null}
      {pode.retorno ? (
        <div className="dsp-campo dsp-campo--linha">
          <label htmlFor={`${idBase}-hora`}>Volto às</label>
          <input id={`${idBase}-hora`} type="time" className="dsp-input dsp-input--hora" value={hora} onChange={(e) => setHora(e.target.value)} />
          <DicaHora iso={iso} tz={tz} agora={agora} />
          <button type="button" className="dsp-btn" disabled={ocupado || !iso} onClick={() => onHorario(iso)}>Definir</button>
        </div>
      ) : null}
      <div className="dsp-acoes">
        <button type="button" className="dsp-btn dsp-btn--fantasma" onClick={onCancelar} disabled={ocupado}>Voltar</button>
      </div>
    </section>
  );
}
