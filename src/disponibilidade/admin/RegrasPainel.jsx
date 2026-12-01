import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Switch from "../../components/ui/Switch";
import ConfirmDialog from "../../components/feedback/ConfirmDialog";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { getRegras, salvarRegras } from "../../api/disponibilidadeService";
import { LinhaSwitch } from "../FormAtendente";
import { StatusIcone } from "../StatusIcone";
import { useDisponibilidadeStore } from "../disponibilidadeStore";
import { TIPOS, VARIAVEL_ROTULO, diffRegras, variaveisDesconhecidas } from "../disponibilidadeUtils";
import "../../components/ui/switch.css";

const MODOS = [
  { id: "manter", nome: "Manter atendimentos", texto: "O atendente continua responsável e os clientes recebem o aviso, se habilitado. A distribuição não muda." },
  { id: "bloquear", nome: "Bloquear novos atendimentos", texto: "Quem está ausente não recebe conversas da distribuição automática. Se todos do setor estiverem ausentes, a conversa fica na fila do setor, visível para todos." },
  { id: "redistribuir", nome: "Redistribuição inteligente", texto: "Novos atendimentos vão para quem está disponível no setor. Se não houver ninguém, vale a distribuição original." },
];

function paraForm(c) {
  return { ...c, mensagens: Object.fromEntries(TIPOS.map((t) => [t.id, c.mensagens?.[t.id] || ""])) };
}

/** Configurações gerais da empresa (permissão disponibilidade.regras). */
export default function RegrasPainel({ onSalvo }) {
  const idBase = useId();
  const showToast = useNotificationStore((s) => s.showToast);
  const [dados, setDados] = useState(null);
  const [form, setForm] = useState(null);
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [confirmar, setConfirmar] = useState(false);
  const [tipo, setTipo] = useState("almoco");
  const tick = useDisponibilidadeStore((s) => s.equipeTick);
  const refs = useRef({ base: null, form: null, seq: 0 });
  refs.current.form = form;

  // Outro admin pode ter mudado algo: o que eu não mexi acompanha o servidor; o que mexi fica.
  const aplicar = useCallback((d, enviado = null) => {
    const novo = paraForm(d.config);
    const { form: atual } = refs.current;
    const baseAnterior = enviado || refs.current.base;
    let f = novo;
    if (atual && baseAnterior) {
      const meu = diffRegras(baseAnterior, atual);
      f = { ...novo, ...meu, mensagens: { ...novo.mensagens } };
      for (const t of Object.keys(meu.mensagens || {})) f.mensagens[t] = atual.mensagens[t];
    }
    refs.current.base = novo;
    setDados(d);
    setForm(f);
  }, []);

  const carregar = useCallback(async () => {
    setErro("");
    const meu = ++refs.current.seq;
    try {
      const d = await getRegras();
      if (meu !== refs.current.seq) return;
      aplicar(d);
    } catch (e) {
      setErro(friendlyApiError(e, "Não foi possível carregar as configurações."));
    }
  }, [aplicar]);
  useEffect(() => {
    const t = setTimeout(() => void carregar(), tick === 0 ? 0 : 600);
    return () => clearTimeout(t);
  }, [carregar, tick]);

  const mudancas = useMemo(() => (dados && form ? diffRegras(paraForm(dados.config), form) : {}), [dados, form]);
  const alterado = Object.keys(mudancas).length > 0;
  const invalida = form && TIPOS.find((t) => variaveisDesconhecidas(form.mensagens[t.id], dados.variaveis).length);
  const set = (p) => setForm((f) => ({ ...f, ...p }));

  const salvar = async () => {
    setConfirmar(false);
    setSalvando(true);
    try {
      // Só o que mudou: nunca reenviar um `ativo` antigo e religar o que outro admin desligou.
      const enviado = form;
      const d = await salvarRegras(mudancas);
      refs.current.seq += 1; // leitura pedida antes do salvar não vale mais
      aplicar(d, enviado);
      showToast?.({
        type: "success",
        title: "Configurações salvas",
        message: d.config.ativo ? "As novas regras já estão valendo." : "O Smart Status está desativado. Nenhum dado foi apagado.",
      });
      void onSalvo?.();
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível salvar", message: friendlyApiError(e) });
    } finally {
      setSalvando(false);
    }
  };
  const onSalvar = () => {
    if (!alterado || salvando || invalida) return;
    if (dados.config.ativo && !form.ativo) setConfirmar(true);
    else void salvar();
  };

  if (erro && !form) {
    return (
      <div className="dsp-vazio" role="alert">
        <strong>{erro}</strong>
        <button type="button" className="dsp-btn" onClick={() => void carregar()}>Tentar novamente</button>
      </div>
    );
  }
  if (!form) {
    return <div className="dsp-esqueleto" aria-busy="true" aria-label="Carregando">{[0, 1, 2].map((i) => <span key={i} className="dsp-sk dsp-sk--opcao" />)}</div>;
  }
  const travado = !dados.instalado;

  return (
    <div className="dspa-regras">
      <section className={`dspa-chave${form.ativo ? " is-ativa" : ""}`}>
        <div>
          <h3>Smart Status para a empresa</h3>
          <p>{form.ativo ? "Os atendentes veem o botão “Minha disponibilidade” e as automações configuradas podem rodar." : "Desativado: nenhum agendamento, resposta automática ou filtro de distribuição é executado."}</p>
        </div>
        <Switch checked={form.ativo} disabled={travado || salvando} onChange={(v) => set({ ativo: v })} aria-label="Ativar o Smart Status para a empresa" />
      </section>

      <section className="dspa-bloco">
        <h3>O que os atendentes podem fazer</h3>
        <LinhaSwitch rotulo="Configurar os próprios horários" checked={form.permite_horarios_proprios} disabled={travado} onChange={(v) => set({ permite_horarios_proprios: v })} />
        <LinhaSwitch rotulo="Personalizar as próprias mensagens" dica="Desligado: todos usam as mensagens padrão da empresa. Os textos pessoais são mantidos." checked={form.permite_mensagens_proprias} disabled={travado} onChange={(v) => set({ permite_mensagens_proprias: v })} />
        <LinhaSwitch rotulo="Iniciar ausências manualmente" checked={form.permite_manual} disabled={travado} onChange={(v) => set({ permite_manual: v })} />
        <LinhaSwitch rotulo="Ativação automática por horário" dica="Desligado: nenhum almoço começa sozinho, mesmo que o atendente tenha configurado." checked={form.permite_automatico} disabled={travado} onChange={(v) => set({ permite_automatico: v })} />
        <LinhaSwitch rotulo="Prorrogar ausências" checked={form.permite_prorrogacao} disabled={travado} onChange={(v) => set({ permite_prorrogacao: v })} />
        <LinhaSwitch rotulo="Alterar o horário previsto de retorno" checked={form.permite_alterar_retorno} disabled={travado} onChange={(v) => set({ permite_alterar_retorno: v })} />
      </section>

      <section className="dspa-bloco">
        <h3 id={`${idBase}-filas`}>Filas durante as ausências</h3>
        <div className="dspa-modos" role="radiogroup" aria-labelledby={`${idBase}-filas`}>
          {MODOS.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={form.modo_filas === m.id} className={`dsp-modo${form.modo_filas === m.id ? " is-ativo" : ""}`} disabled={travado} onClick={() => set({ modo_filas: m.id })}>
              <span className="dsp-radio" aria-hidden="true" />
              <span><strong>{m.nome}{m.id === "manter" ? " (padrão)" : ""}</strong><small>{m.texto}</small></span>
            </button>
          ))}
        </div>
        <p className="dsp-ajuda">
          Vale para a distribuição automática do chatbot (round robin ou menor carga). Com a distribuição em “fila”, a conversa já fica aberta para todo o setor. Conversas em andamento nunca são transferidas sozinhas.
        </p>
      </section>

      <section className="dspa-bloco">
        <h3>Notificações</h3>
        <LinhaSwitch rotulo="Saudar o atendente no retorno" dica="Mostra quantos clientes aguardam e o atalho para os atendimentos pendentes." checked={form.notificar_retorno} disabled={travado} onChange={(v) => set({ notificar_retorno: v })} />
        <LinhaSwitch rotulo="Alertar quando um departamento ficar sem atendentes" dica="Avisa administradores e os supervisores do departamento." checked={form.alerta_cobertura} disabled={travado} onChange={(v) => set({ alerta_cobertura: v })} />
        {form.alerta_cobertura ? (
          <div className="dsp-linha dsp-linha--sub">
            <label className="dsp-linha-rotulo" htmlFor={`${idBase}-int`}>Intervalo mínimo entre alertas do mesmo departamento</label>
            <select id={`${idBase}-int`} className="dsp-input dsp-input--curto" value={form.alerta_cobertura_intervalo_min} onChange={(e) => set({ alerta_cobertura_intervalo_min: Number(e.target.value) })}>
              {[...new Set([15, 30, 60, 120, 240, form.alerta_cobertura_intervalo_min])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n < 60 ? `${n} minutos` : n % 60 ? `${n} minutos` : n === 60 ? "1 hora" : `${n / 60} horas`}</option>)}
            </select>
          </div>
        ) : null}
      </section>

      <section className="dspa-bloco">
        <h3>SLA</h3>
        <LinhaSwitch
          rotulo="Considerar ausências na avaliação individual"
          dica="Mostra, em Indicadores, a espera média descontando o tempo em ausência. O tempo real do cliente e os indicadores atuais de SLA não mudam."
          checked={form.sla_considerar_ausencias}
          disabled={travado}
          onChange={(v) => set({ sla_considerar_ausencias: v })}
        />
      </section>

      <section className="dspa-bloco">
        <h3>Mensagens padrão da empresa</h3>
        <div className="dsp-msg-tipos" role="radiogroup" aria-label="Tipo de ausência">
          {TIPOS.map((t) => (
            <button key={t.id} type="button" role="radio" aria-checked={t.id === tipo} className={`dsp-msg-tipo dsp-cor--${t.cor}${t.id === tipo ? " is-ativo" : ""}`} onClick={() => setTipo(t.id)}>
              <StatusIcone tipo={t.id} size={16} />
              <span>{t.curto}</span>
            </button>
          ))}
        </div>
        <div className="dsp-campo">
          <div className="dsp-campo-topo">
            <label htmlFor={`${idBase}-msg`}>{form.mensagens[tipo].trim() ? "Texto da empresa" : "Usando o texto padrão do sistema"}</label>
            {form.mensagens[tipo].trim() ? (
              <button type="button" className="dsp-link" onClick={() => set({ mensagens: { ...form.mensagens, [tipo]: "" } })}>Restaurar padrão</button>
            ) : (
              <button type="button" className="dsp-link" onClick={() => set({ mensagens: { ...form.mensagens, [tipo]: dados.textos_sistema[tipo] } })}>Editar a partir do padrão</button>
            )}
          </div>
          <textarea id={`${idBase}-msg`} className="dsp-input dsp-textarea" rows={5} maxLength={dados.max_mensagem} disabled={travado} placeholder={dados.textos_sistema[tipo]} value={form.mensagens[tipo]} onChange={(e) => set({ mensagens: { ...form.mensagens, [tipo]: e.target.value } })} />
          <div className="dsp-campo-base">
            {variaveisDesconhecidas(form.mensagens[tipo], dados.variaveis).length ? (
              <span className="dsp-erro" role="alert">Variável não reconhecida: {variaveisDesconhecidas(form.mensagens[tipo], dados.variaveis).join(", ")}</span>
            ) : (
              <span>Variáveis: {dados.variaveis.map((x) => `{${x}}`).join(" ")}</span>
            )}
            <span className="dsp-contador">{form.mensagens[tipo].length}/{dados.max_mensagem}</span>
          </div>
          <span className="dspa-so-leitor">{dados.variaveis.map((x) => VARIAVEL_ROTULO[x]).join(", ")}</span>
        </div>
      </section>

      <div className="dspa-barra-salvar">
        <span className={invalida ? "dsp-erro" : undefined} aria-live="polite">{invalida ? `Há uma variável não reconhecida em ${invalida.rotulo}.` : alterado ? "Há alterações não salvas" : ""}</span>
        <button type="button" className="dsp-btn dsp-btn--fantasma" disabled={!alterado || salvando} onClick={() => setForm(paraForm(dados.config))}>Cancelar</button>
        <button type="button" className="dsp-btn dsp-btn--primario" disabled={!alterado || salvando || travado || !!invalida} onClick={onSalvar}>{salvando ? "Salvando…" : "Salvar configurações"}</button>
      </div>

      <ConfirmDialog open={confirmar} title="Desativar o Smart Status?" confirmLabel="Desativar" danger onConfirm={() => void salvar()} onCancel={() => setConfirmar(false)}>
        As ausências em andamento serão encerradas e todas as automações param imediatamente. Horários, mensagens e histórico são mantidos.
      </ConfirmDialog>
    </div>
  );
}
