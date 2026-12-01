import { useState } from "react";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { aplicarLote } from "../../api/disponibilidadeService";
import ConfirmDialog from "../../components/feedback/ConfirmDialog";
import Dialogo from "../Dialogo";
import { FormHorarios } from "../FormAtendente";
import { DIAS, TIPOS, erroHorarios, formDaConfig } from "../disponibilidadeUtils";

const PODE = { horarios: true, automatico: true, mensagens: true, resposta: true };

/** Um ajuste por vez é escolhido com a caixa de marcação: o que não está marcado não é tocado. */
const OPCOES = [
  { id: "horarios", rotulo: "Horário de almoço", dica: "Dias da semana, início e término. Substitui o horário atual." },
  { id: "modo", rotulo: "Como o almoço começa", dica: "Sozinho, no horário, ou só quando alguém iniciar." },
  { id: "resposta", rotulo: "Aviso ao cliente", dica: "Mensagem automática para quem escrever durante a ausência." },
  { id: "retorno_automatico", rotulo: "Volta ao atendimento", dica: "Sozinho no horário previsto ou só quando clicar em retornar." },
  { id: "automacao_ativa", rotulo: "Pausar ou religar as automações", dica: "Pausado: nada começa sozinho e nenhum aviso é enviado." },
  { id: "bloqueado_gestor", rotulo: "Quem pode alterar", dica: "Se o próprio atendente muda horários e mensagens." },
];

/** Aplicar a vários: 1) escolher, 2) conferir a prévia de quem muda, 3) confirmar. */
export default function LoteModal({ ids, inicial = null, onClose, onAplicado }) {
  const showToast = useNotificationStore((s) => s.showToast);
  const [marcadas, setMarcadas] = useState(() => Object.fromEntries((inicial || []).map((k) => [k, true])));
  const [mexeu, setMexeu] = useState(false);
  const [v, setV] = useState({ modo: "automatico", automacao_ativa: true, resposta_tipo: inicial ? "todos" : "almoco", resposta_ativa: true, texto: "", aplicarTexto: false, retorno_automatico: true, bloqueado_gestor: true });
  const [formH, setFormH] = useState(() => ({
    ...formDaConfig(null),
    horarios: DIAS.map((d) => ({ dia_semana: d.id, ativo: d.id >= 1 && d.id <= 5, inicio: "12:00", fim: "13:00" })),
  }));
  const [sobrescrever, setSobrescrever] = useState(false);
  const [previa, setPrevia] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [descartar, setDescartar] = useState(false);

  const alteracoes = () => {
    const a = {};
    if (marcadas.horarios) a.horarios = formH.horarios.filter((h) => h.ativo).map(({ dia_semana, inicio, fim }) => ({ dia_semana, inicio, fim, ativo: true }));
    if (marcadas.modo) a.modo = v.modo;
    if (marcadas.automacao_ativa) a.automacao_ativa = v.automacao_ativa;
    if (marcadas.retorno_automatico) a.retorno_automatico = v.retorno_automatico;
    if (marcadas.bloqueado_gestor) a.bloqueado_gestor = v.bloqueado_gestor;
    if (marcadas.resposta) {
      if (v.resposta_tipo === "todos") a.mensagens = Object.fromEntries(TIPOS.map((t) => [t.id, { ativa: v.resposta_ativa }]));
      else {
        const m = { ativa: v.resposta_ativa };
        if (v.aplicarTexto && v.texto.trim()) m.texto = v.texto.trim();
        a.mensagens = { [v.resposta_tipo]: m };
      }
    }
    return a;
  };
  const algo = Object.values(marcadas).some(Boolean);
  const erro = marcadas.horarios ? erroHorarios(formH.horarios) : "";

  const fechar = () => (algo && (mexeu || !inicial) ? setDescartar(true) : onClose());

  const enviar = async (confirmar) => {
    if (ocupado) return;
    setOcupado(true);
    try {
      const r = await aplicarLote({ usuario_ids: ids, alteracoes: alteracoes(), sobrescrever_mensagens: sobrescrever, confirmar });
      if (!confirmar) {
        setPrevia(r);
        return;
      }
      const falhas = r.falhas || [];
      showToast?.(
        falhas.length
          ? { type: "warning", title: "Aplicado com falhas", message: `${r.total} atualizado(s). Não foi possível em: ${falhas.map((f) => f.nome).join(", ")}.` }
          : { type: "success", title: "Configuração aplicada", message: r.total === 1 ? "1 atendente atualizado." : `${r.total} atendentes atualizados.` }
      );
      onAplicado();
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível aplicar", message: friendlyApiError(e) });
    } finally {
      setOcupado(false);
    }
  };

  const mudam = (previa?.previa || []).filter((p) => p.muda);
  const preservadas = (previa?.previa || []).filter((p) => p.mensagens_preservadas?.length);

  const controle = (id) => {
    if (id === "horarios") return <FormHorariosLote form={formH} set={(p) => setFormH((f) => ({ ...f, ...p }))} />;
    if (id === "resposta") {
      return (
        <div className="dspa-lote-controle">
          <div className="dspa-lote-dupla">
            <select className="dsp-input" aria-label="Tipo de ausência" value={v.resposta_tipo} onChange={(e) => setV({ ...v, resposta_tipo: e.target.value })}>
              <option value="todos">Todos os tipos de ausência</option>
              {TIPOS.map((t) => <option key={t.id} value={t.id}>{t.rotulo}</option>)}
            </select>
            <select className="dsp-input" aria-label="Aviso ao cliente" value={v.resposta_ativa ? "1" : "0"} onChange={(e) => setV({ ...v, resposta_ativa: e.target.value === "1" })}>
              <option value="1">Avisar o cliente</option>
              <option value="0">Não avisar</option>
            </select>
          </div>
          {v.resposta_tipo === "todos" ? <p className="dsp-ajuda" style={{ margin: 0 }}>Cada tipo usa o texto do atendente ou, se ele não escreveu um, o padrão da empresa.</p> : (
          <label className="dspa-check">
            <input type="checkbox" checked={v.aplicarTexto} onChange={(e) => setV({ ...v, aplicarTexto: e.target.checked })} /> Definir também o texto da mensagem
          </label>
          )}
          {v.aplicarTexto && v.resposta_tipo !== "todos" ? (
            <>
              <textarea className="dsp-input dsp-textarea" rows={4} maxLength={1000} aria-label="Texto da mensagem" placeholder="Olá, {nome_cliente}! Volto às {hora_retorno}." value={v.texto} onChange={(e) => setV({ ...v, texto: e.target.value })} />
              <label className="dspa-check">
                <input type="checkbox" checked={sobrescrever} onChange={(e) => setSobrescrever(e.target.checked)} /> Substituir também as mensagens que o atendente personalizou
              </label>
            </>
          ) : null}
        </div>
      );
    }
    const pares = {
      modo: [["automatico", "Automático: começa no horário"], ["manual", "Manual: alguém inicia"]],
      automacao_ativa: [["1", "Automações ligadas"], ["0", "Automações pausadas"]],
      retorno_automatico: [["1", "Volta sozinho no horário"], ["0", "Volta quando clicar"]],
      bloqueado_gestor: [["1", "Somente o gestor"], ["0", "Gestor e atendente"]],
    }[id];
    const valor = id === "modo" ? v.modo : v[id] ? "1" : "0";
    return (
      <div className="dspa-lote-controle">
        <select className="dsp-input" aria-label={OPCOES.find((o) => o.id === id).rotulo} value={valor} onChange={(e) => setV({ ...v, [id]: id === "modo" ? e.target.value : e.target.value === "1" })}>
          {pares.map(([val, nome]) => <option key={val} value={val}>{nome}</option>)}
        </select>
      </div>
    );
  };

  return (
    <Dialogo
      titulo="Aplicar configuração"
      subtitulo={ids.length === 1 ? "1 atendente selecionado" : `${ids.length} atendentes selecionados`}
      largura="md"
      chave="disp-lote"
      onClose={fechar}
      rodape={
        previa ? (
          <>
            <span className="dsp-rodape-info" />
            <button type="button" className="dsp-btn dsp-btn--fantasma" onClick={() => setPrevia(null)} disabled={ocupado}>Voltar</button>
            <button type="button" className="dsp-btn dsp-btn--primario" onClick={() => enviar(true)} disabled={ocupado || mudam.length === 0}>
              {ocupado ? "Aplicando…" : mudam.length === 1 ? "Confirmar para 1 atendente" : `Confirmar para ${mudam.length} atendentes`}
            </button>
          </>
        ) : (
          <>
            <span className={`dsp-rodape-info${erro ? " dsp-erro" : ""}`}>{erro || (algo ? "" : "Marque o que deve ser aplicado.")}</span>
            <button type="button" className="dsp-btn dsp-btn--fantasma" onClick={fechar}>Cancelar</button>
            <button type="button" className="dsp-btn dsp-btn--primario" onClick={() => enviar(false)} disabled={ocupado || !algo || !!erro}>{ocupado ? "Calculando…" : "Ver prévia"}</button>
          </>
        )
      }
    >
      {previa ? (
        <>
          <p className="dsp-ajuda" style={{ marginTop: 0 }}>
            {mudam.length === 0 ? "Nenhum atendente seria alterado: todos já estão com esta configuração." : "Confira quem será alterado antes de confirmar."}
          </p>
          <ul className="dspa-previa">
            {previa.previa.map((p) => (
              <li key={p.id} className={p.muda ? undefined : "is-igual"}>
                <span>
                  <strong>{p.nome}</strong>
                  <small>{p.departamentos.map((d) => d.nome).join(", ") || "Sem departamento"}</small>
                </span>
                <span>
                  {p.muda ? "Será alterado" : "Já está assim"}
                  {p.mensagens_preservadas?.length ? <small>Mensagem pessoal preservada</small> : null}
                </span>
              </li>
            ))}
          </ul>
          {preservadas.length ? <p className="dsp-ajuda">Mensagens personalizadas não serão substituídas. Para substituí-las, volte e marque a opção correspondente.</p> : null}
        </>
      ) : (
        <div className="dspa-lote" onChange={() => setMexeu(true)} onClick={(e) => { if (e.target.closest?.("button")) setMexeu(true); }}>
          {OPCOES.map((o) => (
            <div key={o.id} className={`dspa-lote-item${marcadas[o.id] ? " is-marcado" : ""}`}>
              <label className="dspa-check dspa-check--forte">
                <input type="checkbox" checked={!!marcadas[o.id]} onChange={(e) => setMarcadas((m) => ({ ...m, [o.id]: e.target.checked }))} />
                <span className="dspa-lote-rotulo">{o.rotulo}<small>{o.dica}</small></span>
              </label>
              {marcadas[o.id] ? controle(o.id) : null}
            </div>
          ))}
        </div>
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
        Nada foi aplicado aos atendentes selecionados.
      </ConfirmDialog>
    </Dialogo>
  );
}

/** Só a grade de dias do formulário completo. */
function FormHorariosLote({ form, set }) {
  return (
    <div className="dspa-lote-horarios">
      <FormHorarios form={form} set={set} pode={PODE} somenteDias />
    </div>
  );
}
