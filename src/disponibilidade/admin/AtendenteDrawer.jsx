import { useCallback, useEffect, useId, useMemo, useState } from "react";
import ConfirmDialog from "../../components/feedback/ConfirmDialog";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { finalizarAusencia, getAtendente, iniciarAusenciaDe, salvarAtendente } from "../../api/disponibilidadeService";
import Dialogo, { Abas } from "../Dialogo";
import { FormHorarios, FormMensagens, LinhaSwitch } from "../FormAtendente";
import { StatusIcone, StatusSelo } from "../StatusIcone";
import { useDisponibilidadeStore } from "../disponibilidadeStore";
import { useFormAtendente } from "../useFormAtendente";
import { PainelIniciar } from "../PainelAusencia";
import { TIPOS, avisoDaAusencia, erroHorarios, formDaConfig, formatarQuando, statusDe, variaveisDesconhecidas } from "../disponibilidadeUtils";

const ABAS = [
  { id: "geral", rotulo: "Geral" },
  { id: "almoco", rotulo: "Horário de almoço" },
  { id: "mensagens", rotulo: "Mensagens" },
];
/** O gestor não depende das travas do atendente (o backend confere a permissão de gestão). */
const PODE_TUDO = { horarios: true, automatico: true, mensagens: true, resposta: true };

/** Configuração individual feita pelo gestor. */
export default function AtendenteDrawer({ id, onClose, onSalvo }) {
  const idBase = useId();
  const showToast = useNotificationStore((s) => s.showToast);
  const { dados, form, set, diff, novaLeitura, formRef } = useFormAtendente();
  const [erro, setErro] = useState("");
  const [aba, setAba] = useState("geral");
  const [salvando, setSalvando] = useState(false);
  const [descartar, setDescartar] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  /** null | 'escolher' | tipo da ausência */
  const [iniciando, setIniciando] = useState(null);
  const tick = useDisponibilidadeStore((s) => s.equipeTick);

  const carregar = useCallback(async () => {
    setErro("");
    const aplicar = novaLeitura();
    try {
      aplicar(await getAtendente(id));
    } catch (e) {
      setErro(friendlyApiError(e, "Não foi possível carregar o atendente."));
    }
  }, [id, novaLeitura]);
  // O atendente pode estar mexendo ao mesmo tempo: acompanha sem perder a edição do gestor.
  useEffect(() => {
    void carregar();
  }, [carregar, tick]);

  const erroForm = form
    ? erroHorarios(form.horarios) ||
      (TIPOS.some((t) => variaveisDesconhecidas(form.mensagens[t.id].texto, dados?.variaveis || []).length) ? "Há uma variável não reconhecida nas mensagens." : "")
    : "";

  const salvar = async () => {
    if (!diff || salvando || erroForm) return;
    setSalvando(true);
    const enviado = formRef.current;
    try {
      const resposta = await salvarAtendente(id, diff);
      novaLeitura()(resposta, enviado);
      showToast?.({ type: "success", title: "Configuração salva", message: "O atendente já vê a alteração." });
      void onSalvo?.();
      onClose();
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível salvar", message: friendlyApiError(e) });
    } finally {
      setSalvando(false);
    }
  };
  const fechar = () => (diff ? setDescartar(true) : onClose());
  const st = statusDe(dados?.sessao);
  const tz = dados?.fuso?.timezone;
  const sessao = dados?.sessao || null;
  const salvo = useMemo(() => (dados?.config ? formDaConfig(dados) : null), [dados]);

  // Ações imediatas (não dependem do Salvar): colocar em ausência e trazer de volta.
  const agir = async (fn, ok) => {
    if (ocupado) return;
    setOcupado(true);
    try {
      await fn();
      setIniciando(null);
      showToast?.({ type: "success", ...ok });
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível concluir", message: friendlyApiError(e) });
    } finally {
      setOcupado(false);
      void carregar();
      void onSalvo?.();
    }
  };

  return (
    <Dialogo
      titulo={dados?.usuario?.nome || "Atendente"}
      subtitulo={dados ? dados.usuario.departamentos.map((d) => d.nome).join(", ") || "Sem departamento" : "Carregando…"}
      lateral
      chave="disp-atendente"
      onClose={fechar}
      rodape={
        form ? (
          <>
            <span className={`dsp-rodape-info${erroForm ? " dsp-erro" : ""}`} aria-live="polite">{erroForm || (diff ? "Há alterações não salvas" : "")}</span>
            <button type="button" className="dsp-btn dsp-btn--fantasma" onClick={fechar} disabled={salvando}>Cancelar</button>
            <button type="button" className="dsp-btn dsp-btn--primario" onClick={salvar} disabled={!diff || salvando || !!erroForm}>{salvando ? "Salvando…" : "Salvar configurações"}</button>
          </>
        ) : null
      }
    >
      {erro && !form ? (
        <div className="dsp-vazio" role="alert">
          <strong>{erro}</strong>
          <button type="button" className="dsp-btn" onClick={() => void carregar()}>Tentar novamente</button>
        </div>
      ) : !form ? (
        <div className="dsp-esqueleto" aria-busy="true" aria-label="Carregando">
          {[0, 1, 2, 3].map((i) => <span key={i} className="dsp-sk dsp-sk--opcao" />)}
        </div>
      ) : (
        <>
          <Abas abas={ABAS} ativa={aba} onTrocar={setAba} rotulo="Configuração do atendente" idBase={idBase} />
          <div role="tabpanel" id={`${idBase}-painel-${aba}`} aria-labelledby={`${idBase}-aba-${aba}`} className="dsp-painel" key={aba}>
            {aba === "geral" ? (
              <>
                <section className="dspa-agora" aria-label="Status agora">
                  <div className="dspa-agora-linha">
                    <div className="dspa-celula">
                      <StatusSelo tipo={st.tipo} rotulo={st.rotulo} cor={st.cor} />
                      <small>
                        {sessao
                          ? sessao.retorno_previsto ? `Volta ${formatarQuando(sessao.retorno_previsto, tz).replace(/^hoje /, "")}` : "Sem previsão de volta"
                          : dados.proximo_almoco ? `Próximo almoço: ${formatarQuando(dados.proximo_almoco.inicio, tz)}` : "Nenhum almoço definido"}
                      </small>
                    </div>
                    {sessao ? (
                      <button type="button" className="dsp-btn dsp-btn--pequeno" disabled={ocupado} onClick={() => agir(() => finalizarAusencia(id), { title: "Ausência finalizada", message: `${dados.usuario.nome} voltou a ficar disponível.` })}>
                        Finalizar ausência
                      </button>
                    ) : dados.ativo !== false && !iniciando ? (
                      <button type="button" className="dsp-btn dsp-btn--pequeno" onClick={() => setIniciando("escolher")}>Colocar em ausência</button>
                    ) : null}
                  </div>
                  {iniciando === "escolher" ? (
                    <div className="dsp-chips">
                      {TIPOS.map((t) => (
                        <button key={t.id} type="button" className={`dsp-chip dspa-chip-tipo dsp-cor--${t.cor}`} onClick={() => setIniciando(t.id)}>
                          <StatusIcone tipo={t.id} size={15} /> {t.acao}
                        </button>
                      ))}
                      <button type="button" className="dsp-link" onClick={() => setIniciando(null)}>Cancelar</button>
                    </div>
                  ) : iniciando && !sessao ? (
                    <PainelIniciar
                      key={iniciando}
                      tipo={iniciando}
                      dados={dados}
                      agora={Date.now() + useDisponibilidadeStore.getState().offsetMs}
                      sugestao={{ rotulo: form.personalizado_rotulo, cor: form.personalizado_cor }}
                      ocupado={ocupado}
                      tz={tz}
                      trocando={false}
                      gestor
                      avisoDe={(tipo, retornoIso, rotulo) => avisoDaAusencia({ tipo, dados, form: salvo, retornoIso, rotulo })}
                      onConfirmar={(body) => agir(() => iniciarAusenciaDe(id, body), { title: "Ausência iniciada", message: "A pessoa recebeu um aviso na tela." })}
                      onCancelar={() => setIniciando("escolher")}
                    />
                  ) : null}
                </section>
                <LinhaSwitch
                  rotulo="Automações ligadas"
                  dica="Desligado: nada começa sozinho, nenhum aviso ao cliente e nenhum lembrete. Tudo o que foi configurado fica guardado."
                  checked={form.automacao_ativa}
                  onChange={(v) => set({ automacao_ativa: v })}
                />
                <LinhaSwitch
                  rotulo="Somente o gestor pode alterar"
                  dica="O atendente continua saindo e voltando quando precisar, mas não muda horários nem mensagens."
                  checked={form.bloqueado_gestor}
                  onChange={(v) => set({ bloqueado_gestor: v })}
                />
              </>
            ) : aba === "almoco" ? (
              <FormHorarios form={form} set={set} pode={PODE_TUDO} fusoLabel={dados.fuso?.timezone_label} gestor permiteAutomatico={dados.permite_automatico !== false} />
            ) : (
              <FormMensagens form={form} set={set} pode={PODE_TUDO} dados={dados} empresaNome={dados.empresa_nome} retornoAlmoco={dados.proximo_almoco?.fim} gestor />
            )}
          </div>
        </>
      )}
      <ConfirmDialog
        open={descartar}
        title="Descartar alterações?"
        confirmLabel="Descartar"
        cancelLabel="Continuar editando"
        danger
        onConfirm={() => {
          setDescartar(false);
          onClose();
        }}
        onCancel={() => setDescartar(false)}
      >
        As alterações ainda não foram salvas.
      </ConfirmDialog>
    </Dialogo>
  );
}
