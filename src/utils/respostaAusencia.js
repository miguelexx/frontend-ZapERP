/**
 * Assinatura invisível da resposta automática de ausência (Smart Status).
 * MESMOS caracteres de backend/helpers/respostaAusenciaMarcador.js — mudar um exige mudar o outro.
 *
 * A resposta automática é uma mensagem de saída, mas não é resposta: o cliente continua
 * esperando a pessoa. Quem decide "a vez é de quem?" pela última mensagem precisa saber disso.
 */
const MARCADOR = String.fromCharCode(0x2063, 0x2060, 0x2063);

export function ehRespostaAusencia(texto) {
  return typeof texto === "string" && texto.includes(MARCADOR);
}

/**
 * A MENSAGEM é uma resposta automática? Com autor (ou envio otimista desta tela) é gente: o
 * atendente pode ter copiado e colado o texto da resposta automática.
 */
export function ehMensagemRespostaAusencia(msg) {
  if (!msg || !ehRespostaAusencia(msg.texto)) return false;
  return [msg.autor_usuario_id, msg.usuario_id, msg.client_temp_id, msg.tempId, msg.temp_id].every((v) => v == null || v === "");
}

/** Direção efetiva da mensagem para fins de "quem deve responder". */
export function direcaoEfetiva(msg) {
  if (!msg) return undefined;
  return ehMensagemRespostaAusencia(msg) ? "in" : msg.direcao;
}
