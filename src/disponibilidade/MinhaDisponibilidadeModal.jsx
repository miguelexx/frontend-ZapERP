import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { IconClock, IconInfoCircle, IconLock } from "@tabler/icons-react";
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
import { PainelIniciar, PainelProrrogar } from "./PainelAusencia";
import { StatusIcone, StatusSelo } from "./StatusIcone";
import { useDisponibilidadeStore } from "./disponibilidadeStore";
import { useFormAtendente } from "./useFormAtendente";
import {
  TIPOS,
  avisoDaAusencia,
  contagemRegressiva,
  erroHorarios,
  formDaConfig,
  formatarHora,
  formatarMinutos,
  formatarQuando,
  formatarRetorno,
  statusDe,
  variaveisDesconhecidas,
} from "./disponibilidadeUtils";

const ABAS = [
  { id: "status", rotulo: "Agora" },
  { id: "almoco", rotulo: "Horário de almoço" },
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
function CardStatus({ dados, agora, tz, permiteAutomatico, children }) {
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
            <span className="dsp-contagem dsp-contagem--menor">{formatarQuando(dados.proximo_almoco.inicio, tz, agora)}</span>
            <span className="dsp-card-sub">{dados.proximo_almoco.adiado ? "Adiado · " : ""}{dados.config.modo === "automatico" && permiteAutomatico ? "Começa sozinho" : "Você inicia"}</span>
          </>
        ) : (
          <span className="dsp-card-sub">Nenhum almoço programado</span>
        )}
      </div>
      {children}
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
  const [tipoMensagem, setTipoMensagem] = useState("almoco");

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
  const permiteAutomatico = pode.automatico !== false;

  /** O aviso que REALMENTE sai: o que está salvo, não a edição em andamento. */
  const salvo = useMemo(() => (dados?.config ? formDaConfig(dados) : null), [dados]);
  const avisoDe = (tipo, retornoIso, rotulo) => avisoDaAusencia({ tipo, dados, form: salvo, retornoIso, rotulo });
  const podeEditarAviso = pode.resposta || pode.mensagens;
  const irParaMensagem = (tipo) => {
    setTipoMensagem(tipo);
    setAba("mensagens");
  };

  // Na aba Agora tudo é imediato: o rodapé de salvar só aparece se houver algo a salvar.
  const rodape = pronto && (aba !== "status" || diff) ? (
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
      subtitulo="Avise quando sair e o que o cliente recebe enquanto isso."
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
          <Abas abas={ABAS} ativa={aba} onTrocar={setAba} rotulo="Seções da disponibilidade" idBase={idBase} />

          {aba !== "status" && pode.bloqueado_gestor ? (
            <p className="dsp-aviso-trava">
              <IconLock size={16} stroke={1.8} aria-hidden="true" /> Seus horários e mensagens são definidos pelo gestor. Aqui você só consulta.
            </p>
          ) : null}

          <div role="tabpanel" id={`${idBase}-painel-${aba}`} aria-labelledby={`${idBase}-aba-${aba}`} className="dsp-painel" key={aba}>
            {aba === "status" ? (
              <>
                <CardStatus dados={dados} agora={agora} tz={tz} permiteAutomatico={permiteAutomatico && form.automacao_ativa}>
                  {sessao && painel !== "prorrogar" && !painel?.tipo ? (
                    <div className="dsp-card-acoes">
                      <button type="button" className="dsp-btn dsp-btn--primario" onClick={retornar} disabled={ocupado}>Retornar ao atendimento</button>
                      {pode.prorrogar || pode.retorno ? (
                        <button type="button" className="dsp-btn" onClick={() => setPainel("prorrogar")} disabled={ocupado}>{pode.prorrogar ? "Prorrogar ausência" : "Mudar retorno"}</button>
                      ) : null}
                    </div>
                  ) : null}
                </CardStatus>

                {!form.automacao_ativa ? (
                  <p className="dsp-aviso-trava">
                    <IconInfoCircle size={16} stroke={1.8} aria-hidden="true" /> O gestor pausou suas automações: o almoço não começa sozinho e o cliente não recebe aviso. Você continua podendo iniciar ausências.
                  </p>
                ) : null}

                {painel === "prorrogar" && sessao ? (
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
                    avisoDe={avisoDe}
                    onConfigurarAviso={podeEditarAviso ? irParaMensagem : null}
                    onConfirmar={iniciar}
                    onCancelar={() => setPainel(null)}
                  />
                ) : pode.manual ? (
                  <>
                    <span className="dsp-legenda">{sessao ? "Trocar para" : "Vou sair para…"}</span>
                    <div className="dsp-opcoes">
                      {TIPOS.filter((t) => sessao?.tipo !== t.id).map((t) => {
                        const nome = t.id === "personalizada" && form.personalizado_rotulo.trim() ? form.personalizado_rotulo.trim() : t.acao;
                        const avisa = salvo.automacao_ativa && salvo.mensagens[t.id].ativa;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            className={`dsp-opcao dsp-cor--${t.id === "personalizada" ? form.personalizado_cor : t.cor}`}
                            disabled={ocupado}
                            onClick={() => setPainel({ tipo: t.id })}
                          >
                            <span className="dsp-opcao-icone"><StatusIcone tipo={t.id} size={20} /></span>
                            <span className="dsp-opcao-texto">
                              {nome}
                              <small>{avisa ? "Avisa o cliente" : "Sem aviso ao cliente"}</small>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <p className="dsp-ajuda">Suas conversas continuam com você. {dados.modo_filas === "bloquear" || dados.modo_filas === "redistribuir" ? "Enquanto estiver fora, a distribuição automática não manda conversas novas para você." : "Ninguém é transferido automaticamente."}</p>
                  </>
                ) : (
                  <p className="dsp-ajuda">O início manual de ausências está desativado pela empresa.</p>
                )}
              </>
            ) : aba === "almoco" ? (
              <FormHorarios form={form} set={setForm} pode={pode} fusoLabel={dados.fuso?.timezone_label} permiteAutomatico={permiteAutomatico} />
            ) : (
              <FormMensagens
                form={form}
                set={setForm}
                pode={pode}
                dados={dados}
                empresaNome={dados.empresa_nome}
                retornoAlmoco={dados.proximo_almoco?.fim}
                tipoInicial={tipoMensagem}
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
