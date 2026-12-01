import { useEffect, useMemo, useState } from "react";
import { IconEdit, IconHistory, IconLock, IconPlayerStop, IconSearch } from "@tabler/icons-react";
import ConfirmDialog from "../../components/feedback/ConfirmDialog";
import { useNotificationStore } from "../../notifications/notificationStore";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { getAvatarColor, avatarInitials } from "../../utils/avatarColor";
import { finalizarAusencia } from "../../api/disponibilidadeService";
import { StatusSelo } from "../StatusIcone";
import { TIPOS, formatarRetorno } from "../disponibilidadeUtils";
import AtendenteDrawer from "./AtendenteDrawer";
import AuditoriaDrawer from "./AuditoriaDrawer";
import LoteModal from "./LoteModal";

const POR_PAGINA = 15;
const CARDS = [
  { k: "total", rotulo: "Total de atendentes", cor: "cinza" },
  { k: "disponiveis", rotulo: "Disponíveis", cor: "verde", status: "disponivel" },
  { k: "almoco", rotulo: "Em horário de almoço", cor: "laranja", status: "almoco" },
  { k: "pausa", rotulo: "Em pausa", cor: "amarelo", status: "pausa" },
  { k: "reuniao", rotulo: "Em reunião", cor: "azul", status: "reuniao" },
  { k: "treinamento", rotulo: "Em treinamento", cor: "roxo", status: "treinamento" },
  { k: "indisponiveis", rotulo: "Indisponíveis", cor: "vermelho", status: "indisponiveis" },
  { k: "clientes_aguardando", rotulo: "Clientes aguardando retorno", cor: "ciano" },
];
const FILTROS = { busca: "", departamento: "", status: "", modo: "", resposta: "" };

const normalizar = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const COLUNAS = [
  { id: "nome", rotulo: "Atendente", valor: (i) => normalizar(i.nome) },
  { id: "departamento", rotulo: "Departamento", valor: (i) => normalizar(i.departamentos[0]?.nome || "zzz") },
  { id: "status", rotulo: "Status", valor: (i) => `${i.status === "disponivel" ? "z" : "a"}${normalizar(i.status_rotulo)}` },
  { id: "almoco", rotulo: "Almoço", valor: (i) => i.almoco_inicio || "99" },
  { id: "retorno", rotulo: "Retorno", valor: (i) => i.retorno_previsto || "9999" },
  { id: "modo", rotulo: "Ativação", valor: (i) => i.modo },
  { id: "resposta", rotulo: "Resposta automática", valor: (i) => (i.resposta_automatica ? 0 : 1) },
  { id: "clientes", rotulo: "Aguardando", valor: (i) => -i.clientes_aguardando },
];

export default function EquipePainel({ dados, recarregar }) {
  const showToast = useNotificationStore((s) => s.showToast);
  const [filtros, setFiltros] = useState(FILTROS);
  const [ordem, setOrdem] = useState({ col: "nome", desc: false });
  const [pagina, setPagina] = useState(1);
  const [selecao, setSelecao] = useState(() => new Set());
  const [editando, setEditando] = useState(null);
  const [auditando, setAuditando] = useState(null);
  const [lote, setLote] = useState(false);
  const [finalizar, setFinalizar] = useState(null);

  const perms = dados.permissoes || {};
  const podeGerenciar = perms.equipe_gerenciar && dados.instalado && dados.modulo_ligado;
  const tz = dados.fuso?.timezone;
  const itens = dados.itens || [];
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
        (!filtros.resposta || (filtros.resposta === "sim") === i.resposta_automatica)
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

  return (
    <>
      {dados.indicadores ? (
        <div className="dspa-cards">
          {CARDS.map((c) => {
            const ativo = c.status && filtros.status === c.status;
            const conteudo = (
              <>
                <span className="dspa-card-topo"><span className="dsp-selo-ponto" aria-hidden="true" />{c.rotulo}</span>
                <strong>{dados.indicadores[c.k]}</strong>
              </>
            );
            return c.status ? (
              <button
                key={c.k}
                type="button"
                className={`dspa-card dsp-cor--${c.cor}${ativo ? " is-ativo" : ""}`}
                aria-pressed={!!ativo}
                title={ativo ? "Remover filtro" : `Filtrar por: ${c.rotulo}`}
                onClick={() => set({ status: ativo ? "" : c.status })}
              >
                {conteudo}
              </button>
            ) : (
              <div key={c.k} className={`dspa-card dsp-cor--${c.cor}`}>{conteudo}</div>
            );
          })}
        </div>
      ) : null}

      <div className="dspa-filtros" role="search">
        <label className="dspa-busca">
          <IconSearch size={16} stroke={1.8} aria-hidden="true" />
          <input className="dsp-input" type="search" placeholder="Buscar atendente" aria-label="Buscar atendente" value={filtros.busca} onChange={(e) => set({ busca: e.target.value })} />
        </label>
        <select className="dsp-input" aria-label="Departamento" value={filtros.departamento} onChange={(e) => set({ departamento: e.target.value })}>
          <option value="">Todos os departamentos</option>
          {dados.departamentos.map((d) => <option key={d.id} value={d.id}>{d.nome}</option>)}
        </select>
        <select className="dsp-input" aria-label="Status" value={filtros.status} onChange={(e) => set({ status: e.target.value })}>
          <option value="">Todos os status</option>
          <option value="disponivel">Disponível</option>
          {TIPOS.map((t) => <option key={t.id} value={t.id}>{t.rotulo}</option>)}
          <option value="indisponiveis">Indisponíveis (todos)</option>
        </select>
        <select className="dsp-input" aria-label="Modo de ativação" value={filtros.modo} onChange={(e) => set({ modo: e.target.value })}>
          <option value="">Manual e automático</option>
          <option value="manual">Manual</option>
          <option value="automatico">Automático</option>
        </select>
        <select className="dsp-input" aria-label="Resposta automática" value={filtros.resposta} onChange={(e) => set({ resposta: e.target.value })}>
          <option value="">Resposta: todas</option>
          <option value="sim">Resposta ativada</option>
          <option value="nao">Resposta desativada</option>
        </select>
        {temFiltro ? <button type="button" className="dsp-link" onClick={() => set(FILTROS)}>Limpar filtros</button> : null}
      </div>

      {podeGerenciar && selecao.size > 0 ? (
        <div className="dspa-selecao" role="status">
          <span>{selecao.size === 1 ? "1 atendente selecionado" : `${selecao.size} atendentes selecionados`}</span>
          <button type="button" className="dsp-btn dsp-btn--pequeno dsp-btn--fantasma" onClick={() => setSelecao(new Set())}>Limpar seleção</button>
          <button type="button" className="dsp-btn dsp-btn--pequeno dsp-btn--primario" onClick={() => setLote(true)}>Aplicar configuração</button>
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
          <table className="dspa-tabela">
            <caption className="dspa-so-leitor">Disponibilidade dos atendentes</caption>
            <thead>
              <tr>
                {podeGerenciar ? (
                  <th scope="col" className="dspa-col-check">
                    <input type="checkbox" checked={todosVisiveis} onChange={alternarTodos} aria-label="Selecionar todos desta página" />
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
                <th scope="col" className="dspa-col-acoes">Ações</th>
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
                      {i.bloqueado_gestor ? <small><IconLock size={11} stroke={2} aria-hidden="true" /> Definido pelo gestor</small> : null}
                    </span>
                  </td>
                  <td data-rotulo="Departamento">{i.departamentos.map((d) => d.nome).join(", ") || <span className="dspa-vazio-celula">Sem departamento</span>}</td>
                  <td data-rotulo="Status"><StatusSelo tipo={i.status} rotulo={i.status_rotulo} cor={i.status_cor} /></td>
                  <td data-rotulo="Almoço" className="dspa-num" title={i.proximo_almoco ? `Próximo: ${formatarRetorno(i.proximo_almoco.inicio, tz)}` : undefined}>{i.almoco_inicio || "—"}</td>
                  <td data-rotulo="Retorno" className="dspa-num">{i.retorno_previsto ? formatarRetorno(i.retorno_previsto, tz) : i.sessao ? "Sem previsão" : "—"}</td>
                  <td data-rotulo="Ativação">{i.modo === "automatico" ? "Automático" : "Manual"}{i.automacao_ativa ? "" : " (pausado)"}</td>
                  <td data-rotulo="Resposta automática">{i.resposta_automatica ? "Ativada" : <span className="dspa-vazio-celula">Desativada</span>}</td>
                  <td data-rotulo="Aguardando" className="dspa-num">{i.clientes_aguardando > 0 ? <strong>{i.clientes_aguardando}</strong> : "0"}</td>
                  <td className="dspa-col-acoes">
                    <span className="dspa-acoes">
                      {podeGerenciar && i.sessao ? (
                        <button type="button" className="dsp-btn dsp-btn--icone dsp-btn--fantasma" onClick={() => setFinalizar(i)} aria-label={`Finalizar ausência de ${i.nome}`} title="Finalizar ausência">
                          <IconPlayerStop size={17} stroke={1.8} aria-hidden="true" />
                        </button>
                      ) : null}
                      {perms.historico ? (
                        <button type="button" className="dsp-btn dsp-btn--icone dsp-btn--fantasma" onClick={() => setAuditando(i)} aria-label={`Auditoria de ${i.nome}`} title="Alterações e auditoria">
                          <IconHistory size={17} stroke={1.8} aria-hidden="true" />
                        </button>
                      ) : null}
                      {podeGerenciar ? (
                        <button type="button" className="dsp-btn dsp-btn--icone dsp-btn--fantasma" onClick={() => setEditando(i)} aria-label={`Configurar ${i.nome}`} title="Configurar">
                          <IconEdit size={17} stroke={1.8} aria-hidden="true" />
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
          ids={[...selecao]}
          onClose={() => setLote(false)}
          onAplicado={() => {
            setLote(false);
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
