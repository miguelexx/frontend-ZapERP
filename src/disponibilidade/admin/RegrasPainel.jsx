import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Switch from "../../components/ui/Switch";
import ConfirmDialog from "../../components/feedback/ConfirmDialog";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { getRegras, salvarRegras } from "../../api/disponibilidadeService";
import { FormMensagens, LinhaSwitch } from "../FormAtendente";
import { useDisponibilidadeStore } from "../disponibilidadeStore";
import { TIPOS, diffRegras, variaveisDesconhecidas } from "../disponibilidadeUtils";
import "../../components/ui/switch.css";

const MODOS = [
  { id: "manter", nome: "Manter atendimentos", texto: "O atendente continua recebendo conversas. A distribuição não muda." },
  { id: "bloquear", nome: "Bloquear novos atendimentos", texto: "Quem está ausente não recebe conversas novas. Se todos do departamento estiverem fora, a conversa fica na fila, visível para todos." },
  { id: "redistribuir", nome: "Redistribuição inteligente", texto: "Conversas novas vão para quem está disponível no departamento. Se não houver ninguém, vale a distribuição normal." },
];

function paraForm(c) {
  return { ...c, mensagens: Object.fromEntries(TIPOS.map((t) => [t.id, c.mensagens?.[t.id] || ""])) };
}

/** Explicação à esquerda, controles à direita: dá para achar o assunto sem ler os detalhes. */
function Secao({ titulo, dica, id, larga = false, children }) {
  return (
    <section className={`dspa-secao${larga ? " dspa-secao--larga" : ""}`}>
      <header>
        <h3 id={id}>{titulo}</h3>
        <p>{dica}</p>
      </header>
      <div className="dspa-secao-corpo">{children}</div>
    </section>
  );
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
  const formModelo = { automacao_ativa: true, expor_motivo: false, personalizado_rotulo: "", mensagens: Object.fromEntries(TIPOS.map((t) => [t.id, { ativa: false, texto: form.mensagens[t.id] }])) };

  return (
    <div className="dspa-regras">
      <section className={`dspa-chave${form.ativo ? " is-ativa" : ""}`}>
        <div>
          <h3>Smart Status para a empresa</h3>
          <p>{form.ativo ? "Ligado. Os atendentes veem o botão “Minha disponibilidade” e as automações podem rodar." : "Desligado. Nada é executado e os atendentes não veem o botão. Nenhum dado é apagado."}</p>
        </div>
        <Switch checked={form.ativo} disabled={travado || salvando} onChange={(v) => set({ ativo: v })} aria-label="Ativar o Smart Status para a empresa" />
      </section>

      <Secao titulo="O que o atendente pode fazer" dica="Vale para todos. Para travar uma pessoa só, use Configurar na aba Equipe.">
        <LinhaSwitch rotulo="Iniciar ausências" dica="Almoço, pausa, reunião… pelo botão no atendimento." checked={form.permite_manual} disabled={travado} onChange={(v) => set({ permite_manual: v })} />
        <LinhaSwitch rotulo="Prorrogar ausências" dica="Pedir mais tempo sem precisar do gestor." checked={form.permite_prorrogacao} disabled={travado} onChange={(v) => set({ permite_prorrogacao: v })} />
        <LinhaSwitch rotulo="Alterar o horário previsto de retorno" dica="Escolher outra hora para voltar." checked={form.permite_alterar_retorno} disabled={travado} onChange={(v) => set({ permite_alterar_retorno: v })} />
        <LinhaSwitch rotulo="Configurar os próprios horários" dica="Dias e horário do próprio almoço." checked={form.permite_horarios_proprios} disabled={travado} onChange={(v) => set({ permite_horarios_proprios: v })} />
        <LinhaSwitch rotulo="Personalizar as próprias mensagens" dica="Desligado: todos usam as mensagens padrão da empresa. Os textos pessoais ficam guardados." checked={form.permite_mensagens_proprias} disabled={travado} onChange={(v) => set({ permite_mensagens_proprias: v })} />
      </Secao>

      <Secao titulo="Automação" dica="O que o sistema faz sozinho.">
        <LinhaSwitch rotulo="Ativação automática por horário" dica="O almoço começa na hora marcada para quem escolheu o modo automático. Desligado: nenhum almoço começa sozinho." checked={form.permite_automatico} disabled={travado} onChange={(v) => set({ permite_automatico: v })} />
        <LinhaSwitch rotulo="Saudar o atendente no retorno" dica="Mostra quantos clientes esperam e o atalho para respondê-los." checked={form.notificar_retorno} disabled={travado} onChange={(v) => set({ notificar_retorno: v })} />
        <LinhaSwitch rotulo="Alertar quando um departamento ficar sem atendentes" dica="Avisa administradores e os supervisores do departamento." checked={form.alerta_cobertura} disabled={travado} onChange={(v) => set({ alerta_cobertura: v })} />
        {form.alerta_cobertura ? (
          <div className="dsp-linha dsp-linha--sub">
            <label className="dsp-linha-rotulo" htmlFor={`${idBase}-int`}>Repetir o mesmo alerta só depois de</label>
            <select id={`${idBase}-int`} className="dsp-input dsp-input--curto" value={form.alerta_cobertura_intervalo_min} disabled={travado} onChange={(e) => set({ alerta_cobertura_intervalo_min: Number(e.target.value) })}>
              {[...new Set([15, 30, 60, 120, 240, form.alerta_cobertura_intervalo_min])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n < 60 || n % 60 ? `${n} minutos` : n === 60 ? "1 hora" : `${n / 60} horas`}</option>)}
            </select>
          </div>
        ) : null}
      </Secao>

      <Secao titulo="Novas conversas durante a ausência" dica="Só a distribuição automática do chatbot muda. Conversas em andamento nunca são transferidas sozinhas." id={`${idBase}-filas`}>
        <div className="dspa-modos" role="radiogroup" aria-labelledby={`${idBase}-filas`}>
          {MODOS.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={form.modo_filas === m.id} className={`dsp-modo${form.modo_filas === m.id ? " is-ativo" : ""}`} disabled={travado} onClick={() => set({ modo_filas: m.id })}>
              <span className="dsp-radio" aria-hidden="true" />
              <span><strong>{m.nome}{m.id === "manter" ? <span className="dspa-padrao">padrão</span> : null}</strong><small>{m.texto}</small></span>
            </button>
          ))}
        </div>
      </Secao>

      <Secao titulo="Mensagens padrão" dica="Usadas por quem não escreveu um texto próprio. Ligar ou desligar o aviso é por atendente, na aba Equipe." larga>
        <FormMensagens
          modelo
          form={formModelo}
          set={(p) => set({ mensagens: Object.fromEntries(TIPOS.map((t) => [t.id, p.mensagens[t.id].texto || ""])) })}
          pode={{ mensagens: !travado, resposta: !travado }}
          dados={{ textos_padrao: dados.textos_sistema, variaveis: dados.variaveis, max_mensagem: dados.max_mensagem, usuario: { nome: "João Silva", departamentos: [{ id: 0, nome: "Atendimento" }] }, fuso: null }}
          empresaNome=""
        />
      </Secao>

      <Secao titulo="Indicadores" dica="Não muda o tempo real do cliente nem os indicadores de SLA que você já usa.">
        <LinhaSwitch
          rotulo="Considerar ausências na avaliação individual"
          dica="Mostra também, em Indicadores, a espera média descontando o tempo em ausência."
          checked={form.sla_considerar_ausencias}
          disabled={travado}
          onChange={(v) => set({ sla_considerar_ausencias: v })}
        />
      </Secao>

      {alterado || salvando ? (
        <div className="dspa-barra-salvar">
          <span className={invalida ? "dsp-erro" : undefined} aria-live="polite">{invalida ? `Há uma variável não reconhecida em ${invalida.rotulo}.` : "Há alterações não salvas"}</span>
          <button type="button" className="dsp-btn dsp-btn--fantasma" disabled={salvando} onClick={() => setForm(paraForm(dados.config))}>Cancelar</button>
          <button type="button" className="dsp-btn dsp-btn--primario" disabled={!alterado || salvando || travado || !!invalida} onClick={onSalvar}>{salvando ? "Salvando…" : "Salvar configurações"}</button>
        </div>
      ) : null}

      <ConfirmDialog open={confirmar} title="Desativar o Smart Status?" confirmLabel="Desativar" danger onConfirm={() => void salvar()} onCancel={() => setConfirmar(false)}>
        As ausências em andamento serão encerradas e todas as automações param imediatamente. Horários, mensagens e histórico são mantidos.
      </ConfirmDialog>
    </div>
  );
}
