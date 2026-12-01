import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IconArrowBackUp, IconCopy, IconInfoCircle } from "@tabler/icons-react";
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
  resumoHorarios,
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

/** Uma linha que traduz a configuração: "Seg a Sex, 12:00–13:00 · começa sozinho · avisa o cliente". */
export function ResumoAlmoco({ form, permiteAutomatico = true }) {
  const horario = resumoHorarios(form.horarios);
  const sozinho = form.modo === "automatico" && permiteAutomatico && form.automacao_ativa;
  const itens = [
    horario || "Nenhum horário definido",
    ...(horario ? [sozinho ? "começa sozinho" : "você inicia"] : []),
    form.mensagens.almoco.ativa && form.automacao_ativa ? "avisa o cliente" : "não avisa o cliente",
    form.retorno_automatico ? "volta sozinho" : "volta quando você clicar",
  ];
  return (
    <p className="dsp-resumo" aria-live="polite">
      {itens.map((t, i) => <span key={i}>{t}</span>)}
    </p>
  );
}

/**
 * Horário de almoço, na ordem em que a pessoa pensa: 1) quando · 2) como começa · 3) o que
 * acontece durante. `gestor` mostra também as permissões, que não são do atendente.
 */
export function FormHorarios({ form, set, pode, fusoLabel, somenteDias = false, gestor = false, permiteAutomatico = true }) {
  const idBase = useId();
  const travado = !pode.horarios;
  const erro = erroHorarios(form.horarios);
  const ativos = form.horarios.filter((h) => h.ativo);
  const editar = (dia, patch) => set({ horarios: form.horarios.map((h) => (h.dia_semana === dia ? { ...h, ...patch } : h)) });
  const automatico = form.modo === "automatico";

  return (
    <div className="dsp-form">
      {somenteDias ? null : <ResumoAlmoco form={form} permiteAutomatico={permiteAutomatico} />}

      <fieldset className="dsp-grupo" disabled={travado}>
        {somenteDias ? null : (
          <div className="dsp-legenda-linha">
            <legend className="dsp-legenda">1. Quando é o almoço</legend>
            {ativos.length === 0 && !travado ? (
              <button type="button" className="dsp-link" onClick={() => set({ horarios: form.horarios.map((h) => (h.dia_semana >= 1 && h.dia_semana <= 5 ? { ...h, ativo: true, inicio: "12:00", fim: "13:00" } : h)) })}>
                Preencher seg a sex, 12:00–13:00
              </button>
            ) : null}
          </div>
        )}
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
                      <span>Repetir seg–sex</span>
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
      <fieldset className="dsp-grupo" disabled={travado}>
        <legend className="dsp-legenda">2. Como o almoço começa</legend>
        <div className="dsp-modos" role="radiogroup" aria-label="Modo de ativação">
          {[
            { id: "manual", nome: "Manual", texto: "O almoço só começa quando alguém clicar em iniciar." },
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
        {automatico && !permiteAutomatico ? (
          <p className="dsp-ajuda dsp-ajuda--alerta">A empresa desligou o início automático: por enquanto o almoço não começa sozinho.</p>
        ) : null}
        {automatico && !form.automacao_ativa ? (
          <p className="dsp-ajuda dsp-ajuda--alerta">As automações deste atendente estão pausadas: o almoço não começa sozinho.</p>
        ) : null}
      </fieldset>
      )}

      {somenteDias ? null : (
      <fieldset className="dsp-grupo">
        <legend className="dsp-legenda">3. O que acontece</legend>
        <LinhaSwitch
          rotulo="Avisar o cliente automaticamente"
          dica="Quem escrever durante o almoço recebe uma mensagem, uma única vez. O texto está na aba Mensagens."
          checked={form.mensagens.almoco.ativa}
          disabled={!pode.resposta}
          onChange={(v) => set({ mensagens: { ...form.mensagens, almoco: { ...form.mensagens.almoco, ativa: v } } })}
        />
        <LinhaSwitch
          rotulo="Voltar sozinho no horário previsto"
          dica="Vale para todas as ausências. Desligado: o status só muda quando alguém clicar em retornar."
          checked={form.retorno_automatico}
          disabled={travado}
          onChange={(v) => set({ retorno_automatico: v })}
        />
        <LinhaSwitch
          rotulo="Lembrar antes de começar"
          dica="Um aviso discreto na tela, com a opção de iniciar agora ou adiar."
          checked={form.lembrete_ativo}
          disabled={travado}
          onChange={(v) => set({ lembrete_ativo: v })}
        />
        {form.lembrete_ativo ? (
          <div className="dsp-linha dsp-linha--sub">
            <label htmlFor={`${idBase}-antec`} className="dsp-linha-rotulo">Avisar quanto antes</label>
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
        {gestor ? (
          <LinhaSwitch
            rotulo="Pode prorrogar as próprias ausências"
            dica="Desligado: só o horário combinado vale."
            checked={form.permite_prorrogar}
            onChange={(v) => set({ permite_prorrogar: v })}
          />
        ) : null}
      </fieldset>
      )}
    </div>
  );
}

/** Mensagens por tipo de ausência, com variáveis e prévia de WhatsApp em tempo real. */
/**
 * `modelo` = mensagens padrão da empresa (só o texto: ligar/desligar é de cada atendente).
 */
export function FormMensagens({ form, set, pode, dados, empresaNome, retornoAlmoco, tipoInicial = "almoco", modelo = false, gestor = false }) {
  const idBase = useId();
  const [tipo, setTipo] = useState(tipoInicial);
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
  // Empresa só com texto padrão: o texto próprio fica guardado, mas não é enviado.
  const soPadrao = !modelo && dados.permite_mensagens_proprias === false;
  const efetivo = (soPadrao ? "" : texto.trim()) || padrao;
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

  const ligadas = TIPOS.filter((t) => form.mensagens[t.id].ativa).length;
  const todas = (ativa) => set({ mensagens: Object.fromEntries(TIPOS.map((t) => [t.id, { ...form.mensagens[t.id], ativa }])) });

  return (
    <div className="dsp-mensagens">
      {modelo ? null : (
        <div className="dsp-msg-topo">
          <p className="dsp-ajuda" style={{ margin: 0 }}>
            {ligadas === 0
              ? "Nenhuma ausência avisa o cliente. Escolha um tipo e ligue o aviso."
              : ligadas === TIPOS.length
                ? "Todas as ausências avisam o cliente."
                : `${ligadas} de ${TIPOS.length} tipos de ausência avisam o cliente.`}
          </p>
          {pode.resposta ? (
            <button type="button" className="dsp-link" onClick={() => todas(ligadas !== TIPOS.length)}>
              {ligadas === TIPOS.length ? "Desligar em todas" : "Ligar em todas"}
            </button>
          ) : null}
        </div>
      )}
      {!modelo && !form.automacao_ativa ? (
        <p className="dsp-aviso-trava"><IconInfoCircle size={16} stroke={1.8} aria-hidden="true" /> As automações estão pausadas pelo gestor: nenhum aviso é enviado até ele religar.</p>
      ) : null}
      {soPadrao && !travadoTexto ? (
        <p className="dsp-aviso-trava"><IconInfoCircle size={16} stroke={1.8} aria-hidden="true" /> A empresa usa só as mensagens padrão: o texto individual fica guardado, mas não é enviado.</p>
      ) : null}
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
            {modelo
              ? (form.mensagens[t.id].texto || "").trim() ? <small className="dsp-msg-estado">editada</small> : null
              : <small className={`dsp-msg-estado${form.mensagens[t.id].ativa ? " is-on" : ""}`}>{form.mensagens[t.id].ativa ? "ligado" : "desligado"}</small>}
          </button>
        ))}
      </div>

      <div className="dsp-msg-grade">
        <div className="dsp-msg-editor">
          {modelo ? null : (
          <LinhaSwitch
            rotulo={`Avisar o cliente em "${TIPOS.find((t) => t.id === tipo).rotulo}"`}
            dica="Uma única mensagem por conversa em cada ausência, só quando o cliente escrever."
            checked={msg.ativa}
            disabled={!pode.resposta}
            onChange={(v) => editar({ ativa: v })}
          />
          )}

          <div className="dsp-campo">
            <div className="dsp-campo-topo">
              <label htmlFor={`${idBase}-texto`}>{modelo ? (texto.trim() ? "Texto da empresa" : "Texto padrão do sistema") : texto.trim() && !travadoTexto ? (gestor ? "Mensagem do atendente" : "Sua mensagem") : "Mensagem padrão"}</label>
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
              value={travadoTexto ? efetivo : texto}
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
                <span>{soPadrao ? "O texto é definido pela empresa." : "Você não pode alterar este texto."}</span>
              ) : desconhecidas.length ? (
                <span className="dsp-erro" role="alert">Variável não reconhecida: {desconhecidas.join(", ")}</span>
              ) : (
                <span>{texto.trim() ? (modelo ? "Usado por quem não escreveu um texto próprio" : "Mensagem personalizada") : "Clique no texto para editar"}</span>
              )}
              <span className="dsp-contador">{(travadoTexto ? efetivo : texto || efetivo).length}/{max}</span>
            </div>
          </div>

          {!travadoTexto ? (
            <div className="dsp-variaveis" role="group" aria-label="Inserir variável">
              <span className="dsp-variaveis-rotulo">Inserir no texto:</span>
              {variaveis.map((v) => (
                <button key={v} type="button" className="dsp-variavel" onMouseDown={(e) => e.preventDefault()} onClick={() => inserir(v)} title={`Inserir {${v}}`}>
                  {VARIAVEL_ROTULO[v] || v}
                </button>
              ))}
            </div>
          ) : null}

          {modelo ? null : (
          <LinhaSwitch
            rotulo="Mostrar o motivo real ao cliente"
            dica="Vale para o campo “Motivo da ausência”. Desligado: o cliente lê “uma ausência temporária”."
            checked={form.expor_motivo}
            disabled={!pode.resposta}
            onChange={(v) => set({ expor_motivo: v })}
          />
          )}
        </div>

        <div className="dsp-previa">
          <span className="dsp-previa-titulo">O cliente vê assim</span>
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
