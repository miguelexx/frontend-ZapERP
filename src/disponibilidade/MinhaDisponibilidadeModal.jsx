import { useCallback, useEffect, useId, useRef, useState } from "react";
import { IconClock, IconLock, IconPlus } from "@tabler/icons-react";
import ConfirmDialog from "../components/feedback/ConfirmDialog";
import { useNotificationStore } from "../notifications/notificationStore";
import { friendlyApiError } from "../utils/friendlyApiError";
import {
  alterarRetorno,
  getMinha,
  iniciarAusencia,
  prorrogarAusencia,
  retornarAoAtendimento,
  salvarMinha,
} from "../api/disponibilidadeService";
import Dialogo, { Abas } from "./Dialogo";
import { FormHorarios, FormMensagens } from "./FormAtendente";
import { StatusIcone, StatusSelo } from "./StatusIcone";
import { useDisponibilidadeStore } from "./disponibilidadeStore";
import { useFormAtendente } from "./useFormAtendente";
import {
  CORES,
  DURACOES,
  PRORROGACOES,
  TIPOS,
  almocoServeDeRetorno,
  contagemRegressiva,
  erroHorarios,
  formatarHora,
  formatarMinutos,
  formatarRetorno,
  horaParaIso,
  statusDe,
  variaveisDesconhecidas,
} from "./disponibilidadeUtils";

const ABAS = [
  { id: "status", rotulo: "Disponibilidade" },
  { id: "almoco", rotulo: "Meu horário de almoço" },
  { id: "mensagens", rotulo: "Mensagens" },
];

/** Re-renderiza a cada segundo só enquanto há contagem na tela. */
function useAgora(ligado, offsetMs) {
  const [agora, setAgora] = useState(() => Date.now() + offsetMs);
  useEffect(() => {
    setAgora(Date.now() + offsetMs);
    if (!ligado) return undefined;
    const t = setInterval(() => setAgora(Date.now() + offsetMs), 1000);
    return () => clearInterval(t);
  }, [ligado, offsetMs]);
  return agora;
}

function Esqueleto() {
  return (
    <div className="dsp-esqueleto" aria-busy="true" aria-label="Carregando sua disponibilidade">
      <span className="dsp-sk dsp-sk--card" />
      <span className="dsp-sk dsp-sk--linha" />
      <div className="dsp-sk-grade">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className="dsp-sk dsp-sk--opcao" />
        ))}
      </div>
    </div>
  );
}

/** Card do topo: status, pessoa, retorno e contagem. */
function CardStatus({ dados, agora, tz }) {
  const sessao = dados.sessao;
  const st = statusDe(sessao);
  const conta = sessao?.retorno_previsto ? contagemRegressiva(sessao.retorno_previsto, agora) : null;
  const vencido = !!sessao?.retorno_previsto && !conta;
  const deps = (dados.usuario?.departamentos || []).map((d) => d.nome).join(", ");
  return (
    <section className={`dsp-card-status dsp-cor--${st.cor}`} aria-label="Status atual">
      <span className="dsp-card-icone"><StatusIcone tipo={st.tipo} size={24} /></span>
      <div className="dsp-card-info">
        <StatusSelo tipo={st.tipo} rotulo={st.rotulo} cor={st.cor} />
        <strong className="dsp-card-nome">{dados.usuario?.nome}</strong>
        <span className="dsp-card-sub">{deps || "Sem departamento"}</span>
      </div>
      <div className="dsp-card-retorno">
        {sessao ? (
          <>
            <span className="dsp-card-sub">{vencido ? "Retorno previsto já passou" : sessao.retorno_previsto ? "Retorno em" : "Sem horário de retorno"}</span>
            {conta ? <span className="dsp-contagem" role="timer" aria-live="off">{conta}</span> : null}
            <span className="dsp-card-sub">
              {sessao.retorno_previsto ? `Previsto para ${formatarRetorno(sessao.retorno_previsto, tz, agora)}` : `Desde ${formatarHora(sessao.inicio, tz)}`}
            </span>
          </>
        ) : dados.proximo_almoco ? (
          <>
            <span className="dsp-card-sub">Próximo almoço</span>
            <span className="dsp-contagem dsp-contagem--menor">{formatarRetorno(dados.proximo_almoco.inicio, tz, agora)}</span>
            <span className="dsp-card-sub">{dados.config.modo === "automatico" ? "Início automático" : "Início manual"}</span>
          </>
        ) : (
          <span className="dsp-card-sub">Nenhum almoço programado</span>
        )}
      </div>
    </section>
  );
}

/** Hora que já passou hoje vale para amanhã: dizer antes de confirmar. */
function DicaHora({ iso, tz, agora }) {
  if (!iso) return null;
  const texto = formatarRetorno(iso, tz, agora);
  return texto.length > 5 ? <span className="dsp-ajuda" style={{ margin: 0 }}>Amanhã, {texto}</span> : null;
}

/** Escolha de duração/retorno ao iniciar uma ausência. */
function PainelIniciar({ tipo, dados, agora, sugestao, ocupado, onConfirmar, onCancelar, trocando, tz }) {
  const idBase = useId();
  // Nome e cor são DESTA ausência (não são edição das configurações); viram a próxima sugestão.
  const [rotulo, setRotulo] = useState(sugestao.rotulo);
  const [cor, setCor] = useState(sugestao.cor);
  const almocoProgramado = tipo === "almoco" && almocoServeDeRetorno(dados.proximo_almoco, agora);
  const [modo, setModo] = useState(tipo === "almoco" ? (almocoProgramado ? "programado" : 60) : tipo === "pausa" ? 15 : 30);
  const [hora, setHora] = useState("");
  const t = TIPOS.find((x) => x.id === tipo);
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [tipo]);

  const confirmar = () => {
    const body = { tipo };
    if (typeof modo === "number") body.duracao_min = modo;
    if (modo === "hora") {
      const iso = horaParaIso(hora, tz);
      if (!iso) return;
      body.retorno_previsto = iso;
    }
    if (tipo === "personalizada") {
      body.rotulo = rotulo.trim() || undefined;
      body.cor = cor;
    }
    onConfirmar(body);
  };

  return (
    <section ref={ref} className={`dsp-iniciar dsp-cor--${tipo === "personalizada" ? cor : t.cor}`} aria-label={`Iniciar: ${t.rotulo}`}>
      <h3><StatusIcone tipo={tipo} size={18} /> {t.rotulo}</h3>
      {tipo === "personalizada" ? (
        <div className="dsp-personalizada">
          <div className="dsp-campo">
            <label htmlFor={`${idBase}-rotulo`}>Nome da ausência</label>
            <input
              id={`${idBase}-rotulo`}
              className="dsp-input"
              maxLength={40}
              placeholder="Ex.: Visita a cliente"
              value={rotulo}
              onChange={(e) => setRotulo(e.target.value)}
            />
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
      <span className="dsp-legenda" id={`${idBase}-ret`}>Quando você volta?</span>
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
        {/* Almoço programado sempre tem retorno; sem previsão faz sentido nos demais. */}
        <button type="button" role="radio" aria-checked={modo === "sem"} className={`dsp-chip${modo === "sem" ? " is-ativo" : ""}`} onClick={() => setModo("sem")} hidden={!!almocoProgramado}>
          Sem previsão
        </button>
      </div>
      {modo === "hora" ? (
        <div className="dsp-campo dsp-campo--linha">
          <label htmlFor={`${idBase}-hora`}>Horário de retorno</label>
          <input id={`${idBase}-hora`} type="time" className="dsp-input dsp-input--hora" value={hora} onChange={(e) => setHora(e.target.value)} />
          <DicaHora iso={horaParaIso(hora, tz)} tz={tz} agora={agora} />
        </div>
      ) : null}
      {trocando ? <p className="dsp-ajuda">Sua ausência atual será encerrada e substituída por esta.</p> : null}
      <div className="dsp-acoes">
        <button type="button" className="dsp-btn dsp-btn--fantasma" onClick={onCancelar} disabled={ocupado}>Voltar</button>
        <button type="button" className="dsp-btn dsp-btn--primario" onClick={confirmar} disabled={ocupado || (modo === "hora" && !horaParaIso(hora, tz))}>
          {ocupado ? "Iniciando…" : trocando ? "Trocar status" : tipo === "almoco" ? "Iniciar almoço agora" : tipo === "pausa" ? "Iniciar pausa" : "Iniciar ausência"}
        </button>
      </div>
    </section>
  );
}

/** Prorrogar / mudar o horário de retorno da ausência em andamento. */
function PainelProrrogar({ ocupado, onProrrogar, onHorario, onCancelar, pode, tz, agora }) {
  const idBase = useId();
  const [min, setMin] = useState("");
  const [hora, setHora] = useState("");
  const n = Number(min);
  const valido = Number.isInteger(n) && n >= 1 && n <= 480;
  return (
    <section className="dsp-iniciar" aria-label="Prorrogar ausência">
      <h3><IconPlus size={18} stroke={1.8} aria-hidden="true" /> Prorrogar ausência</h3>
      {pode.prorrogar ? (
        <>
          <div className="dsp-chips">
            {PRORROGACOES.map((p) => (
              <button key={p} type="button" className="dsp-chip" disabled={ocupado} onClick={() => onProrrogar(p)}>+{p} min</button>
            ))}
          </div>
          <div className="dsp-campo dsp-campo--linha">
            <label htmlFor={`${idBase}-min`}>Tempo personalizado (min)</label>
            <input id={`${idBase}-min`} type="number" inputMode="numeric" min={1} max={480} className="dsp-input dsp-input--curto" value={min} onChange={(e) => setMin(e.target.value)} />
            <button type="button" className="dsp-btn" disabled={ocupado || !valido} onClick={() => onProrrogar(n)}>Prorrogar</button>
          </div>
        </>
      ) : null}
      {pode.retorno ? (
        <div className="dsp-campo dsp-campo--linha">
          <label htmlFor={`${idBase}-hora`}>Novo horário de retorno</label>
          <input id={`${idBase}-hora`} type="time" className="dsp-input dsp-input--hora" value={hora} onChange={(e) => setHora(e.target.value)} />
          <DicaHora iso={horaParaIso(hora, tz)} tz={tz} agora={agora} />
          <button type="button" className="dsp-btn" disabled={ocupado || !horaParaIso(hora, tz)} onClick={() => onHorario(horaParaIso(hora, tz))}>Definir</button>
        </div>
      ) : null}
      <div className="dsp-acoes">
        <button type="button" className="dsp-btn dsp-btn--fantasma" onClick={onCancelar} disabled={ocupado}>Voltar</button>
      </div>
    </section>
  );
}

export default function MinhaDisponibilidadeModal({ onClose }) {
  const idBase = useId();
  const showToast = useNotificationStore((s) => s.showToast);
  const offsetMs = useDisponibilidadeStore((s) => s.offsetMs);
  const tick = useDisponibilidadeStore((s) => s.minhaTick);
  const carregarResumo = useDisponibilidadeStore((s) => s.carregar);

  const { dados, form, set: setForm, diff, novaLeitura, formRef } = useFormAtendente();
  const [erro, setErro] = useState("");
  const [aba, setAba] = useState("status");
  const [painel, setPainel] = useState(null); // null | { tipo } | 'prorrogar'
  const [ocupado, setOcupado] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [confirmarDescarte, setConfirmarDescarte] = useState(false);

  const carregar = useCallback(async () => {
    const aplicar = novaLeitura();
    try {
      aplicar(await getMinha());
      setErro("");
    } catch (e) {
      setErro(friendlyApiError(e, "Não foi possível carregar sua disponibilidade."));
    }
  }, [novaLeitura]);

  // Abre carregando e acompanha mudanças de outro aparelho, do agendador e do gestor. A edição
  // em andamento é preservada campo a campo (ver rebasearForm).
  useEffect(() => {
    void carregar();
  }, [tick, carregar]);

  const tz = dados?.fuso?.timezone;
  const agora = useAgora(!!dados?.sessao?.retorno_previsto, offsetMs);

  const executar = async (fn, sucesso) => {
    if (ocupado) return;
    setOcupado(true);
    try {
      await fn();
      setPainel(null);
      await Promise.all([carregar(), carregarResumo()]);
      if (sucesso) showToast?.({ type: "success", ...sucesso });
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível concluir", message: friendlyApiError(e, "Tente novamente.") });
      // Conflito (outro aparelho mudou): mostra o estado real.
      if (e?.response?.status === 409) void carregar();
    } finally {
      setOcupado(false);
    }
  };

  const iniciar = (body) =>
    executar(
      () => iniciarAusencia({ ...body, substituir: !!dados.sessao }),
      { title: "Ausência iniciada", message: TIPOS.find((t) => t.id === body.tipo)?.rotulo }
    );
  const retornar = () => executar(() => retornarAoAtendimento(), { title: "Você está disponível", message: "As respostas automáticas foram interrompidas." });

  const erroForm = form
    ? erroHorarios(form.horarios) ||
      (TIPOS.some((t) => variaveisDesconhecidas(form.mensagens[t.id].texto, dados?.variaveis || []).length) ? "Há uma variável não reconhecida nas mensagens." : "")
    : "";

  const salvar = async () => {
    if (!diff || salvando || erroForm) return;
    setSalvando(true);
    const enviado = formRef.current;
    try {
      const resposta = await salvarMinha(diff);
      novaLeitura()(resposta, enviado);
      showToast?.({ type: "success", title: "Configurações salvas", message: "Sua disponibilidade foi atualizada." });
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível salvar", message: friendlyApiError(e, "Confira os dados e tente novamente.") });
    } finally {
      setSalvando(false);
    }
  };

  const pode = dados?.pode || {};
  const sessao = dados?.sessao || null;
  const pronto = !!(dados?.ativo && form);
  // Sem formulário na tela (desligaram a funcionalidade) não há o que descartar: fecha direto.
  const fechar = () => (pronto && diff ? setConfirmarDescarte(true) : onClose());

  const rodape = pronto ? (
    <>
      <span className={`dsp-rodape-info${erroForm ? " dsp-erro" : ""}`} aria-live="polite">
        {erroForm || (diff ? "Há alterações não salvas" : "")}
      </span>
      <button type="button" className="dsp-btn dsp-btn--fantasma" onClick={fechar} disabled={salvando}>{diff ? "Cancelar" : "Fechar"}</button>
      <button type="button" className="dsp-btn dsp-btn--primario" onClick={salvar} disabled={!diff || salvando || !!erroForm}>
        {salvando ? "Salvando…" : "Salvar configurações"}
      </button>
    </>
  ) : null;

  return (
    <Dialogo
      titulo="Minha disponibilidade"
      subtitulo="Gerencie seus horários, ausências e respostas automáticas."
      icone={<IconClock size={20} stroke={1.7} aria-hidden="true" />}
      largura="lg"
      chave="minha-disponibilidade"
      onClose={fechar}
      rodape={rodape}
    >
      {erro && !dados ? (
        <div className="dsp-vazio" role="alert">
          <strong>{erro}</strong>
          <button type="button" className="dsp-btn" onClick={() => void carregar()}>Tentar novamente</button>
        </div>
      ) : !dados ? (
        <Esqueleto />
      ) : !pronto ? (
        <div className="dsp-vazio" role="status">
          <strong>A disponibilidade inteligente não está ativa.</strong>
          <span>Fale com o administrador da sua empresa.</span>
        </div>
      ) : (
        <>
          <CardStatus dados={dados} agora={agora} tz={tz} />

          <div className="dsp-acoes dsp-acoes--rapidas">
            {sessao ? (
              <>
                <button type="button" className="dsp-btn dsp-btn--primario" onClick={retornar} disabled={ocupado}>Retornar ao atendimento</button>
                {pode.prorrogar || pode.retorno ? (
                  <button type="button" className="dsp-btn" onClick={() => { setAba("status"); setPainel("prorrogar"); }} disabled={ocupado}>Prorrogar ausência</button>
                ) : null}
              </>
            ) : pode.manual ? (
              <>
                <button type="button" className="dsp-btn" onClick={() => { setAba("status"); setPainel({ tipo: "almoco" }); }} disabled={ocupado}>Iniciar almoço agora</button>
                <button type="button" className="dsp-btn" onClick={() => { setAba("status"); setPainel({ tipo: "pausa" }); }} disabled={ocupado}>Iniciar pausa</button>
              </>
            ) : null}
          </div>

          {pode.bloqueado_gestor ? (
            <p className="dsp-aviso-trava">
              <IconLock size={15} stroke={1.8} aria-hidden="true" /> Seus horários e mensagens são definidos pelo gestor.
            </p>
          ) : null}

          <Abas abas={ABAS} ativa={aba} onTrocar={setAba} rotulo="Seções da disponibilidade" idBase={idBase} />

          <div role="tabpanel" id={`${idBase}-painel-${aba}`} aria-labelledby={`${idBase}-aba-${aba}`} className="dsp-painel" key={aba}>
            {aba === "status" ? (
              painel === "prorrogar" && sessao ? (
                <PainelProrrogar
                  ocupado={ocupado}
                  pode={pode}
                  tz={tz}
                  agora={agora}
                  onCancelar={() => setPainel(null)}
                  onProrrogar={(n) => executar(() => prorrogarAusencia(n), { title: "Ausência prorrogada", message: `Mais ${formatarMinutos(n)}.` })}
                  onHorario={(iso) => executar(() => alterarRetorno(iso), { title: "Retorno atualizado", message: `Previsto para ${formatarRetorno(iso, tz)}.` })}
                />
              ) : painel?.tipo ? (
                <PainelIniciar
                  key={painel.tipo}
                  tipo={painel.tipo}
                  dados={dados}
                  agora={agora}
                  sugestao={{ rotulo: form.personalizado_rotulo, cor: form.personalizado_cor }}
                  ocupado={ocupado}
                  tz={tz}
                  trocando={!!sessao}
                  onConfirmar={iniciar}
                  onCancelar={() => setPainel(null)}
                />
              ) : (
                <>
                  <span className="dsp-legenda">Alterar disponibilidade</span>
                  <div className="dsp-opcoes">
                    <button
                      type="button"
                      className={`dsp-opcao dsp-cor--verde${!sessao ? " is-atual" : ""}`}
                      aria-pressed={!sessao}
                      disabled={ocupado || !sessao}
                      onClick={retornar}
                    >
                      <span className="dsp-opcao-icone"><StatusIcone tipo="disponivel" size={20} /></span>
                      <span className="dsp-opcao-texto">Disponível<small>{!sessao ? "Status atual" : "Retornar ao atendimento"}</small></span>
                    </button>
                    {TIPOS.map((t) => {
                      const atual = sessao?.tipo === t.id;
                      const cor = t.id === "personalizada" ? (atual ? sessao.cor : form.personalizado_cor) : t.cor;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={`dsp-opcao dsp-cor--${cor}${atual ? " is-atual" : ""}`}
                          aria-pressed={atual}
                          disabled={ocupado || atual || !pode.manual}
                          onClick={() => setPainel({ tipo: t.id })}
                        >
                          <span className="dsp-opcao-icone"><StatusIcone tipo={t.id} size={20} /></span>
                          <span className="dsp-opcao-texto">
                            {t.id === "personalizada" && (atual ? sessao.rotulo : form.personalizado_rotulo.trim()) ? (atual ? sessao.rotulo : form.personalizado_rotulo.trim()) : t.rotulo}
                            <small>{atual ? "Status atual" : form.mensagens[t.id].ativa ? "Com resposta automática" : "Sem resposta automática"}</small>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {!pode.manual && !sessao ? <p className="dsp-ajuda">O início manual de ausências está desativado pela empresa.</p> : null}
                </>
              )
            ) : aba === "almoco" ? (
              <FormHorarios form={form} set={setForm} pode={pode} fusoLabel={dados.fuso?.timezone_label} />
            ) : (
              <FormMensagens
                form={form}
                set={setForm}
                pode={pode}
                dados={dados}
                empresaNome={dados.empresa_nome}
                retornoAlmoco={dados.proximo_almoco?.fim}
              />
            )}
          </div>

          <ConfirmDialog
            open={confirmarDescarte && pronto}
            title="Descartar alterações?"
            confirmLabel="Descartar"
            cancelLabel="Continuar editando"
            danger
            onConfirm={() => {
              setConfirmarDescarte(false);
              onClose();
            }}
            onCancel={() => setConfirmarDescarte(false)}
          >
            As alterações que você fez ainda não foram salvas.
          </ConfirmDialog>
        </>
      )}
    </Dialogo>
  );
}
