import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IconArrowBackUp, IconCopy } from "@tabler/icons-react";
import Switch from "../components/ui/Switch";
import "../components/ui/switch.css";
import {
  DIAS,
  TIPOS,
  VARIAVEL_ROTULO,
  erroHorarios,
  formatarMinutos,
  horaParaIso,
  minutosDaJanela,
  renderizarMensagem,
  replicarDiasUteis,
  variaveisDaPrevia,
  variaveisDesconhecidas,
} from "./disponibilidadeUtils";
import { StatusIcone } from "./StatusIcone";

/** Linha "rótulo + dica + interruptor". */
export function LinhaSwitch({ rotulo, dica, checked, onChange, disabled }) {
  return (
    <div className={`dsp-linha${disabled ? " is-desabilitada" : ""}`}>
      <div className="dsp-linha-texto">
        <span className="dsp-linha-rotulo">{rotulo}</span>
        {dica ? <span className="dsp-linha-dica">{dica}</span> : null}
      </div>
      <Switch checked={checked} onChange={onChange} disabled={disabled} aria-label={rotulo} />
    </div>
  );
}

/** Horário de almoço: modo, dias, lembrete e retorno. */
export function FormHorarios({ form, set, pode, fusoLabel, somenteDias = false }) {
  const idBase = useId();
  const travado = !pode.horarios;
  const erro = erroHorarios(form.horarios);
  const ativos = form.horarios.filter((h) => h.ativo);
  const editar = (dia, patch) => set({ horarios: form.horarios.map((h) => (h.dia_semana === dia ? { ...h, ...patch } : h)) });
  const automatico = form.modo === "automatico";

  return (
    <div className="dsp-form">
      {somenteDias ? null : (
      <fieldset className="dsp-grupo" disabled={travado}>
        <legend className="dsp-legenda">Modo de ativação</legend>
        <div className="dsp-modos" role="radiogroup" aria-label="Modo de ativação">
          {[
            { id: "manual", nome: "Manual", texto: "Você inicia o almoço quando quiser. Nada começa sozinho." },
            { id: "automatico", nome: "Automático", texto: "Começa no horário programado, mesmo com o navegador fechado." },
          ].map((m) => {
            const bloqueado = travado || (m.id === "automatico" && !pode.automatico && !automatico);
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={form.modo === m.id}
                className={`dsp-modo${form.modo === m.id ? " is-ativo" : ""}`}
                disabled={bloqueado}
                onClick={() => set({ modo: m.id })}
              >
                <span className="dsp-radio" aria-hidden="true" />
                <span>
                  <strong>{m.nome}</strong>
                  <small>{bloqueado && !travado ? "Desativado pelas regras da empresa." : m.texto}</small>
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>
      )}

      <fieldset className="dsp-grupo" disabled={travado}>
        {somenteDias ? null : <legend className="dsp-legenda">Dias e horários</legend>}
        <ul className="dsp-dias">
          {DIAS.map((d) => {
            const h = form.horarios.find((x) => x.dia_semana === d.id);
            const min = minutosDaJanela(h.inicio, h.fim);
            return (
              <li key={d.id} className={`dsp-dia${h.ativo ? " is-ativo" : ""}`}>
                <label className="dsp-dia-nome">
                  <input type="checkbox" checked={h.ativo} disabled={travado} onChange={(e) => editar(d.id, { ativo: e.target.checked })} />
                  <span>{d.nome}</span>
                </label>
                {h.ativo ? (
                  <>
                    <span className="dsp-dia-horas">
                      <input
                        type="time"
                        className="dsp-input dsp-input--hora"
                        aria-label={`Início do almoço de ${d.nome}`}
                        value={h.inicio}
                        disabled={travado}
                        onChange={(e) => editar(d.id, { inicio: e.target.value })}
                      />
                      <span aria-hidden="true">até</span>
                      <input
                        type="time"
                        className="dsp-input dsp-input--hora"
                        aria-label={`Término do almoço de ${d.nome}`}
                        value={h.fim}
                        disabled={travado}
                        onChange={(e) => editar(d.id, { fim: e.target.value })}
                      />
                    </span>
                    <span className="dsp-dia-duracao">
                      {Number.isFinite(min) && h.inicio !== h.fim ? formatarMinutos(min) : ""}
                      {Number.isFinite(min) && h.fim < h.inicio ? " · termina no dia seguinte" : ""}
                    </span>
                    <button
                      type="button"
                      className="dsp-link"
                      disabled={travado}
                      title={`Copiar o horário de ${d.nome} para segunda a sexta`}
                      onClick={() => set({ horarios: replicarDiasUteis(form.horarios, d.id) })}
                    >
                      <IconCopy size={14} stroke={1.8} aria-hidden="true" />
                      <span>Dias úteis</span>
                    </button>
                  </>
                ) : (
                  <span className="dsp-dia-folga">Sem almoço programado</span>
                )}
              </li>
            );
          })}
        </ul>
        {erro ? (
          <p className="dsp-erro" role="alert">{erro}</p>
        ) : (
          <p className="dsp-ajuda">
            Horários no fuso da empresa{fusoLabel ? ` (${fusoLabel})` : ""}.
            {automatico && ativos.length === 0 ? " Marque pelo menos um dia para o modo automático funcionar." : ""}
          </p>
        )}
      </fieldset>

      {somenteDias ? null : (
      <fieldset className="dsp-grupo">
        <legend className="dsp-legenda">Durante o almoço</legend>
        <LinhaSwitch
          rotulo="Enviar resposta automática"
          dica="Independe do modo: você pode estar em almoço sem avisar os clientes."
          checked={form.mensagens.almoco.ativa}
          disabled={!pode.resposta}
          onChange={(v) => set({ mensagens: { ...form.mensagens, almoco: { ...form.mensagens.almoco, ativa: v } } })}
        />
        <LinhaSwitch
          rotulo="Retornar automaticamente ao atendimento"
          dica="No horário previsto, o status volta para Disponível."
          checked={form.retorno_automatico}
          disabled={travado}
          onChange={(v) => set({ retorno_automatico: v })}
        />
        <LinhaSwitch
          rotulo="Permitir prorrogar o horário de retorno"
          checked={form.permite_prorrogar}
          disabled={travado}
          onChange={(v) => set({ permite_prorrogar: v })}
        />
        <LinhaSwitch
          rotulo="Lembrar antes do início"
          dica="Um aviso discreto na tela, com opção de iniciar agora ou adiar."
          checked={form.lembrete_ativo}
          disabled={travado}
          onChange={(v) => set({ lembrete_ativo: v })}
        />
        {form.lembrete_ativo ? (
          <div className="dsp-linha dsp-linha--sub">
            <label htmlFor={`${idBase}-antec`} className="dsp-linha-rotulo">Antecedência do lembrete</label>
            <select
              id={`${idBase}-antec`}
              className="dsp-input dsp-input--curto"
              value={form.lembrete_antecedencia_min}
              disabled={travado}
              onChange={(e) => set({ lembrete_antecedencia_min: Number(e.target.value) })}
            >
              {[...new Set([2, 5, 10, 15, 30, form.lembrete_antecedencia_min])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={n}>{n} minutos</option>
              ))}
            </select>
          </div>
        ) : null}
      </fieldset>
      )}
    </div>
  );
}

/** Mensagens por tipo de ausência, com variáveis e prévia de WhatsApp em tempo real. */
export function FormMensagens({ form, set, pode, dados, empresaNome, retornoAlmoco }) {
  const idBase = useId();
  const [tipo, setTipo] = useState("almoco");
  const areaRef = useRef(null);
  const cursorRef = useRef(null);
  const msg = form.mensagens[tipo];
  const padrao = dados.textos_padrao?.[tipo] || "";
  const variaveis = dados.variaveis || [];
  const max = dados.max_mensagem || 1000;
  const travadoTexto = !pode.mensagens;
  const tz = dados.fuso?.timezone;

  const editar = (patch) => set({ mensagens: { ...form.mensagens, [tipo]: { ...msg, ...patch } } });
  const texto = msg.texto || "";
  const efetivo = (travadoTexto ? padrao : texto.trim()) || padrao;
  const desconhecidas = variaveisDesconhecidas(texto, variaveis);

  const previa = useMemo(() => {
    const retornoIso = tipo === "almoco" && retornoAlmoco ? retornoAlmoco : horaParaIso("14:30", tz);
    return renderizarMensagem(
      efetivo,
      variaveisDaPrevia({
        tipo,
        usuario: dados.usuario,
        empresaNome,
        retornoIso,
        timezone: tz,
        exporMotivo: form.expor_motivo,
        rotulo: form.personalizado_rotulo,
      })
    );
  }, [efetivo, tipo, retornoAlmoco, tz, dados.usuario, empresaNome, form.expor_motivo, form.personalizado_rotulo]);

  /** Insere no cursor. Sem texto próprio ainda, começa a partir do padrão (o que está na tela). */
  const inserir = (nome) => {
    const el = areaRef.current;
    const base = texto || padrao;
    const temCursor = el && texto && document.activeElement === el;
    const ini = temCursor ? el.selectionStart : el && texto ? el.selectionEnd : base.length;
    const fim = temCursor ? el.selectionEnd : ini;
    const token = `{${nome}}`;
    editar({ texto: (base.slice(0, ini) + token + base.slice(fim)).slice(0, max) });
    cursorRef.current = Math.min(ini + token.length, max);
  };

  // Reposiciona o cursor no MESMO commit em que o texto muda: num rAF, quem digita rápido teria
  // o cursor puxado para trás no meio da palavra.
  useLayoutEffect(() => {
    const pos = cursorRef.current;
    const el = areaRef.current;
    if (pos == null || !el) return;
    cursorRef.current = null;
    el.focus();
    el.setSelectionRange(pos, pos);
  });

  return (
    <div className="dsp-mensagens">
      <div className="dsp-msg-tipos" role="radiogroup" aria-label="Tipo de ausência">
        {TIPOS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={t.id === tipo}
            className={`dsp-msg-tipo dsp-cor--${t.cor}${t.id === tipo ? " is-ativo" : ""}`}
            onClick={() => setTipo(t.id)}
          >
            <StatusIcone tipo={t.id} size={16} />
            <span>{t.curto}</span>
            {form.mensagens[t.id].ativa ? <span className="dsp-msg-on" title="Resposta automática ligada" aria-label="ligada" /> : null}
          </button>
        ))}
      </div>

      <div className="dsp-msg-grade">
        <div className="dsp-msg-editor">
          <LinhaSwitch
            rotulo={`Responder automaticamente em "${TIPOS.find((t) => t.id === tipo).rotulo}"`}
            dica="Uma única resposta por conversa em cada ausência, só quando o cliente escrever."
            checked={msg.ativa}
            disabled={!pode.resposta}
            onChange={(v) => editar({ ativa: v })}
          />

          <div className="dsp-campo">
            <div className="dsp-campo-topo">
              <label htmlFor={`${idBase}-texto`}>{texto.trim() && !travadoTexto ? "Sua mensagem" : "Mensagem padrão"}</label>
              {texto.trim() && !travadoTexto ? (
                <button type="button" className="dsp-link" onClick={() => editar({ texto: "" })}>
                  <IconArrowBackUp size={14} stroke={1.8} aria-hidden="true" />
                  <span>Restaurar padrão</span>
                </button>
              ) : null}
            </div>
            <textarea
              id={`${idBase}-texto`}
              ref={areaRef}
              className="dsp-input dsp-textarea"
              rows={6}
              maxLength={max}
              value={travadoTexto ? padrao : texto}
              placeholder={padrao}
              readOnly={travadoTexto}
              aria-describedby={`${idBase}-conta`}
              aria-invalid={desconhecidas.length > 0}
              onFocus={() => {
                // Começa a editar a partir do padrão, sem precisar copiar.
                if (!travadoTexto && !texto) editar({ texto: padrao });
              }}
              onBlur={() => {
                // Não mudou nada: continua usando o padrão (que pode evoluir), não uma cópia dele.
                if (!travadoTexto && texto.trim() === padrao.trim()) editar({ texto: "" });
              }}
              onChange={(e) => editar({ texto: e.target.value })}
            />
            <div className="dsp-campo-base" id={`${idBase}-conta`}>
              {travadoTexto ? (
                <span>A personalização de mensagens está desativada.</span>
              ) : desconhecidas.length ? (
                <span className="dsp-erro" role="alert">Variável não reconhecida: {desconhecidas.join(", ")}</span>
              ) : (
                <span>{texto.trim() ? "Mensagem personalizada" : "Usando o texto padrão"}</span>
              )}
              <span className="dsp-contador">{(texto || efetivo).length}/{max}</span>
            </div>
          </div>

          {!travadoTexto ? (
            <div className="dsp-variaveis" role="group" aria-label="Inserir variável">
              {variaveis.map((v) => (
                <button key={v} type="button" className="dsp-variavel" onMouseDown={(e) => e.preventDefault()} onClick={() => inserir(v)} title={`Inserir {${v}}`}>
                  {VARIAVEL_ROTULO[v] || v}
                </button>
              ))}
            </div>
          ) : null}

          <LinhaSwitch
            rotulo="Permitir revelar o motivo da ausência"
            dica="Só com isto ligado a variável “Motivo da ausência” mostra o motivo real ao cliente."
            checked={form.expor_motivo}
            disabled={!pode.resposta}
            onChange={(v) => set({ expor_motivo: v })}
          />
        </div>

        <div className="dsp-previa">
          <span className="dsp-previa-titulo">Prévia no WhatsApp</span>
          <div className="dsp-previa-tela">
            <div className="dsp-bolha dsp-bolha--cliente">Oi, tudo bem? Conseguiu ver meu pedido?<time>12:04</time></div>
            <div className="dsp-bolha dsp-bolha--nossa" aria-live="polite">{previa}<time>12:04</time></div>
          </div>
          <p className="dsp-ajuda">Cliente e horário são exemplos. Sem um dado, o texto se ajusta sozinho.</p>
        </div>
      </div>
    </div>
  );
}
