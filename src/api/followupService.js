import api from "./http";

/**
 * Follow-up Inteligente (backend: routes/followupRoutes.js). company_id vem do JWT no servidor.
 * Os erros são mostrados por quem chama (texto do servidor), por isso os toasts globais ficam
 * desligados.
 */

const BASE = "/api/followup";
const OPTS = { skipGlobal500Toast: true, skipGlobal403Toast: true, skipGlobalNetworkToast: true, silent: true };

const get = async (url, params, extra) => (await api.get(BASE + url, { ...OPTS, params, ...extra })).data;
const post = async (url, body, extra) => (await api.post(BASE + url, body || {}, { ...OPTS, ...extra })).data;
const put = async (url, body) => (await api.put(BASE + url, body || {}, OPTS)).data;

export const getEstado = (extra) => get("", undefined, extra);
export const salvarConfig = (body) => put("/config", body);
export const getAtendentes = () => get("/atendentes");
export const salvarAtendentes = (ids) => put("/atendentes", { ids });
export const getPrevia = (mensagem, extra) => post("/previa", { mensagem }, extra);

export const getPainel = (params, extra) => get("/painel", params, extra);
export const getDetalhe = (id, extra) => get(`/${id}`, undefined, extra);
export const cancelarFollowup = (id) => post(`/${id}/cancelar`);
export const reprogramarFollowup = (id, programado_para) => post(`/${id}/reprogramar`, { programado_para });

export const getPendentes = (params, extra) => get("/pendentes", params, extra);
export const getMensagensCandidatas = (operacaoId, extra) => get(`/pendentes/${operacaoId}/mensagens`, undefined, extra);
export const vincularEnvio = (operacaoId, mensagem_id) => post(`/pendentes/${operacaoId}/vincular`, { mensagem_id });

/** Backend sem a rota (deploy antigo), módulo desligado ou erro → quem chama ignora. */
export const getAvisos = () => get("/avisos");
export const marcarAvisosVistos = (ids) => post("/avisos/vistos", { ids });
