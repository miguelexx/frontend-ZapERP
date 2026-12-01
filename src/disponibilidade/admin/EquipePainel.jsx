import { useEffect, useMemo, useState } from "react";
import { IconHistory, IconLock, IconMessageCircle, IconSearch, IconSettings, IconUserCheck, IconUserPause } from "@tabler/icons-react";
import ConfirmDialog from "../../components/feedback/ConfirmDialog";
import { useAuthStore } from "../../auth/authStore";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { getAvatarColor, avatarInitials } from "../../utils/avatarColor";
import { finalizarAusencia } from "../../api/disponibilidadeService";
import { useDisponibilidadeStore } from "../disponibilidadeStore";
import { StatusSelo } from "../StatusIcone";
import { TIPOS, formatarEspera, formatarQuando, formatarRetorno, resumoHorarios } from "../disponibilidadeUtils";
import AtendenteDrawer from "./AtendenteDrawer";
import AuditoriaDrawer from "./AuditoriaDrawer";
import LoteModal from "./LoteModal";
import PrimeirosPassos from "./PrimeirosPassos";

const POR_PAGINA = 15;
const STATUS = [
  { id: "disponivel", rotulo: "Disponíveis", cor: "verde", k: "disponiveis" },
  { id: "almoco", rotulo: "Almoço", cor: "laranja", k: "almoco" },
  { id: "pausa", rotulo: "Pausa", cor: "amarelo", k: "pausa" },
  { id: "reuniao", rotulo: "Reunião", cor: "azul", k: "reuniao" },
  { id: "treinamento", rotulo: "Treinamento", cor: "roxo", k: "treinamento" },
  // Junta "indisponível" e as ausências personalizadas (mesma conta do servidor).
  { id: "indisponiveis", rotulo: "Indisponíveis", cor: "vermelho", k: "indisponiveis" },
];
const FILTROS = { busca: "", departamento: "", status: "", modo: "", resposta: "", esperando: "" };

const normalizar = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

const COLUNAS = [
  { id: "nome", rotulo: "Atendente", valor: (i) => normalizar(i.nome) },
  // Ausentes primeiro (é o que o gestor precisa ver); depois por quem volta antes.
  { id: "status", rotulo: "Agora", valor: (i) => `${i.sessao ? "a" : "z"}${i.retorno_previsto || "9999"}` },
  { id: "almoco", rotulo: "Horário de almoço", valor: (i) => i.almoco_inicio || "99" },
  { id: "resposta", rotulo: "Aviso ao cliente", valor: (i) => (i.resposta_automatica ? 0 : 1) },
  { id: "clientes", rotulo: "Clientes esperando", valor: (i) => -i.clientes_aguardando },
];

/** Três números que respondem "como está a equipe agora?". */
function Resumo({ itens, ind, filtros, set }) {
  const ausentes = itens.filter((i) => i.sessao);
  const proximo = ausentes.map((i) => i.retorno_previsto).filter(Boolean).sort()[0];
  const comEspera = itens.filter((i) => i.clientes_aguardando > 0).length;
  const detalhe = STATUS.filter((s) => s.id !== "disponivel" && ind[s.k]).map((s) => `${ind[s.k]} ${s.rotulo.toLowerCase()}`).join(" · ");
  return (
    <div className="dspa-resumo">
      <div className="dspa-resumo-item dsp-cor--verde">
        <IconUserCheck size={22} stroke={1.7} aria-hidden="true" />
        <div><strong>{ind.disponiveis}<small> de {ind.total}</small></strong><span>disponíveis agora</span></div>
      </div>
      <div className="dspa-resumo-item dsp-cor--laranja">
        <IconUserPause size={22} stroke={1.7} aria-hidden="true" />
        <div><strong>{ausentes.length}</strong><span>{ausentes.length === 1 ? "em ausência" : "em ausência"}{detalhe ? <small>{detalhe}</small> : proximo ? null : <small>ninguém fora no momento</small>}</span></div>
      </div>
      <button
        type="button"
        className={`dspa-resumo-item dsp-cor--${ind.clientes_aguardando ? "vermelho" : "cinza"}${filtros.esperando ? " is-ativo" : ""}`}
        aria-pressed={!!filtros.esperando}
        disabled={!ind.clientes_aguardando && !filtros.esperando}
        title={filtros.esperando ? "Mostrar todos" : "Ver só quem tem cliente esperando"}
        onClick={() => set({ esperando: filtros.esperando ? "" : "sim" })}
      >
        <IconMessageCircle size={22} stroke={1.7} aria-hidden="true" />
        <div><strong>{ind.clientes_aguardando}</strong><span>{ind.clientes_aguardando === 1 ? "cliente esperando resposta" : "clientes esperando resposta"}<small>{comEspera ? `com ${plural(comEspera, "atendente", "atendentes")}` : "escreveram durante uma ausência"}</small></span></div>
      </button>
    </div>
  );
}

export default function EquipePainel({ dados, recarregar }) {
  const showToast = useNotificationStore((s) => s.showToast);
  const companyId = useAuthStore((s) => s.user?.company_id);
  const offsetMs = useDisponibilidadeStore((s) => s.offsetMs);
  const [filtros, setFiltros] = useState(FILTROS);
  const [ordem, setOrdem] = useState({ col: "status", desc: false });
  const [pagina, setPagina] = useState(1);
  const [selecao, setSelecao] = useState(() => new Set());
  const [editando, setEditando] = useState(null);
  const [auditando, setAuditando] = useState(null);
  /** null | { ids, inicial } — o guia já abre com os atendentes e a opção certa marcados. */
  const [lote, setLote] = useState(null);
  const [finalizar, setFinalizar] = useState(null);

  const perms = dados.permissoes || {};
  const podeGerenciar = perms.equipe_gerenciar && dados.instalado && dados.modulo_ligado;
  const permiteAutomatico = dados.permite_automatico !== false;
  const tz = dados.fuso?.timezone;
  const itens = dados.itens || [];
  const agora = Date.now() + offsetMs;
  const set = (p) => {
    setFiltros((f) => ({ ...f, ...p }));
    setPagina(1);
  };

  const filtrados = useMemo(() => {
    const q = normalizar(filtros.busca.trim());
    const lista = itens.filter(
      (i) =>
        (!q || normalizar(i.nome).includes(q)) &&
        (!filtros.departamento || i.departamentos.some((d) => String(d.id) === filtros.departamento)) &&
        (!filtros.status ||
          (filtros.status === "indisponiveis" ? ["indisponivel", "personalizada"].includes(i.status) : i.status === filtros.status)) &&
        (!filtros.modo || i.modo === filtros.modo) &&
        (!filtros.resposta || (filtros.resposta === "sim") === i.resposta_automatica) &&
        (!filtros.esperando || i.clientes_aguardando > 0)
    );
    const valor = COLUNAS.find((c) => c.id === ordem.col).valor;
    return lista.sort((a, b) => {
      const x = valor(a);
      const y = valor(b);
      const d = x < y ? -1 : x > y ? 1 : 0;
      return (ordem.desc ? -d : d) || a.nome.localeCompare(b.nome, "pt-BR");
    });
  }, [itens, filtros, ordem]);

  const paginas = Math.max(1, Math.ceil(filtrados.length / POR_PAGINA));
  const pag = Math.min(pagina, paginas);
  const visiveis = filtrados.slice((pag - 1) * POR_PAGINA, pag * POR_PAGINA);

  // Quem saiu da equipe (ou do meu alcance) sai da seleção.
  useEffect(() => {
    setSelecao((s) => {
      const ids = new Set(itens.map((i) => i.id));
      const n = new Set([...s].filter((id) => ids.has(id)));
      return n.size === s.size ? s : n;
    });
  }, [itens]);

  const alternar = (id) =>
    setSelecao((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const todosVisiveis = visiveis.length > 0 && visiveis.every((i) => selecao.has(i.id));
  const alternarTodos = () =>
    setSelecao((s) => {
      const n = new Set(s);
      for (const i of visiveis) todosVisiveis ? n.delete(i.id) : n.add(i.id);
      return n;
    });

  const confirmarFinalizar = async () => {
    const alvo = finalizar;
    setFinalizar(null);
    try {
      await finalizarAusencia(alvo.id);
      showToast?.({ type: "success", title: "Ausência finalizada", message: `${alvo.nome} voltou a ficar disponível.` });
    } catch (e) {
      showToast?.({ type: "error", title: "Não foi possível finalizar", message: friendlyApiError(e) });
    } finally {
      void recarregar();
    }
  };

  const temFiltro = Object.values(filtros).some((v) => v.trim());

  const situacao = (i) => {
    if (!i.sessao) return null;
    const desde = i.sessao.inicio ? formatarEspera(i.sessao.inicio, agora) : "";
    const vencido = i.retorno_previsto && new Date(i.retorno_previsto).getTime() <= agora;
    const volta = !i.retorno_previsto ? "sem previsão de volta" : vencido ? `deveria ter voltado às ${formatarRetorno(i.retorno_previsto, tz, agora)}` : `volta ${formatarQuando(i.retorno_previsto, tz, agora).replace(/^hoje /, "")}`;
    return <small className={vencido ? "dspa-alerta" : undefined}>{volta}{desde ? ` · saiu ${desde}` : ""}</small>;
  };
  const almoco = (i) => {
    const horario = i.dias_almoco ? resumoHorarios(i.dias_almoco) : i.almoco_inicio;
    if (!horario) return <span className="dspa-vazio-celula">Não definido</span>;
    const sozinho = i.modo === "automatico" && i.automacao_ativa && permiteAutomatico;
    return (
      <>
        <span>{horario}</span>
        <small>{sozinho ? "Começa sozinho" : i.modo === "automatico" ? (i.automacao_ativa ? "Automático desligado pela empresa" : "Automático pausado") : "Início manual"}</small>
      </>
    );
  };
  const aviso = (i) => {
    const n = i.tipos_com_resposta?.length;
    if (i.resposta_automatica) {
      return (
        <>
          <span className="dspa-sim">Ligado</span>
          {n ? <small title={i.tipos_com_resposta.map((t) => TIPOS.find((x) => x.id === t)?.curto || t).join(", ")}>{n === TIPOS.length ? "em todas as ausências" : n <= 2 ? i.tipos_com_resposta.map((t) => TIPOS.find((x) => x.id === t)?.curto || t).join(" e ") : `em ${n} tipos de ausência`}</small> : null}
        </>
      );
    }
    return <><span className="dspa-vazio-celula">Desligado</span>{n && !i.automacao_ativa ? <small>automações pausadas</small> : null}</>;
  };

  return (
    <>
      {podeGerenciar && dados.ativo ? (
        <PrimeirosPassos
          itens={itens}
          companyId={companyId}
          permiteAutomatico={permiteAutomatico}
          onDefinirHorario={(ids) => setLote({ ids, inicial: ["horarios", ...(permiteAutomatico ? ["modo"] : [])] })}
          onLigarAviso={(ids) => setLote({ ids, inicial: ["resposta"] })}
        />
      ) : null}

      {dados.indicadores ? <Resumo itens={itens} ind={dados.indicadores} filtros={filtros} set={set} /> : null}

      {dados.indicadores ? (
        <div className="dspa-status" role="group" aria-label="Filtrar por status">
          <button type="button" className={`dspa-chip${filtros.status ? "" : " is-ativo"}`} aria-pressed={!filtros.status} onClick={() => set({ status: "" })}>
            Todos <b>{dados.indicadores.total}</b>
          </button>
          {STATUS.map((s) => {
            const n = dados.indicadores[s.k];
            const ativo = filtros.status === s.id;
            return (
              <button
                key={s.id}
                type="button"
                className={`dspa-chip dsp-cor--${s.cor}${ativo ? " is-ativo" : ""}${n ? "" : " is-zero"}`}
                aria-pressed={ativo}
                onClick={() => set({ status: ativo ? "" : s.id })}
              >
                <span className="dsp-selo-ponto" aria-hidden="true" />{s.rotulo} <b>{n}</b>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="dspa-filtros" role="search">
        <label className="dspa-busca">
          <IconSearch size={16} stroke={1.8} aria-hidden="true" />
          <input className="dsp-input" type="search" placeholder="Buscar atendente" aria-label="Buscar atendente" value={filtros.busca} onChange={(e) => set({ busca: e.target.value })} />
        </label>
        {dados.departamentos.length > 1 ? (
          <select className="dsp-input" aria-label="Departamento" value={filtros.departamento} onChange={(e) => set({ departamento: e.target.value })}>
            <option value="">Todos os departamentos</option>
            {dados.departamentos.map((d) => <option key={d.id} value={d.id}>{d.nome}</option>)}
          </select>
        ) : null}
        <select className="dsp-input" aria-label="Como o almoço começa" value={filtros.modo} onChange={(e) => set({ modo: e.target.value })}>
          <option value="">Almoço: qualquer início</option>
          <option value="automatico">Almoço automático</option>
          <option value="manual">Almoço manual</option>
        </select>
        <select className="dsp-input" aria-label="Aviso ao cliente" value={filtros.resposta} onChange={(e) => set({ resposta: e.target.value })}>
          <option value="">Aviso: todos</option>
          <option value="sim">Com aviso ao cliente</option>
          <option value="nao">Sem aviso ao cliente</option>
        </select>
        {temFiltro ? <button type="button" className="dsp-link" onClick={() => set(FILTROS)}>Limpar filtros</button> : null}
      </div>

      {podeGerenciar && selecao.size > 0 ? (
        <div className="dspa-selecao" role="status">
          <span>{selecao.size === 1 ? "1 atendente selecionado" : `${selecao.size} atendentes selecionados`}</span>
          <button type="button" className="dsp-btn dsp-btn--pequeno dsp-btn--fantasma" onClick={() => setSelecao(new Set())}>Limpar seleção</button>
          <button type="button" className="dsp-btn dsp-btn--pequeno dsp-btn--primario" onClick={() => setLote({ ids: [...selecao] })}>Aplicar configuração</button>
        </div>
      ) : null}

      {filtrados.length === 0 ? (
        <div className="dsp-vazio" role="status">
          <strong>{itens.length === 0 ? "Nenhum atendente no seu alcance" : "Nenhum atendente encontrado"}</strong>
          <span>{itens.length === 0 ? "Você vê os atendentes dos seus departamentos." : "Ajuste a busca ou os filtros."}</span>
          {temFiltro ? <button type="button" className="dsp-btn" onClick={() => set(FILTROS)}>Limpar filtros</button> : null}
        </div>
      ) : (
        <div className="dspa-tabela-caixa">
          <table className="dspa-tabela dspa-tabela--equipe">
            <caption className="dspa-so-leitor">Disponibilidade dos atendentes</caption>
            <thead>
              <tr>
                {podeGerenciar ? (
                  <th scope="col" className="dspa-col-check">
                    <input type="checkbox" checked={todosVisiveis} onChange={alternarTodos} aria-label="Selecionar todos desta página" title="Selecionar para configurar vários de uma vez" />
                  </th>
                ) : null}
                {COLUNAS.map((c) => (
                  <th key={c.id} scope="col" aria-sort={ordem.col === c.id ? (ordem.desc ? "descending" : "ascending") : "none"}>
                    <button type="button" className="dspa-ordem" onClick={() => setOrdem((o) => ({ col: c.id, desc: o.col === c.id ? !o.desc : false }))}>
                      {c.rotulo}
                      <span aria-hidden="true">{ordem.col === c.id ? (ordem.desc ? "↓" : "↑") : ""}</span>
                    </button>
                  </th>
                ))}
                <th scope="col" className="dspa-col-acoes"><span className="dspa-so-leitor">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {visiveis.map((i) => (
                <tr key={i.id} className={selecao.has(i.id) ? "is-selecionado" : undefined}>
                  {podeGerenciar ? (
                    <td className="dspa-col-check">
                      <input type="checkbox" checked={selecao.has(i.id)} onChange={() => alternar(i.id)} aria-label={`Selecionar ${i.nome}`} />
                    </td>
                  ) : null}
                  <td className="dspa-col-nome">
                    <span className="dsp-avatar" style={{ background: getAvatarColor(i.nome) }} aria-hidden="true">{avatarInitials(i.nome) || "•"}</span>
                    <span className="dspa-nome">
                      <strong title={i.nome}>{i.nome}</strong>
                      <small>{i.departamentos.map((d) => d.nome).join(", ") || "Sem departamento"}{i.bloqueado_gestor ? <span className="dspa-trava" title="Só o gestor altera"><IconLock size={11} stroke={2} aria-hidden="true" /> Só o gestor altera</span> : null}</small>
                    </span>
                  </td>
                  <td data-rotulo="Agora"><div className="dspa-celula"><StatusSelo tipo={i.status} rotulo={i.status_rotulo} cor={i.status_cor} />{situacao(i)}</div></td>
                  <td data-rotulo="Horário de almoço"><div className="dspa-celula" title={i.proximo_almoco ? `Próximo: ${formatarQuando(i.proximo_almoco.inicio, tz, agora)}${i.proximo_almoco.adiado ? " (adiado)" : ""}` : undefined}>{almoco(i)}</div></td>
                  <td data-rotulo="Aviso ao cliente"><div className="dspa-celula">{aviso(i)}</div></td>
                  <td data-rotulo="Clientes esperando" className="dspa-num">{i.clientes_aguardando > 0 ? <strong className="dspa-espera">{i.clientes_aguardando}</strong> : <span className="dspa-vazio-celula">0</span>}</td>
                  <td className="dspa-col-acoes">
                    <span className="dspa-acoes">
                      {podeGerenciar && i.sessao ? (
                        <button type="button" className="dsp-btn dsp-btn--pequeno" onClick={() => setFinalizar(i)} aria-label={`Finalizar ausência de ${i.nome}`} title="O status volta para Disponível agora">
                          Finalizar ausência
                        </button>
                      ) : null}
                      {podeGerenciar ? (
                        <button type="button" className="dsp-btn dsp-btn--pequeno" onClick={() => setEditando(i)} aria-label={`Configurar ${i.nome}`}>
                          <IconSettings size={15} stroke={1.8} aria-hidden="true" /> Configurar
                        </button>
                      ) : null}
                      {perms.historico ? (
                        <button type="button" className="dsp-btn dsp-btn--icone dsp-btn--fantasma" onClick={() => setAuditando(i)} aria-label={`Auditoria de ${i.nome}`} title="Ver o que mudou e quem mudou">
                          <IconHistory size={17} stroke={1.8} aria-hidden="true" />
                        </button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {paginas > 1 ? (
        <nav className="dspa-paginacao" aria-label="Paginação">
          <button type="button" className="dsp-btn dsp-btn--pequeno" disabled={pag <= 1} onClick={() => setPagina(pag - 1)}>Anterior</button>
          <span>Página {pag} de {paginas} · {filtrados.length} atendentes</span>
          <button type="button" className="dsp-btn dsp-btn--pequeno" disabled={pag >= paginas} onClick={() => setPagina(pag + 1)}>Próxima</button>
        </nav>
      ) : null}

      {editando ? <AtendenteDrawer id={editando.id} onClose={() => setEditando(null)} onSalvo={recarregar} /> : null}
      {auditando ? <AuditoriaDrawer atendente={auditando} tz={tz} onClose={() => setAuditando(null)} /> : null}
      {lote ? (
        <LoteModal
          ids={lote.ids}
          inicial={lote.inicial}
          onClose={() => setLote(null)}
          onAplicado={() => {
            setLote(null);
            setSelecao(new Set());
            void recarregar();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={!!finalizar}
        title={`Finalizar a ausência de ${finalizar?.nome || ""}?`}
        confirmLabel="Finalizar ausência"
        onConfirm={() => void confirmarFinalizar()}
        onCancel={() => setFinalizar(null)}
      >
        O status volta para Disponível agora e as respostas automáticas desta ausência param. A ação fica registrada na auditoria.
      </ConfirmDialog>
    </>
  );
}
