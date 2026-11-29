/**
 * Mensagem de erro de API em português, para toast e painel.
 *
 * Antes cada `catch` fazia `e?.response?.data?.error || e?.message`: sem corpo do servidor,
 * o atendente lia o texto cru do axios ("Network Error", "timeout of 30000ms exceeded",
 * "Request failed with status code 500"). Este helper NUNCA devolve `e.message`:
 *   1. texto que o backend mandou (`error`, `error.message`, `erro`, `message`);
 *   2. sem resposta: rede ou demora, com texto que diz o que fazer;
 *   3. só o status (5xx, 401, 403, 404, 429);
 *   4. o `fallback` de quem chamou.
 *
 * Texto técnico repassado pelo servidor (erro cru do Postgres/PostgREST, exceção de JS, código de
 * rede do Node) também não chega à tela: conta como "sem texto" e cai no passo 3/4 (27/11/2026).
 *
 * @param {unknown} e erro do axios (ou qualquer erro)
 * @param {string} [fallback]
 * @returns {string}
 */

const SEM_CONEXAO = "Sem conexão com o servidor. Verifique a internet e tente de novo.";
const DEMOROU = "O servidor demorou a responder. Tente de novo em instantes.";

const DUPLICADO = "Já existe um cadastro com esses dados.";

/*
 * O que o backend às vezes repassa cru (`res.json({ error: err.message })`): Postgres/PostgREST,
 * exceção de JS ou erro de rede do Node. Nada disso é texto para o atendente.
 */
const TEXTO_TECNICO_SERVIDOR =
  /violates (?:unique|foreign key|not-null|check) constraint|duplicate key value|null value in column|relation "[^"]*" does not exist|column "[^"]*" (?:of relation|does not exist)|invalid input syntax for|syntax error at or near|\bPGRST\d{3}\b|permission denied for (?:table|relation|schema)|JWT expired|\bE(?:CONNREFUSED|CONNRESET|TIMEDOUT|NOTFOUND|AI_AGAIN)\b|socket hang up|Cannot read propert|is not a function|is not defined|Unexpected token|Request failed with status code|^Network Error$|timeout of \d+ms exceeded|\n\s+at\s/i;

const DUPLICADO_SERVIDOR = /duplicate key value|violates unique constraint/i;

/**
 * "" quando o texto do servidor não serve para gente. `max`: corpo cru (string) é curto ou não é
 * mensagem (página de proxy, dump); o campo `error` de um JSON é texto escrito no backend e pode
 * ser mais longo sem deixar de ser útil — só um despejo absurdo é descartado.
 */
function textoLegivel(raw, max = 240) {
  const s = String(raw || "").trim();
  if (!s || s.length > max) return "";
  // Página HTML de proxy (502 do nginx etc.) não é mensagem para gente.
  if (/<[a-z!/]/i.test(s)) return "";
  if (DUPLICADO_SERVIDOR.test(s)) return DUPLICADO;
  if (TEXTO_TECNICO_SERVIDOR.test(s)) return "";
  return s;
}

function textoDoServidor(data) {
  if (data == null) return "";
  if (typeof data === "string") return textoLegivel(data);
  if (typeof data !== "object") return "";
  const candidatos = [data.error?.message, data.error, data.erro, data.message, data.mensagem];
  for (const c of candidatos) {
    if (typeof c !== "string" || !c.trim()) continue;
    const s = textoLegivel(c, 600);
    if (s) return s;
  }
  return "";
}

/** Só o texto legível que o servidor mandou ("" se não houver ou se for técnico). */
export function apiServerMessage(e) {
  return textoDoServidor(e?.response?.data);
}

/** Timeout do axios (sem resposta do servidor). */
export function isApiTimeoutError(e) {
  if (!e || e.response) return false;
  const code = String(e.code || "");
  return code === "ECONNABORTED" || code === "ETIMEDOUT" || /timeout/i.test(String(e.message || ""));
}

/** Falha sem resposta HTTP (rede caiu, servidor fora do ar, CORS, conexão recusada). */
export function isApiNetworkError(e) {
  if (!e || e.response) return false;
  if (isApiTimeoutError(e)) return false;
  const code = String(e.code || "");
  return code === "ERR_NETWORK" || /network error/i.test(String(e.message || "")) || Boolean(e.request);
}

export function friendlyApiError(e, fallback = "Não foi possível concluir esta ação. Tente de novo.") {
  const doServidor = textoDoServidor(e?.response?.data);
  if (doServidor) return doServidor;
  if (isApiTimeoutError(e)) return DEMOROU;
  if (isApiNetworkError(e)) return SEM_CONEXAO;
  const status = Number(e?.response?.status) || 0;
  if (status >= 500) return "Erro no servidor. Tente novamente em instantes.";
  if (status === 401) return "Sua sessão expirou. Entre novamente.";
  if (status === 403) return "Você não tem permissão para esta ação.";
  if (status === 404) return "Não encontrado. Atualize a lista e tente de novo.";
  if (status === 429) return "Muitas tentativas seguidas. Aguarde um momento e tente de novo.";
  return fallback;
}

/** Erro que veio do axios (com ou sem resposta): o `message` dele nunca vai para a tela. */
export function isAxiosLikeError(e) {
  if (!e || typeof e !== "object") return false;
  return Boolean(
    e.isAxiosError ||
      e.response ||
      e.request ||
      e.config ||
      e.name === "AxiosError" ||
      e.name === "CanceledError"
  );
}

const TEXTO_TECNICO_CLIENTE =
  /^(?:network ?error|request failed with status code|timeout of \d+ms exceeded|failed to fetch|load failed|http \d{3}\b)/i;

/**
 * Como `friendlyApiError`, mas também aceita o `Error` que o próprio app lança com texto pronto
 * em português (`throw new Error("Não foi possível abrir a conversa do contato.")`). Erro do
 * axios, erro de JS (TypeError, ReferenceError…) e texto técnico seguem as regras de
 * `friendlyApiError` e, no fim, o `fallback`.
 *
 * @param {unknown} e
 * @param {string} [fallback]
 * @returns {string}
 */
export function friendlyErrorMessage(e, fallback) {
  if (!isAxiosLikeError(e) && e instanceof Error && e.name === "Error") {
    const msg = String(e.message || "").trim();
    if (msg && msg.length <= 240 && !TEXTO_TECNICO_CLIENTE.test(msg) && !TEXTO_TECNICO_SERVIDOR.test(msg)) {
      return msg;
    }
  }
  return friendlyApiError(e, fallback);
}

export default friendlyApiError;
