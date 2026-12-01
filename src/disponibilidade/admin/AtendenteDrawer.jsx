import { useCallback, useEffect, useId, useState } from "react";
import ConfirmDialog from "../../components/feedback/ConfirmDialog";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { getAtendente, salvarAtendente } from "../../api/disponibilidadeService";
import Dialogo, { Abas } from "../Dialogo";
import { FormHorarios, FormMensagens, LinhaSwitch } from "../FormAtendente";
import { StatusSelo } from "../StatusIcone";
import { useDisponibilidadeStore } from "../disponibilidadeStore";
import { useFormAtendente } from "../useFormAtendente";
import { TIPOS, erroHorarios, statusDe, variaveisDesconhecidas } from "../disponibilidadeUtils";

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
                <div className="dsp-linha">
                  <span className="dsp-linha-rotulo">Status agora</span>
                  <StatusSelo tipo={st.tipo} rotulo={st.rotulo} cor={st.cor} />
                </div>
                <LinhaSwitch
                  rotulo="Automações deste atendente"
                  dica="Desligado: nada inicia sozinho, nenhuma resposta automática e nenhum lembrete. As configurações são mantidas."
                  checked={form.automacao_ativa}
                  onChange={(v) => set({ automacao_ativa: v })}
                />
                <LinhaSwitch
                  rotulo="Somente o gestor pode alterar"
                  dica="O atendente continua podendo iniciar e encerrar ausências, mas não muda horários nem mensagens."
                  checked={form.bloqueado_gestor}
                  onChange={(v) => set({ bloqueado_gestor: v })}
                />
              </>
            ) : aba === "almoco" ? (
              <FormHorarios form={form} set={set} pode={PODE_TUDO} fusoLabel={dados.fuso?.timezone_label} />
            ) : (
              <FormMensagens form={form} set={set} pode={PODE_TUDO} dados={dados} empresaNome={dados.empresa_nome} retornoAlmoco={dados.proximo_almoco?.fim} />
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
