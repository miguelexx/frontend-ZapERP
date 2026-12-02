import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconAlertTriangle, IconChecks, IconEye, IconLock, IconMessageForward, IconRestore, IconSearch, IconUsers, IconX } from "@tabler/icons-react";
import { getAtendentes, getPrevia, salvarAtendentes, salvarConfig } from "../../api/followupService";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { corDoNome, iniciais } from "../integracoesFormat";
import { diffConfig, errosConfig, formatarDuracao, formDaConfig, TEMPOS, VARIAVEL_ROTULO } from "./followupFormat";

const ehCancelado = (e) => e?.code === "ERR_CANCELED" || e?.name === "CanceledError" || e?.name === "AbortError";
const inteiro = (v) => (/^\d{1,6}$/.test(String(v).trim()) ? Number(v) : NaN);

function CampoNumero({ id, rotulo, sufixo, valor, limites, erro, ajuda, onMudar, disabled }) {
  // Texto próprio: enquanto a pessoa digita, "" não pode virar 0 na tela.
  const [txt, setTxt] = useState(String(valor ?? ""));
  useEffect(() => {
    setTxt((t) => (inteiro(t) === valor ? t : Number.isFinite(valor) ? String(valor) : t));
  }, [valor]);
  return (
    <div className="fup-campo">
      <label htmlFor={id}>{rotulo}</label>
      <span className="fup-numero">
        <input
          id={id}
          className="fup-input"
          inputMode="numeric"
          autoComplete="off"
          value={txt}
          disabled={disabled}
          aria-invalid={erro ? true : undefined}
          aria-describedby={`${id}-ajuda`}
          onChange={(e) => {
            const t = e.target.value.replace(/[^\d]/g, "").slice(0, 6);
            setTxt(t);
            onMudar(inteiro(t));
          }}
        />
        <span>{sufixo}</span>
      </span>
      <small id={`${id}-ajuda`} className={erro ? "fup-ajuda fup-ajuda--erro" : "fup-ajuda"}>
        {erro || ajuda || `De ${limites?.[0]} a ${limites?.[1]}.`}
      </small>
    </div>
  );
}

/** Prévia com o renderizador do SERVIDOR: o que se vê é o que sai. */
function usePrevia(mensagem, valida) {
  const [previa, setPrevia] = useState({ texto: "", exemplo_real: false });
  const [falhou, setFalhou] = useState(false);
  useEffect(() => {
    if (!valida) return undefined;
    const ac = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await getPrevia(mensagem, { signal: ac.signal });
        if (ac.signal.aborted) return;
        setPrevia(r);
        setFalhou(false);
      } catch (e) {
        if (!ehCancelado(e) && !ac.signal.aborted) setFalhou(true);
      }
    }, 350);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [mensagem, valida]);
  return { ...previa, falhou };
}

function Atendentes() {
  const showToast = useNotificationStore((s) => s.showToast);
  const [lista, setLista] = useState(null);
  const [base, setBase] = useState(() => new Set());
  const [sel, setSel] = useState(() => new Set());
  const [busca, setBusca] = useState("");
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  const aplicar = useCallback((r) => {
    const l = Array.isArray(r?.atendentes) ? r.atendentes : [];
    const ativos = new Set(l.filter((a) => a.ativo).map((a) => a.id));
    setLista(l);
    setBase(ativos);
    setSel(new Set(ativos));
  }, []);
  const carregar = useCallback(async () => {
    setErro("");
    try {
      aplicar(await getAtendentes());
    } catch (e) {
      setErro(friendlyApiError(e, "Não foi possível carregar os atendentes."));
    }
  }, [aplicar]);
  useEffect(() => void carregar(), [carregar]);

  const mudou = sel.size !== base.size || [...sel].some((id) => !base.has(id));
  const alternar = (id) =>
    setSel((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const salvar = async () => {
    if (salvando) return;
    setSalvando(true);
    try {
      aplicar(await salvarAtendentes([...sel]));
      showToast?.({ type: "success", title: "Atendentes atualizados", message: sel.size === 1 ? "1 atendente participa do follow-up." : `${sel.size} atendentes participam do follow-up.` });
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível salvar", message: friendlyApiError(e) });
    } finally {
      setSalvando(false);
    }
  };
  const termo = busca.trim().toLocaleLowerCase("pt-BR");
  const visiveis = (lista || []).filter((a) => !termo || a.nome.toLocaleLowerCase("pt-BR").includes(termo));
  const todos = lista?.length > 0 && sel.size === lista.length;

  return (
    <section className="intg-card" aria-labelledby="fup-atend">
      <header className="intg-card-head">
        <div>
          <h3 id="fup-atend">
            <IconUsers size={17} stroke={1.9} aria-hidden="true" /> Quem participa
          </h3>
          <p>Só os orçamentos destes atendentes são acompanhados. Ao remover alguém, os programados dele são cancelados.</p>
        </div>
        {lista ? <span className="intg-chip-num">{sel.size} de {lista.length}</span> : null}
      </header>
      {erro ? (
        <p className="intg-callout intg-callout--erro" role="alert">
          {erro}{" "}
          <button type="button" className="fup-link" onClick={() => void carregar()}>
            Tentar de novo
          </button>
        </p>
      ) : !lista ? (
        <div className="intg-skel intg-skel--list" aria-label="Carregando" />
      ) : (
        <>
          <div className="fup-atend-topo">
            <label className="intg-search">
              <IconSearch size={16} aria-hidden="true" />
              <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar atendente" aria-label="Buscar atendente" />
              {busca ? (
                <button type="button" onClick={() => setBusca("")} aria-label="Limpar busca">
                  <IconX size={14} />
                </button>
              ) : null}
            </label>
            <button type="button" className="intg-btn intg-btn--ghost" disabled={salvando} onClick={() => setSel(todos ? new Set() : new Set(lista.map((a) => a.id)))}>
              {todos ? "Remover todos" : "Marcar todos"}
            </button>
          </div>
          {visiveis.length ? (
            <ul className="fup-atend">
              {visiveis.map((a) => (
                <li key={a.id}>
                  <label className={sel.has(a.id) ? "is-on" : ""}>
                    <input type="checkbox" checked={sel.has(a.id)} disabled={salvando} onChange={() => alternar(a.id)} />
                    <span className="intg-avatar intg-avatar--sm" style={{ "--c": corDoNome(a.nome) }} aria-hidden="true">
                      {iniciais(a.nome)}
                    </span>
                    <span className="intg-ellipsis">{a.nome}</span>
                    <i aria-hidden="true" />
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="intg-muted-empty">Nenhum atendente encontrado.</p>
          )}
          {mudou ? (
            <div className="fup-acoes-linha">
              <button type="button" className="intg-btn intg-btn--ghost" disabled={salvando} onClick={() => setSel(new Set(base))}>
                Descartar
              </button>
              <button type="button" className="intg-btn intg-btn--primary" disabled={salvando} onClick={salvar}>
                {salvando ? "Salvando…" : "Salvar atendentes"}
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

export default function FollowupConfig({ estado, onSalvo, onAlterado }) {
  const showToast = useNotificationStore((s) => s.showToast);
  const base = useMemo(() => formDaConfig(estado.config), [estado.config]);
  const [form, setForm] = useState(base);
  const [salvando, setSalvando] = useState(false);
  const [confirmarAtivo, setConfirmarAtivo] = useState(null); // true = ligar, false = desligar
  const baseRef = useRef(base);
  const textoRef = useRef(null);

  // Outra pessoa salvou: campos que EU não mexi acompanham; os que mexi ficam como estão.
  useEffect(() => {
    const antes = baseRef.current;
    baseRef.current = base;
    setForm((f) => ({ ...base, ...diffConfig(antes, f) }));
  }, [base]);

  const diff = diffConfig(base, form);
  const mudou = Object.keys(diff).length > 0;
  const erros = errosConfig(form, estado.limites, estado.variaveis);
  const invalido = Object.keys(erros).length > 0;
  const previa = usePrevia(form.mensagem, !erros.mensagem);
  useEffect(() => onAlterado(mudou), [mudou, onAlterado]);
  useEffect(() => () => onAlterado(false), [onAlterado]);
  useEffect(() => {
    if (!mudou) return undefined;
    const avisar = (e) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", avisar);
    return () => window.removeEventListener("beforeunload", avisar);
  }, [mudou]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const enviar = async (corpo, ok) => {
    if (salvando) return false;
    setSalvando(true);
    try {
      const r = await salvarConfig(corpo);
      // O que foi salvo passa a ser o que o SERVIDOR gravou (ele normaliza o texto).
      setForm((f) => ({ ...f, ...Object.fromEntries(Object.keys(corpo).map((k) => [k, formDaConfig(r.config)[k]])) }));
      onSalvo(r);
      showToast?.({ type: "success", ...ok });
      return true;
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível salvar", message: friendlyApiError(e) });
      return false;
    } finally {
      setSalvando(false);
    }
  };
  const salvar = () => !invalido && void enviar(diff, { title: "Configurações salvas", message: "Valem para os próximos acompanhamentos." });
  const alternarAtivo = async () => {
    const ligar = confirmarAtivo;
    const ok = await enviar(
      { ativo: ligar },
      ligar ? { title: "Follow-up ativado", message: "Orçamentos enviados a partir de agora serão acompanhados." } : { title: "Follow-up desativado", message: "Os acompanhamentos programados foram cancelados." }
    );
    if (ok) setConfirmarAtivo(null);
  };

  const inserirVariavel = (v) => {
    const el = textoRef.current;
    const atual = form.mensagem || "";
    const ini = el?.selectionStart ?? atual.length;
    const fim = el?.selectionEnd ?? atual.length;
    const token = `{${v}}`;
    set("mensagem", atual.slice(0, ini) + token + atual.slice(fim));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(ini + token.length, ini + token.length);
    });
  };

  const tempoPronto = TEMPOS.some((t) => t.min === form.espera_min);
  const max = estado.limites.mensagem;
  const { horario } = estado;

  return (
    <div className="fup-config">
      <section className="intg-card" aria-labelledby="fup-ativar">
        <div className="fup-ativar">
          <div>
            <h3 id="fup-ativar">Acompanhar orçamentos desta empresa</h3>
            <p>{estado.config.ativo ? "Ao desativar, tudo o que está programado é cancelado." : "Só entram orçamentos enviados depois da ativação."}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={estado.config.ativo}
            aria-labelledby="fup-ativar"
            className={`fup-chave${estado.config.ativo ? " is-on" : ""}`}
            disabled={salvando || (!estado.servidor_ligado && !estado.config.ativo)}
            onClick={() => setConfirmarAtivo(!estado.config.ativo)}
          >
            <span aria-hidden="true" />
          </button>
        </div>
        {confirmarAtivo !== null ? (
          <div className="fup-confirmar" role="alertdialog" aria-label="Confirmar alteração">
            <strong>{confirmarAtivo ? "Ativar o Follow-up Inteligente?" : "Desativar o Follow-up Inteligente?"}</strong>
            <p>
              {confirmarAtivo
                ? estado.config.modo_efetivo === "real"
                  ? "Os clientes destes atendentes passarão a receber uma mensagem automática quando não responderem ao orçamento."
                  : "Em observação: nada é enviado ao cliente. Você acompanha o que seria enviado."
                : "Os acompanhamentos programados serão cancelados e não voltam ao reativar. O histórico é mantido."}
            </p>
            <div className="fup-acoes-linha">
              <button type="button" className="intg-btn intg-btn--ghost" onClick={() => setConfirmarAtivo(null)} disabled={salvando}>
                Voltar
              </button>
              <button type="button" className={`intg-btn ${confirmarAtivo ? "intg-btn--primary" : "fup-btn-confirmar"}`} onClick={() => void alternarAtivo()} disabled={salvando}>
                {salvando ? "Aguarde…" : confirmarAtivo ? "Ativar" : "Desativar"}
              </button>
            </div>
          </div>
        ) : null}
        {!estado.servidor_ligado ? <p className="intg-callout intg-callout--warn">O módulo está desligado no servidor. As configurações podem ser preparadas, mas nada funciona até a equipe técnica ligá-lo.</p> : null}

        <fieldset className="fup-modos">
          <legend>Modo de funcionamento</legend>
          {[
            { id: "observacao", icon: IconEye, titulo: "Observação", texto: "Registra o que enviaria, sem enviar nada. Recomendado para começar.", bloqueado: false },
            { id: "real", icon: IconMessageForward, titulo: "Envio real", texto: estado.envio_real_liberado ? "Envia a mensagem ao cliente que não respondeu." : "Liberado pela equipe técnica depois da homologação.", bloqueado: !estado.envio_real_liberado },
          ].map(({ id, icon: Icon, titulo, texto, bloqueado }) => (
            <label key={id} className={`${form.modo === id ? "is-on" : ""}${bloqueado ? " is-bloqueado" : ""}`}>
              <input type="radio" name="fup-modo" value={id} checked={form.modo === id} disabled={salvando || (bloqueado && form.modo !== id)} onChange={() => set("modo", id)} />
              <Icon size={20} stroke={1.8} aria-hidden="true" />
              <span>
                <strong>
                  {titulo} {bloqueado ? <IconLock size={13} aria-label="bloqueado" /> : null}
                </strong>
                <small>{texto}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {diff.modo === "real" ? (
          <p className="intg-callout intg-callout--warn">Ao salvar, mensagens reais passam a sair. O que foi programado durante a observação continua como simulação.</p>
        ) : null}
      </section>

      <section className="intg-card" aria-labelledby="fup-tempo">
        <header className="intg-card-head">
          <div>
            <h3 id="fup-tempo">Quando enviar</h3>
            <p>Minutos corridos desde o envio do orçamento.</p>
          </div>
          <span className="intg-chip-num">{formatarDuracao(form.espera_min)}</span>
        </header>
        <div className="fup-tempos" role="group" aria-label="Tempos prontos">
          {TEMPOS.map((t) => (
            <button key={t.min} type="button" className={`intg-chip${form.espera_min === t.min ? " is-on" : ""}`} aria-pressed={form.espera_min === t.min} disabled={salvando} onClick={() => set("espera_min", t.min)}>
              {t.rotulo}
            </button>
          ))}
        </div>
        <CampoNumero id="fup-espera" rotulo={tempoPronto ? "Ou defina em minutos" : "Tempo de espera"} sufixo="minutos" valor={form.espera_min} limites={estado.limites.espera_min} erro={erros.espera_min} disabled={salvando} onMudar={(v) => set("espera_min", v)} />
        <label className="intg-switch fup-horario">
          <input type="checkbox" checked={form.somente_horario_comercial} disabled={salvando} onChange={(e) => set("somente_horario_comercial", e.target.checked)} />
          <span aria-hidden="true" />
          Enviar somente no horário comercial
        </label>
        {form.somente_horario_comercial ? (
          <p className="fup-ajuda">
            {horario
              ? horario.aberto
                ? `${horario.dias.join(", ")} · ${horario.janelas.join(" e ")}${horario.datas_fechadas ? ` · ${horario.datas_fechadas} ${horario.datas_fechadas === 1 ? "data fechada" : "datas fechadas"}` : ""}. Se vencer fora, sai na próxima abertura.`
                : "O horário comercial da empresa está todo fechado."
              : "Não foi possível ler o horário da empresa agora."}
          </p>
        ) : (
          <p className="fup-ajuda">A mensagem pode sair de madrugada e nos fins de semana.</p>
        )}
      </section>

      <section className="intg-card fup-mensagem" aria-labelledby="fup-msg">
        <header className="intg-card-head">
          <div>
            <h3 id="fup-msg">Mensagem</h3>
            <p>Em branco, vale o texto padrão.</p>
          </div>
          {form.mensagem ? (
            <button type="button" className="intg-btn intg-btn--ghost" disabled={salvando} onClick={() => set("mensagem", "")}>
              <IconRestore size={16} aria-hidden="true" /> Usar padrão
            </button>
          ) : null}
        </header>
        <div className="fup-mensagem-grade">
          <div>
            <div className="fup-vars" role="group" aria-label="Inserir variável">
              {estado.variaveis.map((v) => (
                <button key={v} type="button" className="intg-chip" disabled={salvando} title={`{${v}}`} onClick={() => inserirVariavel(v)}>
                  {VARIAVEL_ROTULO[v] || v}
                </button>
              ))}
            </div>
            <textarea
              ref={textoRef}
              className="fup-input fup-texto"
              rows={6}
              value={form.mensagem}
              maxLength={max + 200}
              placeholder={estado.padrao.mensagem}
              aria-labelledby="fup-msg"
              aria-invalid={erros.mensagem ? true : undefined}
              aria-describedby="fup-msg-ajuda"
              disabled={salvando}
              onChange={(e) => set("mensagem", e.target.value)}
            />
            <p id="fup-msg-ajuda" className={`fup-ajuda fup-ajuda--linha${erros.mensagem ? " fup-ajuda--erro" : ""}`}>
              <span>{erros.mensagem || "Toque em uma variável para inserir onde está o cursor."}</span>
              <span>
                {form.mensagem.trim().length}/{max}
              </span>
            </p>
          </div>
          <div className="fup-previa" aria-live="polite">
            <span className="fup-previa-rotulo">{previa.exemplo_real ? "Com dados do último orçamento" : "Exemplo de como chega"}</span>
            <div className="fup-bolha">
              <p>{previa.texto || " "}</p>
              <span aria-hidden="true">
                10:24 <IconChecks size={15} stroke={2} />
              </span>
            </div>
            {previa.falhou ? (
              <small className="fup-ajuda fup-ajuda--erro">
                <IconAlertTriangle size={13} aria-hidden="true" /> A prévia não pôde ser atualizada agora.
              </small>
            ) : null}
          </div>
        </div>
      </section>

      <section className="intg-card" aria-labelledby="fup-prot">
        <header className="intg-card-head">
          <div>
            <h3 id="fup-prot">Proteções</h3>
            <p>Evitam abordagem excessiva e reduzem o risco de bloqueio do número.</p>
          </div>
        </header>
        <div className="fup-grade-campos">
          <CampoNumero id="fup-carencia" rotulo="Carência do vendedor" sufixo="minutos" valor={form.carencia_vendedor_min} limites={estado.limites.carencia_vendedor_min} erro={erros.carencia_vendedor_min} ajuda="Mensagens do vendedor logo após o orçamento não cancelam." disabled={salvando} onMudar={(v) => set("carencia_vendedor_min", v)} />
          <CampoNumero id="fup-limite" rotulo="Limite por dia" sufixo="por número" valor={form.limite_diario} limites={estado.limites.limite_diario} erro={erros.limite_diario} ajuda="O excedente espera o dia seguinte, por até 24 horas." disabled={salvando} onMudar={(v) => set("limite_diario", v)} />
          <CampoNumero id="fup-intervalo" rotulo="Espaçamento entre envios" sufixo="segundos" valor={form.intervalo_envio_seg} limites={estado.limites.intervalo_envio_seg} erro={erros.intervalo_envio_seg} ajuda="Tempo mínimo entre dois envios do mesmo número." disabled={salvando} onMudar={(v) => set("intervalo_envio_seg", v)} />
        </div>
      </section>

      <Atendentes />

      {mudou ? (
        <div className="fup-salvar" role="region" aria-label="Alterações não salvas">
          <span>{invalido ? Object.values(erros)[0] : "Há alterações não salvas."}</span>
          <button type="button" className="intg-btn intg-btn--ghost" disabled={salvando} onClick={() => setForm(base)}>
            Descartar
          </button>
          <button type="button" className="intg-btn intg-btn--primary" disabled={salvando || invalido} onClick={salvar}>
            {salvando ? "Salvando…" : "Salvar"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
