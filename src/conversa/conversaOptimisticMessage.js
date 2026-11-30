import { useChatStore } from "../chats/chatsStore";
import { useConversaStore } from "./conversaStore";
import { useAuthStore } from "../auth/authStore";
import { isGroupConversation } from "../utils/conversaUtils";
import { getDisplayName } from "../chats/chatListDisplay";
import { allocStableInsertSeq, isOutgoingLike, toMillis } from "./conversaOutboundMediaMerge";
import { estimatedServerNowMs } from "./serverClockSkew";
import {
  fileToPreviewURL,
  getAudioFilename,
  isAudioFile,
  isImageFile,
  isVideoFile,
} from "./utils/conversaViewHelpers";

/** @returns {string} */
export function createOptimisticTempId() {
  return `temp-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

let optimisticOrderCounter = 0;

function namesLookTheSame(a, b) {
  const x = String(a || "").trim().toLowerCase();
  const y = String(b || "").trim().toLowerCase();
  return Boolean(x && y && x === y);
}

/**
 * Âncora da bolha otimista: nunca anterior à última mensagem já na thread.
 * `Date.now()` perde para `criado_em` do servidor quando o relógio local atrasou
 * alguns ms (envio em sequência no mesmo minuto) — a bolha nascia no meio e
 * só ia para o fim na reconciliação (~1s).
 */
export function resolveOptimisticCriadoEm(nowMs, existingMensagens = []) {
  let ms = Number(nowMs);
  if (!Number.isFinite(ms)) ms = Date.now();
  const list = Array.isArray(existingMensagens) ? existingMensagens : [];
  for (let i = 0; i < list.length; i++) {
    const t = toMillis(list[i]?.criado_em);
    if (Number.isFinite(t) && t >= ms) ms = t + 1;
  }
  return new Date(ms).toISOString();
}

/**
 * Nome do atendente na bolha otimista. Não usa o nome do contato/conversa
 * (JWT ou `user.nome` às vezes coincide com o título do chat de teste).
 */
export function pickOptimisticUsuarioNome({ authNome, contactNome, lastOutgoingNomes = [] } = {}) {
  const auth = String(authNome || "").trim();
  const contact = String(contactNome || "").trim();
  if (auth && !namesLookTheSame(auth, contact)) return auth;
  const extras = Array.isArray(lastOutgoingNomes) ? lastOutgoingNomes : [];
  for (let i = 0; i < extras.length; i++) {
    const nome = String(extras[i] || "").trim();
    if (nome && !namesLookTheSame(nome, contact)) return nome;
  }
  return auth;
}

function lastOutgoingUsuarioNomesFromStore(mensagens) {
  const list = Array.isArray(mensagens) ? mensagens : [];
  const names = [];
  for (let i = list.length - 1; i >= 0 && names.length < 8; i--) {
    const m = list[i];
    if (!isOutgoingLike(m)) continue;
    const n = String(m?.usuario_nome || "").trim();
    if (n) names.push(n);
  }
  return names;
}

/**
 * Timestamp + seq monotônicos — envios rápidos não colidem na ordenação/dedupe.
 * O `_stableInsertSeq` vem do MESMO alocador global das mensagens recebidas ao vivo
 * (allocStableInsertSeq), garantindo uma ordem de chegada única entre enviadas e recebidas.
 * Antes eram dois contadores independentes começando no mesmo valor, então a sequência não
 * refletia a ordem real entre bolhas out/in e a posição “pulava”.
 */
function nextOptimisticInsertTiming() {
  const ord = optimisticOrderCounter++;
  let existing = [];
  try {
    existing = useConversaStore.getState?.().mensagens || [];
  } catch {
    existing = [];
  }
  return {
    // Relógio do SERVIDOR estimado (não `Date.now()`): `criado_em` é gravado pelo backend,
    // e com os relógios dessincronizados a reconciliação jogava a mensagem para frente,
    // deixando uma bolha otimista mais nova atrás dela (rajada fora de ordem).
    criado_em: resolveOptimisticCriadoEm(estimatedServerNowMs() + ord, existing),
    _stableInsertSeq: allocStableInsertSeq(),
  };
}

/**
 * Autoria do atendente logado para a bolha otimista.
 * Sem isto, `enviado_por_usuario`/`usuario_nome` só chegavam na reconciliação do servidor,
 * fazendo o nome "saltar" para cima da mensagem depois de entregue (layout shift). Nascendo
 * já com a autoria, o nome aparece de imediato e a reconciliação não muda o layout.
 * O merge da store é `{...otimista, ...realMsg}`, então estes campos sobrevivem mesmo quando
 * a resposta HTTP não os repete.
 */
function currentUserAuthorFields() {
  const user = useAuthStore.getState?.().user;
  const authNome = String(user?.nome ?? user?.name ?? user?.nome_completo ?? "").trim();
  let contactNome = "";
  let lastOutgoingNomes = [];
  try {
    const st = useConversaStore.getState?.();
    contactNome = st?.conversa ? String(getDisplayName(st.conversa) || "").trim() : "";
    lastOutgoingNomes = lastOutgoingUsuarioNomesFromStore(st?.mensagens);
  } catch {
    contactNome = "";
    lastOutgoingNomes = [];
  }
  const nome = pickOptimisticUsuarioNome({ authNome, contactNome, lastOutgoingNomes });
  if (!nome) return {};
  return {
    enviado_por_usuario: true,
    usuario_nome: nome,
    ...(user?.id != null && String(user.id).trim() !== "" ? { autor_usuario_id: user.id } : {}),
  };
}

function normalizeOptimisticConversaId(conversaId) {
  if (typeof conversaId === "number" && Number.isFinite(conversaId)) return conversaId;
  const raw = String(conversaId ?? "").trim();
  if (!raw) return conversaId;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : raw;
  }
  return conversaId;
}

export function inferTipoFromFile(file, opts = {}) {
  if (!file) return "arquivo";
  if (opts.forceStickerType) return "sticker";
  if (isAudioFile(file)) return "audio";
  if (isVideoFile(file)) return "video";
  if (isImageFile(file)) return "imagem";
  return "arquivo";
}

function previewLabelForTipo(tipo, file, caption) {
  const leg = String(caption || "").trim();
  if (leg) return leg;
  const t = String(tipo || "").toLowerCase();
  if (t === "audio" || t === "ptt" || t === "voice") return "(áudio)";
  if (t === "video" || t === "vídeo") return "(vídeo)";
  if (t === "sticker") return "(figurinha)";
  if (t === "imagem") return "(imagem)";
  return file?.name || "arquivo";
}

/** Rótulos de prévia que a bolha local guarda em `texto` quando não há legenda. */
const ROTULOS_PREVIA_MIDIA = new Set([
  "(imagem)",
  "(foto)",
  "(vídeo)",
  "(video)",
  "(figurinha)",
  "(áudio)",
  "(audio)",
  "(arquivo)",
  "(documento)",
  "(mídia)",
  "(midia)",
]);

/**
 * Legenda a reenviar quando uma mídia LOCAL (blob, sem id no servidor) é reenviada pelo
 * "Tentar novamente" (27/11/2026). Antes o reenvio usava `texto`, que guarda o rótulo de
 * prévia — o cliente recebia a foto com a legenda "(imagem)". Figurinha nunca tem legenda.
 */
export function legendaParaReenvioLocal(msg) {
  if (!msg) return "";
  if (String(msg.tipo || "").toLowerCase() === "sticker") return "";
  if (typeof msg._legendaEnvio === "string") return msg._legendaEnvio.trim();
  // Bolha sem o campo (montada fora do builder): só aceita `texto` que não seja rótulo/arquivo.
  const t = typeof msg.texto === "string" ? msg.texto.trim() : "";
  if (!t || ROTULOS_PREVIA_MIDIA.has(t.toLowerCase())) return "";
  const nome = String(msg.nome_arquivo || "").trim();
  if (nome && t.toLowerCase() === nome.toLowerCase()) return "";
  return t;
}

/**
 * Bolha outbound imediata (texto ou mídia local).
 * @param {object} params
 */
export function buildOptimisticOutgoingMessage(params) {
  const conversaId = params?.conversaId;
  const normalizedConversaId = normalizeOptimisticConversaId(conversaId);
  const tempId = params?.tempId || createOptimisticTempId();
  const timing = nextOptimisticInsertTiming();
  const base = {
    tempId,
    client_temp_id: tempId,
    conversa_id: normalizedConversaId,
    direcao: "out",
    status: "pending",
    status_mensagem: "pending",
    criado_em: timing.criado_em,
    _stableInsertSeq: timing._stableInsertSeq,
    reply_meta: params?.replyMeta || undefined,
    ...currentUserAuthorFields(),
  };

  const file = params?.file;
  if (file) {
    const tipo = inferTipoFromFile(file, { forceStickerType: params?.forceStickerType });
    let blobUrl = null;
    try {
      blobUrl = fileToPreviewURL(file);
    } catch {
      blobUrl = null;
    }
    const nome = isAudioFile(file) ? getAudioFilename(file) : file?.name || "arquivo";
    const preview = previewLabelForTipo(tipo, file, params?.caption);
    const durationMs = Number(file?.__zaperpAudioDurationMs);
    const elapsedMs = Number(file?.__zaperpAudioElapsedMs);
    const audioDuracaoSec =
      Number.isFinite(durationMs) && durationMs > 0
        ? Math.max(1, Math.round(durationMs / 1000))
        : Number.isFinite(elapsedMs) && elapsedMs > 0
          ? Math.max(1, Math.round(elapsedMs / 1000))
          : null;
    const forceVoice =
      params?.forceVoiceType === true ||
      params?.tipo === "voice" ||
      params?.tipo === "ptt";
    return {
      ...base,
      tipo: forceVoice ? "voice" : tipo,
      texto: preview,
      conteudo: preview,
      // Legenda REAL digitada pelo atendente (27/11/2026). `texto` guarda o rótulo de prévia
      // ("(imagem)", "(vídeo)", "(figurinha)", nome do arquivo) quando não há legenda — o
      // reenvio local (ConversaView.reenviarMensagemFalha) lê ESTE campo para nunca mandar o
      // rótulo ao cliente como se fosse a legenda.
      _legendaEnvio: String(params?.caption ?? "").trim(),
      nome_arquivo: nome,
      tamanho: file.size,
      ...(file?.size != null ? { tamanho_bytes: file.size } : {}),
      ...(file?.lastModified != null ? { file_last_modified: file.lastModified } : {}),
      ...(audioDuracaoSec != null ? { audio_duracao_sec: audioDuracaoSec } : {}),
      ...(blobUrl
        ? { url: blobUrl, url_absoluta: blobUrl, _optimisticBlobUrl: blobUrl }
        : {}),
    };
  }

  const body = String(params?.texto ?? params?.conteudo ?? "").trim();
  return {
    ...base,
    tipo: "texto",
    texto: body,
    conteudo: body,
  };
}

/** Revoga blob local após URL definitiva do servidor. */
export function revokeOptimisticBlobFromMessage(msg) {
  const blob = msg?._optimisticBlobUrl;
  if (!blob || !String(blob).startsWith("blob:")) return;
  try {
    URL.revokeObjectURL(blob);
  } catch {
    /* ignore */
  }
}

function hasTrustedPersistedMediaUrl(msg) {
  const url = String(msg?.url || msg?.url_absoluta || "").trim();
  if (!url || url.startsWith("blob:")) return false;
  if (url.startsWith("/uploads/") || url.includes("/uploads/")) return true;
  if (/^https?:\/\//i.test(url)) return true;
  return false;
}

function pickTrustedMediaUrl(row) {
  const directUrl = String(row?.url || "").trim();
  if (hasTrustedPersistedMediaUrl({ url: directUrl })) return directUrl;

  const absoluteUrl = String(row?.url_absoluta || "").trim();
  if (hasTrustedPersistedMediaUrl({ url_absoluta: absoluteUrl })) return absoluteUrl;

  return "";
}

function pickClientTempId(row) {
  const v = row?.client_temp_id ?? row?.clientTempId ?? row?.temp_id ?? row?.tempId;
  if (v == null || String(v).trim() === "") return null;
  return String(v).trim();
}

function pickFileLastModified(row) {
  const v = row?.file_last_modified ?? row?.fileLastModified ?? row?.lastModified;
  if (v == null || String(v).trim?.() === "") return null;
  return v;
}

export function cleanupOptimisticBlobFields(merged) {
  return merged;
}

function buildArquivoReconcileRow(row, conversaId) {
  if (!row || typeof row !== "object") return null;
  const convId = row.conversa_id ?? row.id_conversa ?? row.conversation_id ?? row.conversationId ?? row.conversa?.id ?? row.chat?.id ?? null;
  if (convId == null || String(convId).trim() === "") return null;
  if (conversaId != null && String(convId) !== String(conversaId)) return null;
  let id = row.id ?? row.mensagem_id ?? row.message_id;
  if (id != null && convId != null && String(id) === String(convId)) {
    const alt = row.mensagem_id ?? row.message_id;
    id = alt != null && String(alt).trim() !== "" && String(alt) !== String(convId) ? alt : null;
  }
  const clientTempId = pickClientTempId(row);
  const wa = row.whatsapp_id;
  if ((id == null || String(id).trim() === "") && !wa && !clientTempId) return null;

  const trustedUrl = pickTrustedMediaUrl(row);
  const fileLastModified = pickFileLastModified(row);

  return {
    ...(id != null && String(id).trim() !== "" ? { id } : {}),
    conversa_id: convId,
    direcao: row.direcao ?? "out",
    status: row.status ?? row.status_mensagem ?? "pending",
    status_mensagem: row.status_mensagem ?? row.status ?? "pending",
    ...(row.tipo ? { tipo: row.tipo } : {}),
    ...(trustedUrl ? { url: trustedUrl, url_absoluta: trustedUrl } : {}),
    ...(row.nome_arquivo ? { nome_arquivo: row.nome_arquivo } : {}),
    ...(row.texto != null ? { texto: row.texto, conteudo: row.conteudo ?? row.texto } : {}),
    ...(wa ? { whatsapp_id: wa } : {}),
    ...(clientTempId ? { client_temp_id: clientTempId } : {}),
    ...(row.tamanho != null ? { tamanho: row.tamanho } : {}),
    ...(row.tamanho_bytes != null ? { tamanho_bytes: row.tamanho_bytes } : {}),
    ...(fileLastModified != null ? { file_last_modified: fileLastModified } : {}),
    // Sem citação na resposta o campo nem entra: `{...bolha, ...linha}` mantém a da bolha.
    ...(row.reply_meta && typeof row.reply_meta === "object" ? { reply_meta: row.reply_meta } : {}),
  };
}

/** Normaliza corpo da API POST /chats/:id/mensagens (texto) para reconciliação. */
export function normalizeTextSendApiToMessage(data, conversaId) {
  if (!data || typeof data !== "object") return null;
  const m = data.mensagem && typeof data.mensagem === "object" ? data.mensagem : data;
  if (!m || typeof m !== "object") return null;
  
  const row = {
    ...m,
    conversa_id: m.conversa_id ?? data.conversa_id ?? data.id_conversa ?? data.conversation_id ?? data.conversationId,
    direcao: m.direcao ?? data.direcao ?? "out",
    texto: m.texto ?? m.conteudo ?? data.texto,
    conteudo: m.conteudo ?? m.texto ?? data.texto,
    client_temp_id: m.client_temp_id ?? data.client_temp_id ?? data.clientTempId,
    whatsapp_id: m.whatsapp_id ?? data.whatsapp_id,
    id: m.id ?? data.id,
    status: m.status ?? m.status_mensagem ?? data.status,
    status_mensagem: m.status_mensagem ?? m.status ?? data.status_mensagem ?? data.status,
  };
  
  // ⭐ OTIMIZAÇÃO: buildArquivoReconcileRow já lida com todas as propriedades necessárias ou retorna null.
  return buildArquivoReconcileRow(row, conversaId);
}

/** Normaliza corpo da API POST /chats/:id/arquivo para reconciliação. */
export function normalizeArquivoApiToMessage(data, conversaId) {
  if (!data || typeof data !== "object") return null;
  const m = data.mensagem && typeof data.mensagem === "object" ? data.mensagem : data;
  if (!m || typeof m !== "object") return null;
  return buildArquivoReconcileRow(
    {
      ...m,
      conversa_id: m.conversa_id ?? data.conversa_id ?? data.id_conversa ?? data.conversation_id ?? data.conversationId,
      direcao: m.direcao ?? data.direcao ?? "out",
      client_temp_id: m.client_temp_id ?? data.client_temp_id ?? data.clientTempId ?? data.temp_id ?? data.tempId,
      file_last_modified:
        m.file_last_modified ?? data.file_last_modified ?? data.fileLastModified ?? data.lastModified,
      url: m.url ?? data.url,
      url_absoluta: m.url_absoluta ?? data.url_absoluta,
    },
    conversaId
  );
}

/**
 * Extrai reconciliações por tempId a partir da resposta do POST /arquivo (single ou lote).
 * @returns {{ tempId: string, realMsg: object }[]}
 */
export function extractArquivoApiReconciliations(data, conversaId, tempIds = []) {
  if (!data || typeof data !== "object") return [];
  const out = [];

  // ⭐ CORREÇÃO: Verifica explicitamente se a estrutura é um Lote através da chave .results
  if (Array.isArray(data.results)) {
    data.results.forEach((row, idx) => {
      if (!row?.ok) return;
      const realMsg = buildArquivoReconcileRow(row, conversaId);
      if (!realMsg) return;
      const tempId =
        pickClientTempId(row) ||
        (Array.isArray(tempIds) && tempIds[idx] != null ? tempIds[idx] : null);
      if (tempId) out.push({ tempId, realMsg });
    });
  } else {
    // Se não houver a propriedade results, cai de forma segura no tratamento de objeto único
    const single = normalizeArquivoApiToMessage(data, conversaId);
    if (single) {
      const tempId =
        pickClientTempId(data) ||
        (Array.isArray(tempIds) && tempIds[0] != null ? tempIds[0] : null);
      if (tempId) out.push({ tempId, realMsg: single });
    }
  }
  return out;
}

/** Resultados com falha parcial do POST /arquivo (lote). */
export function extractArquivoApiFailures(data, tempIds = []) {
  if (!data || typeof data !== "object" || !Array.isArray(data.results)) return [];
  const failures = [];
  data.results.forEach((row, idx) => {
    if (row?.ok) return;
    const tempId =
      pickClientTempId(row) ||
      (Array.isArray(tempIds) && tempIds[idx] != null ? tempIds[idx] : null);
    if (tempId) {
      failures.push({ tempId, error: row?.error || "Falha ao enviar arquivo." });
    }
  });
  return failures;
}

function forwardBodyFromSource(src) {
  const t = String(src?.texto || src?.conteudo || "").trim();
  if (t) return `[Encaminhado]\n${t}`;
  const url = src?.url_absoluta || src?.url;
  const nome = String(src?.nome_arquivo || "").trim();
  if (url) return `[Encaminhado]\n${nome ? `${nome}\n` : ""}${url}`;
  return "[Encaminhado]";
}

/**
 * Bolhas outbound imediatas ao encaminhar (uma por mensagem de origem).
 * @param {number|string} destConversaId
 * @param {object[]} sourceMsgs
 */
export function buildOptimisticForwardMessages(destConversaId, sourceMsgs) {
  if (destConversaId == null || !Array.isArray(sourceMsgs) || !sourceMsgs.length) return [];
  const cid = normalizeOptimisticConversaId(destConversaId);
  // Mesma razão do envio normal: a âncora segue o relógio do servidor, não o do navegador.
  const baseMs = estimatedServerNowMs();
  return sourceMsgs.map((src, idx) => {
    const tempId = createOptimisticTempId();
    const tipoRaw = String(src?.tipo || "texto").toLowerCase();
    const tipo = tipoRaw === "vídeo" ? "video" : tipoRaw;
    const isText = tipo === "texto" || !tipo;
    
    // ⭐ OTIMIZAÇÃO: Removido previewLabelForTipo redundante visto que o body já é gerado em texto simples aqui
    const body = forwardBodyFromSource(src);
    const criado_em = new Date(baseMs + idx).toISOString();
    
    const out = {
      tempId,
      client_temp_id: tempId,
      conversa_id: cid,
      direcao: "out",
      status: "pending",
      status_mensagem: "pending",
      criado_em,
      encaminhado: true,
      tipo: isText ? "texto" : tipo,
      texto: body,
      conteudo: body,
      ...currentUserAuthorFields(),
    };
    const url = src?.url_absoluta || src?.url;
    if (url && !String(url).startsWith("blob:")) {
      out.url = url;
      out.url_absoluta = src?.url_absoluta || url;
    }
    if (src?.nome_arquivo) out.nome_arquivo = src.nome_arquivo;
    if (src?.tamanho != null) out.tamanho = src.tamanho;
    if (src?.tamanho_bytes != null) out.tamanho_bytes = src.tamanho_bytes;
    if (src?.file_last_modified != null) out.file_last_modified = src.file_last_modified;
    return out;
  });
}

/** Insere otimistas no thread aberto + preview na lista; retorna tempIds na ordem. */
export function pushOptimisticForwardToDest(destConversaId, sourceMsgs, conversaMeta, storeActions) {
  const built = buildOptimisticForwardMessages(destConversaId, sourceMsgs);
  if (!built.length) return [];
  const isOpen =
    storeActions?.selectedId != null &&
    String(storeActions.selectedId) === String(destConversaId);
  built.forEach((m) => {
    if (isOpen && typeof storeActions?.anexarMensagemImediata === "function") {
      storeActions.anexarMensagemImediata(m);
    }
    bumpChatListWithOptimisticMessage(destConversaId, m, conversaMeta);
  });
  return built.map((m) => m.tempId);
}

/** Reconcilia tempIds com resposta do POST /encaminhar (single ou batch). */
export function reconcileForwardOptimisticTemps(tempIds, apiOutcome, reconciliarMensagem) {
  if (!tempIds?.length || typeof reconciliarMensagem !== "function") return;
  if (!apiOutcome) return;

  if (apiOutcome.kind === "single" && apiOutcome.mensagem) {
    reconciliarMensagem(tempIds[0], apiOutcome.mensagem);
    return;
  }

  if (apiOutcome.kind === "batch" && Array.isArray(apiOutcome.encaminhamentos)) {
    const items = apiOutcome.encaminhamentos;
    for (let i = 0; i < tempIds.length && i < items.length; i++) {
      const item = items[i];
      if (!item?.ok) continue;
      const real = item.mensagem ?? item.message ?? item.msg;
      if (real) reconciliarMensagem(tempIds[i], real);
    }
  }
}

/**
 * Primeiro envio em conversa Aberta: o atendente assume na hora.
 * Sem isso o card fica "Aberta", o preview não segue o outbound e a fila
 * dos outros atendentes não esvazia até um F5.
 */
export function shouldAutoAssumirOnOutgoingSend(source, user, opts = {}) {
  if (!source || opts.isGroup === true) return false;
  if (!user?.id || !canAssumirUser(user)) return false;
  const status = String(
    source.status_atendimento_real ?? source.status_atendimento ?? ""
  )
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_");
  if (status === "fechada" || status === "encerrada" || status === "finalizada" || status === "finalizado") {
    return false;
  }
  const atendenteId = source.atendente_id ?? source.responsavel_id ?? null;
  if (atendenteId != null && atendenteId !== "" && String(atendenteId) !== String(user.id)) {
    return false;
  }
  if (status === "em_atendimento" || status === "aguardando_cliente") return false;
  // "mensagem_disparada" sem responsável: o backend também assume no envio
  // (conversationPolicy → executarAssumirConversa ⇒ em_atendimento). Sem isto o card
  // seguia "Mensagem disparada" até o realtime e a busca não levava à Minha fila.
  return status === "aberta" || status === "ociosa" || status === "mensagem_disparada" || !status;
}

/**
 * Patch otimista de status para um envio do atendente (texto/mídia), ou `null` quando o envio
 * não muda o status. Espelha o backend:
 * - conversa livre (ou "aberta" minha / mensagem disparada sem dono) é assumida ⇒ em_atendimento;
 * - todo envio de atendente numa conversa em atendimento marca `aguardando_cliente_desde`
 *   (tryMarkWaitingAfterHumanOutbound), fora do modo simples ⇒ "Aguardando cliente" JÁ no
 *   clique, sem passar por "Em atendimento" (24/11/2026). A única exceção do backend (texto
 *   igual à mensagem de ausência) é corrigida pelo realtime do envio
 *   (`aguardando_cliente_desde_atual`);
 * - assumir encerra a espera de campanha (encerrarEsperaDeCampanhaAoAssumir).
 * aguardando_cliente manual / pagamento_pendente / em_atraso não mudam (o backend também não).
 */
export function buildOutgoingStatusOptimisticPatch(source, user, opts = {}) {
  if (!source || opts.isGroup === true || isGroupConversation(source)) return null;
  const conversaId = opts.conversaId ?? source.id;
  if (conversaId == null) return null;
  const status = String(source.status_atendimento_real ?? source.status_atendimento ?? "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_");
  const autoAssumir = shouldAutoAssumirOnOutgoingSend(source, user, opts);
  if (!autoAssumir && status !== "em_atendimento") return null;
  const modoSimples =
    user?.atendimento_modo_simples === true || source?.atendimento_modo_simples === true;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  return {
    id: conversaId,
    status_atendimento: "em_atendimento",
    status_atendimento_real: "em_atendimento",
    exibir_badge_aberta: false,
    tem_novas_mensagens_em_atendimento: false,
    ui_status_optimistic_at: nowMs,
    ...(!modoSimples ? { aguardando_cliente_desde: new Date(nowMs).toISOString() } : {}),
    ...(autoAssumir && user?.id != null
      ? { atendente_id: user.id, atendente_nome: user?.nome ?? null }
      : {}),
    ...(autoAssumir && source?.aguardando_resposta_campanha === true
      ? { aguardando_resposta_campanha: false }
      : {}),
  };
}

/**
 * Busca global → primeiro envio: decide se a conversa passará a pertencer à Minha fila.
 * A navegação só deve ocorrer quando o envio realmente assume uma conversa livre ou
 * reabre uma encerrada; admin enviando numa conversa de outro atendente permanece onde está.
 */
export function shouldMoveSearchedConversationToMinhaFila(source, user, opts = {}) {
  if (opts.searchActive !== true || !source || !user?.id) return false;
  // Modo simples não tem a aba Minha fila (vira "aguardando_atendente").
  if (user?.atendimento_modo_simples === true) return false;
  // Grupo só pertence à Minha fila quando o próprio atendente o fixou (mesma regra da lista).
  if (opts.isGroup === true || isGroupConversation(source)) return source.fixada === true;

  const status = String(
    source.status_atendimento_real ?? source.status_atendimento ?? ""
  )
    .toLowerCase()
    .trim()
    .replace(/\s+/g, "_");
  const closed =
    status === "fechada" ||
    status === "encerrada" ||
    status === "finalizada" ||
    status === "finalizado";

  // Encerrada: o envio reabre para quem enviou. Sem `allowReopen` (envios que não passam
  // pelo reabrir), ela continua encerrada e, portanto, fora da Minha fila.
  if (closed) return opts.allowReopen !== false && source.mensagens_bloqueadas !== true;
  // Já é minha (responsável ou co-atendente ativo): continua na Minha fila depois do envio.
  if (isConversaJaVinculadaAoUsuario(source, user, status)) return true;
  return shouldAutoAssumirOnOutgoingSend(source, user, opts);
}

/**
 * A conversa já está na Minha fila de `user` antes do envio (não muda de dono com ele).
 * Permite trocar de aba no próprio clique, sem esperar o servidor.
 */
export function isConversaJaVinculadaAoUsuario(source, user, statusNormalizado = null) {
  if (!source || !user?.id) return false;
  if (source.aguardando_resposta_campanha === true) return false;
  const status =
    statusNormalizado ??
    String(source.status_atendimento_real ?? source.status_atendimento ?? "")
      .toLowerCase()
      .trim()
      .replace(/\s+/g, "_");
  if (
    status !== "em_atendimento" &&
    status !== "aguardando_cliente" &&
    status !== "pagamento_pendente" &&
    status !== "em_atraso"
  ) {
    return false;
  }
  if (source.participante_ativo === true) return true;
  const atendenteId = source.atendente_id ?? source.responsavel_id ?? null;
  return atendenteId != null && atendenteId !== "" && String(atendenteId) === String(user.id);
}

/** A lista lateral está mostrando resultados de busca (termo imediato ou debounced). */
export function isChatListSearchActive(chatState = useChatStore.getState()) {
  return chatState?.chatListSearchActive === true || chatState?.chatListSearchDebounced === true;
}

/**
 * Fonte de verdade local da conversa para decidir a ida à Minha fila: a linha da lista
 * (tem `fixada`, `participante_ativo`…) sobreposta pela conversa aberta (estado mais novo).
 */
export function resolveConversaParaMinhaFila(conversaId, fallback = null) {
  const convState = useConversaStore.getState();
  const openConv =
    convState.conversa && String(convState.conversa.id) === String(conversaId) ? convState.conversa : null;
  const row = (useChatStore.getState().chats || []).find((item) => String(item?.id) === String(conversaId));
  if (!openConv && !row) return fallback || null;
  return { ...(fallback || {}), ...(row || {}), ...(openConv || {}) };
}

/**
 * Busca → envio: sai da pesquisa e mostra a Minha fila (como o WhatsApp volta para a lista
 * de conversas com o chat no topo). Só age se o atendente continua nesta conversa — uma
 * resposta HTTP atrasada não pode trocar a lista depois de ele ter aberto outro chat.
 */
export function requestMinhaFilaAposEnvioDaBusca(conversaId) {
  if (conversaId == null) return false;
  if (String(useConversaStore.getState().selectedId ?? "") !== String(conversaId)) return false;
  useChatStore.getState().requestChatListTab?.("minha_fila", { clearSearch: true, resetScope: true });
  return true;
}

/**
 * Para envios que não passam pela bolha otimista nem pelo reabrir (contato, localização,
 * enquete, catálogo): depois do aceite do servidor, se a conversa veio da busca e agora é da
 * Minha fila, troca a lista. Encerrada não conta (esses envios não reabrem).
 */
export function moverParaMinhaFilaSeEnvioVeioDaBusca(conversaId) {
  if (conversaId == null || !isChatListSearchActive()) return false;
  const source = resolveConversaParaMinhaFila(conversaId);
  const user = useAuthStore.getState().user;
  const ok = shouldMoveSearchedConversationToMinhaFila(source, user, {
    searchActive: true,
    allowReopen: false,
  });
  return ok ? requestMinhaFilaAposEnvioDaBusca(conversaId) : false;
}

function canAssumirUser(user) {
  const role = String(user?.role || user?.perfil || "").toLowerCase();
  return role === "admin" || role === "supervisor" || role === "atendente";
}

/** Atualiza preview na lista lateral (mesma regra do envio de texto). */
export function bumpChatListWithOptimisticMessage(conversaId, optimisticMsg, conversaMeta, rowPatch = null) {
  if (!conversaId || !optimisticMsg) return;
  const chatStore = useChatStore.getState();
  const chats = chatStore.chats || [];
  const jaNaLista = chats.some((c) => String(c?.id) === String(conversaId));
  const extra = rowPatch && typeof rowPatch === "object" ? rowPatch : {};

  if (!jaNaLista && conversaMeta) {
    const nome =
      conversaMeta?.contato_nome ||
      conversaMeta?.nome_contato_cache ||
      conversaMeta?.cliente_nome ||
      conversaMeta?.nome_grupo;
    chatStore.addChat({
      id: conversaId,
      contato_nome: nome || undefined,
      foto_perfil: conversaMeta?.foto_perfil,
      ultima_mensagem: optimisticMsg,
      ...extra,
    });
  } else {
    // ⭐ CORREÇÃO: Colocado no else para evitar dupla mutação no Zustand se o chat acabou de ser criado pelo addChat
    if (typeof chatStore.setUltimaMensagemEBump === "function") {
      chatStore.setUltimaMensagemEBump(conversaId, optimisticMsg, extra);
    } else {
      chatStore.setUltimaMensagem(conversaId, optimisticMsg);
      if (Object.keys(extra).length > 0) chatStore.updateChat({ id: conversaId, ...extra });
      chatStore.bumpChatToTop(conversaId);
    }
  }
}

/**
 * Reconcilia o preview otimista da lista com a linha persistida retornada pelo backend.
 * Só substitui quando o card ainda aponta para o mesmo tempId; assim uma resposta HTTP
 * atrasada nunca pisa numa mensagem mais nova enviada logo depois.
 */
export function reconcileOptimisticChatListPreview(chatRow, tempId, realMsg) {
  if (!chatRow || !tempId || !realMsg) return null;
  const current = chatRow.ultima_mensagem || chatRow.ultima_mensagem_preview;
  if (!current) return null;
  const currentTempId =
    current.tempId ??
    current.client_temp_id ??
    current.clientTempId ??
    current.temp_id;
  if (currentTempId == null || String(currentTempId) !== String(tempId)) return null;

  return {
    ...current,
    ...realMsg,
    conversa_id: realMsg.conversa_id ?? current.conversa_id ?? chatRow.id,
    client_temp_id:
      realMsg.client_temp_id ??
      realMsg.clientTempId ??
      current.client_temp_id ??
      current.tempId ??
      tempId,
    criado_em: realMsg.criado_em ?? current.criado_em,
  };
}

/**
 * Modo simples: ao enviar resposta do CRM, muda imediatamente para aguardando cliente
 * (sai da aba Aguardando atendente) + atualiza preview na lista.
 * @returns {{ revert: (() => void)|null }}
 */
export function applyModoSimplesClienteOnOutgoingSend(conversaId, optimisticMsg, opts = {}) {
  const { conversaMeta, modoSimplesAtivo, bumpList = true } = opts;
  if (!modoSimplesAtivo || !conversaId || isGroupConversation(conversaMeta)) {
    return { revert: null };
  }

  const patch = {
    modo_simples_aguardando: "cliente",
    atendimento_modo_simples: true,
  };

  const convStore = useConversaStore.getState();
  const chatStore = useChatStore.getState();
  const openConv =
    convStore.conversa && String(convStore.conversa.id) === String(conversaId)
      ? convStore.conversa
      : null;
  const row = (chatStore.chats || []).find((c) => String(c?.id) === String(conversaId));

  const revertOpen = openConv
    ? {
        id: conversaId,
        modo_simples_aguardando: openConv.modo_simples_aguardando ?? null,
        atendimento_modo_simples: openConv.atendimento_modo_simples === true,
      }
    : null;
  const revertRow = row
    ? {
        id: conversaId,
        modo_simples_aguardando: row.modo_simples_aguardando ?? null,
        atendimento_modo_simples: row.atendimento_modo_simples === true,
      }
    : null;

  convStore.patchConversa({
    id: conversaId,
    ...patch,
    ...(optimisticMsg
      ? { ultima_mensagem: optimisticMsg, ultima_mensagem_preview: optimisticMsg }
      : {}),
  });

  if (bumpList && optimisticMsg) {
    bumpChatListWithOptimisticMessage(conversaId, optimisticMsg, conversaMeta, patch);
  } else {
    chatStore.updateChat({ id: conversaId, ...patch });
  }
  chatStore.requestChatListResync?.();

  return {
    revert: () => {
      if (revertOpen) convStore.patchConversa(revertOpen);
      if (revertRow) chatStore.updateChat(revertRow);
    },
  };
}
