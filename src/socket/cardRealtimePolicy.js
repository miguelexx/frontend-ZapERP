/**
 * Como um card NASCE na lista quando a conversa ainda não está nela (pura, sem store/HTTP).
 *
 * O evento de socket nunca é um card: `conversa_reaberta` traz a linha crua do banco e
 * `conversa_atualizada` só os campos que mudaram. Quando a linha do evento era inserida direto, o
 * atendente via "Sem mensagens", a data de CRIAÇÃO da conversa, sem foto e sem etiqueta, no fim da
 * lista, até o GET chegar (01/12/2026). Agora o card nasce SÓ do GET autorizado; os eventos que
 * chegaram antes/durante o GET entram por cima dele, aqui.
 */
import { pickNewerMessage } from "../chats/chatListRowAtendimento.js";

/** Por quanto tempo um card que nasceu da prévia resiste a um GET /chats que ainda não o conhece. */
export const PREVIA_PENDENTE_TTL_MS = 45_000;

const CHAVES_DE_ATENDIMENTO = [
  "status_atendimento",
  "status_atendimento_real",
  "atendente_id",
  "atendente_nome",
  "departamento_id",
  "aguardando_cliente_desde",
  "aguardando_resposta_campanha",
  "modo_simples_aguardando",
  "reaberta_por_falta_interacao",
  "reaberta_falta_interacao_em",
];

/** Guarda, por conversa, os eventos que chegam enquanto o GET do card está em voo. */
export function criarRegistroDeEventosDoCard() {
  const porId = new Map();
  return {
    adicionar(id, evento) {
      if (!evento || typeof evento !== "object") return;
      const key = String(id);
      const atuais = porId.get(key);
      if (atuais) atuais.push(evento);
      else porId.set(key, [evento]);
    },
    retirar(id) {
      const key = String(id);
      const eventos = porId.get(key) || [];
      porId.delete(key);
      return eventos;
    },
    tamanho: () => porId.size,
  };
}

/**
 * Conversa aberta, sem dono e sem mensagem, trazida por um evento: a mensagem que a trouxe ainda
 * está a caminho. Espera-se por ela em vez de pintar "Sem mensagens" (abas Todas/Hoje, que aceitam
 * qualquer linha). Sem evento, ou com responsável, a conversa vazia é legítima e entra.
 */
export function cardEsperaAMensagem(card, eventos = []) {
  if (!eventos.length || !card || ehGrupo(card)) return false;
  if (card.ultima_mensagem || card.atendente_id != null || card.mensagens_bloqueadas === true) return false;
  if (Array.isArray(card.mensagens) && card.mensagens.length > 0) return false;
  return String(card.status_atendimento_real ?? card.status_atendimento ?? "") === "aberta";
}

/**
 * Refetch do card (`atualizar_conversa`) enquanto a mensagem que o trouxe ainda não foi gravada: o
 * GET diz "sem mensagens" e derrubaria o selo e o card que acabou de nascer da prévia.
 */
export function preservarPreviaPendente(chat, linhaAtual, agora = Date.now()) {
  if (!chat || Number(linhaAtual?.ui_previa_pendente_ate || 0) <= agora) return chat;
  if (Array.isArray(chat.mensagens) && chat.mensagens.length > 0) return chat;
  return combinarCardComEventos(chat, [{ ultima_mensagem_preview: linhaAtual.ultima_mensagem }], agora);
}

function previaDoEvento(evento) {
  return evento?.ultima_mensagem_preview ?? evento?.ultima_mensagem ?? null;
}

function ehGrupo(chat) {
  return chat?.is_group === true || String(chat?.tipo || "").toLowerCase() === "grupo";
}

/**
 * Card completo = resposta do GET + o que os eventos já contaram.
 * @param {any} chat      resposta de GET /chats/:id?lista=1
 * @param {any[]} eventos em ordem de chegada
 */
export function combinarCardComEventos(chat, eventos = [], agora = Date.now()) {
  if (!chat) return chat;
  const card = { ...chat };

  for (const evento of eventos) {
    for (const chave of CHAVES_DE_ATENDIMENTO) {
      // `status_atendimento: null` num evento é "não informado" (grupo/lista), não um estado.
      if (evento[chave] === undefined) continue;
      if (evento[chave] === null && chave.startsWith("status_atendimento")) continue;
      if (chave === "departamento_id" && String(evento.departamento_id ?? "") !== String(card.departamento_id ?? "")) {
        // Nome do setor antigo não pode ficar no card do setor novo.
        card.setor = evento.setor ?? null;
        card.departamento = evento.departamento ?? null;
        card.departamentos = evento.departamentos ?? null;
      }
      card[chave] = evento[chave];
    }
    if (evento.tem_novas_mensagens === true) {
      card.tem_novas_mensagens = true;
      card.lida = false;
    }
  }

  const mensagens = Array.isArray(card.mensagens) ? card.mensagens : [];
  const ultima = pickNewerMessage(
    ...eventos.map(previaDoEvento),
    card.ultima_mensagem_preview,
    card.ultima_mensagem,
    mensagens[mensagens.length - 1]
  );
  if (ultima) {
    card.ultima_mensagem = ultima;
    card.ultima_mensagem_preview = ultima;
    if (ultima.criado_em) card.ultima_atividade = ultima.criado_em;
  }

  /*
   * O GET esconde o selo e o status de quem "não tem mensagem" — e a mensagem que reabriu a
   * conversa ainda não foi gravada (o robô responde antes). Se o evento já traz a prévia, a
   * conversa TEM mensagem: o card entra na fila agora, e não daqui a alguns segundos.
   */
  if (mensagens.length === 0 && ultima && card.mensagens_bloqueadas !== true && !ehGrupo(card)) {
    const real = card.status_atendimento_real ?? card.status_atendimento ?? null;
    if (!card.status_atendimento) card.status_atendimento = real;
    card.sem_mensagens = false;
    card.exibir_badge_aberta = String(real || "") !== "mensagem_disparada";
    card.ui_previa_pendente_ate = agora + PREVIA_PENDENTE_TTL_MS;
  }
  return card;
}
