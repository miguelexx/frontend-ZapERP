import api from "./http";

/**
 * Smart Status — disponibilidade dos atendentes (backend: routes/disponibilidadeRoutes.js).
 * company_id vem do JWT no servidor — nunca é enviado daqui. Os erros são mostrados por quem
 * chama (texto do servidor), por isso os toasts globais ficam desligados.
 */

const BASE = "/api/disponibilidade";
const OPTS = { skipGlobal500Toast: true, skipGlobal403Toast: true, skipGlobalNetworkToast: true };

const get = async (url, params, extra) => (await api.get(BASE + url, { ...OPTS, params, ...extra })).data;
const post = async (url, body) => (await api.post(BASE + url, body || {}, OPTS)).data;
const put = async (url, body) => (await api.put(BASE + url, body || {}, OPTS)).data;
const patch = async (url, body) => (await api.patch(BASE + url, body || {}, OPTS)).data;

/* Minha disponibilidade */
/** Estado leve do botão. Backend sem a rota (deploy antigo) ou erro → quem chama trata. */
export const getResumo = () => get("/resumo", undefined, { silent: true });
export const getMinha = () => get("/minha");
export const salvarMinha = (body) => put("/minha", body);
export const iniciarAusencia = (body) => post("/minha/iniciar", body);
export const retornarAoAtendimento = () => post("/minha/retornar");
export const prorrogarAusencia = (minutos) => post("/minha/prorrogar", { minutos });
export const alterarRetorno = (retorno_previsto) => patch("/minha/retorno", { retorno_previsto });
export const adiarAlmoco = (minutos) => post("/minha/adiar-almoco", { minutos });
export const marcarRetornoVisto = (sessao_id) => post("/minha/retorno-visto", { sessao_id });
export const getMeusPendentes = () => get("/minha/pendentes");

/* Equipe */
export const getEquipe = () => get("/equipe");
export const getAtendente = (id) => get(`/equipe/${id}`);
export const salvarAtendente = (id, body) => put(`/equipe/${id}`, body);
export const iniciarAusenciaDe = (id, body) => post(`/equipe/${id}/iniciar`, body);
export const finalizarAusencia = (id) => post(`/equipe/${id}/finalizar`);
export const getAuditoria = (id) => get(`/equipe/${id}/auditoria`);
export const aplicarLote = (body) => post("/equipe/lote", body);

/* Regras, histórico e indicadores */
export const getRegras = () => get("/regras");
export const salvarRegras = (body) => put("/regras", body);
export const getHistorico = (params) => get("/historico", params);
export const getIndicadores = (params) => get("/indicadores", params);

/** Baixa o CSV (Blob) respeitando os filtros. */
export async function exportarHistorico(params) {
  const { data } = await api.get(`${BASE}/historico/exportar`, { ...OPTS, params, responseType: "blob", timeout: 120_000 });
  return data;
}
