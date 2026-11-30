/**
 * Responder (citar) com mídia (29/11/2026): a citação nasce na bolha, sobrevive ao reconcile e ao
 * socket, e vai junto no reenvio pela fila durável (IndexedDB).
 * Executar: node --import ./scripts/vite-env-shim.mjs scripts/test-citacao-midia.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/* ---------- IndexedDB mínimo em memória (só o que a mediaOutbox usa) ---------- */
const itensIdb = new Map();
const pedido = (fn) => {
  const req = {};
  queueMicrotask(() => {
    req.result = fn();
    req.onsuccess?.();
  });
  return req;
};
globalThis.indexedDB = {
  open: () =>
    pedido(() => ({
      transaction: () => ({
        objectStore: () => ({
          getAll: () => pedido(() => [...itensIdb.values()]),
          get: (k) => pedido(() => itensIdb.get(String(k))),
          put: (v) => pedido(() => void itensIdb.set(String(v.tempId), v)),
          delete: (k) => pedido(() => void itensIdb.delete(String(k))),
          clear: () => pedido(() => void itensIdb.clear()),
        }),
      }),
    })),
};

const { buildOptimisticOutgoingMessage, extractArquivoApiReconciliations } = await import(
  "../src/conversa/conversaOptimisticMessage.js"
);
const { useConversaStore } = await import("../src/conversa/conversaStore.js");
const { mergeMessageIntoListForTest } = await import("../src/conversa/conversaOutboundMediaMerge.js");
const outbox = await import("../src/conversa/mediaOutbox.js");
const { loadReplyMetaMap } = await import("../src/conversa/replyMeta.js");
const { default: api } = await import("../src/api/http.js");

const CONV = 77;
const CITACAO = {
  name: "Cliente",
  snippet: "Tem no estoque?",
  ts: 1_700_000_000_000,
  replyToId: "WAID.CITADA",
};
const foto = () => new File([new Uint8Array([1, 2, 3])], "foto.jpg", { type: "image/jpeg" });

/* 1) A bolha otimista de mídia nasce com a citação. */
const bolha = buildOptimisticOutgoingMessage({ conversaId: CONV, file: foto(), replyMeta: CITACAO });
assert.equal(bolha.tipo, "imagem");
assert.deepEqual(bolha.reply_meta, CITACAO, "a bolha de foto nasce citando");
const semCitacao = buildOptimisticOutgoingMessage({ conversaId: CONV, file: foto() });
assert.equal(semCitacao.reply_meta, undefined, "sem resposta aberta, sem citação");

/* 2) Resposta HTTP: traz a citação quando há; quando não há, o campo nem existe. */
const linhaHttp = (extra) => ({
  ok: true,
  results: [
    { ok: true, id: 900, conversa_id: CONV, client_temp_id: bolha.tempId, tipo: "imagem", url: "/uploads/foto.jpg", ...extra },
  ],
});
const [comMeta] = extractArquivoApiReconciliations(linhaHttp({ reply_meta: CITACAO }), CONV, [bolha.tempId]);
assert.deepEqual(comMeta.realMsg.reply_meta, CITACAO);
for (const vazio of [{}, { reply_meta: null }]) {
  const [sem] = extractArquivoApiReconciliations(linhaHttp(vazio), CONV, [bolha.tempId]);
  assert.ok(!("reply_meta" in sem.realMsg), "campo vazio não pode sobrescrever a citação da bolha");
}

/* 3) Reconcile por tempId e eco do socket preservam a citação. */
function prepararStore(msg) {
  useConversaStore.setState({ selectedId: CONV, conversa: { id: CONV }, mensagens: [msg] });
}
const naStore = (tempId) =>
  useConversaStore.getState().mensagens.find((m) => String(m.tempId ?? m.client_temp_id) === String(tempId));

for (const [nome, resposta] of [
  ["servidor sem reply_meta", {}],
  ["servidor com reply_meta", { reply_meta: CITACAO }],
]) {
  prepararStore({ ...bolha });
  const [{ tempId, realMsg }] = extractArquivoApiReconciliations(linhaHttp(resposta), CONV, [bolha.tempId]);
  useConversaStore.getState().reconciliarMensagem(tempId, realMsg);
  const depois = naStore(bolha.tempId);
  assert.equal(depois.id, 900, `${nome}: reconciliou`);
  assert.deepEqual(depois.reply_meta, CITACAO, `${nome}: a citação ficou na bolha`);
}

for (const [nome, reply_meta, esperado] of [
  ["nova_mensagem com reply_meta null", null, CITACAO],
  ["nova_mensagem sem o campo", undefined, CITACAO],
  ["nova_mensagem com a citação gravada", { ...CITACAO, snippet: "Tem no estoque?" }, CITACAO],
]) {
  const eco = {
    id: 900, conversa_id: CONV, client_temp_id: bolha.tempId, tipo: "imagem", direcao: "out",
    status: "pending", status_mensagem: "pending", url: "/uploads/foto.jpg", criado_em: bolha.criado_em,
    ...(reply_meta === undefined ? {} : { reply_meta }),
  };
  const lista = mergeMessageIntoListForTest([{ ...bolha }], CONV, eco);
  assert.equal(lista.length, 1, `${nome}: uma bolha só`);
  assert.deepEqual(lista[0].reply_meta, esperado, `${nome}: citação preservada`);
}

/* 4) Miniatura: o servidor corta em 500 caracteres; URL assinada cortada não abre. */
const thumb = `https://cdn.example/foto.jpg?sig=${"a".repeat(900)}`;
const comThumb = { ...bolha, reply_meta: { ...CITACAO, reply_kind: "imagem", thumb } };
const ecoThumb = (t) =>
  mergeMessageIntoListForTest([{ ...comThumb }], CONV, {
    id: 900, conversa_id: CONV, client_temp_id: bolha.tempId, tipo: "imagem", direcao: "out",
    url: "/uploads/foto.jpg", criado_em: bolha.criado_em,
    reply_meta: { ...CITACAO, reply_kind: "imagem", thumb: t },
  })[0].reply_meta.thumb;
assert.equal(ecoThumb(thumb.slice(0, 500)), thumb, "miniatura cortada não substitui a inteira");
assert.equal(ecoThumb("/uploads/outra.jpg"), "/uploads/outra.jpg", "miniatura diferente do servidor vale");

/* 5) Mensagem de TEXTO não muda de comportamento (regra só de mídia). */
const texto = buildOptimisticOutgoingMessage({ conversaId: CONV, texto: "oi", replyMeta: CITACAO });
const ecoTexto = mergeMessageIntoListForTest([{ ...texto }], CONV, {
  id: 901, conversa_id: CONV, client_temp_id: texto.tempId, tipo: "texto", texto: "oi", direcao: "out",
  criado_em: texto.criado_em, reply_meta: CITACAO,
});
assert.deepEqual(ecoTexto[0].reply_meta, CITACAO);

/* 6) Fila durável: guarda a citação, redesenha a bolha citando (F5) e reenvia com ela. */
await outbox.enqueueMediaOutboxItem({
  tempId: "temp-fila-1", conversaId: CONV, blob: foto(), filename: "foto.jpg", replyMeta: CITACAO,
});
await outbox.enqueueMediaOutboxItem({
  tempId: "temp-fila-2", conversaId: CONV, blob: foto(), filename: "foto2.jpg",
});
assert.deepEqual(itensIdb.get("temp-fila-1").replyMeta, CITACAO, "gravada no IndexedDB (sobrevive ao F5)");
const [b1, b2] = outbox.hydrateMediaOutboxBubblesForConversa(CONV, []);
assert.deepEqual(b1.reply_meta, CITACAO, "bolha reconstruída cita");
assert.ok(!("reply_meta" in b2), "item sem citação não ganha citação");

const enviados = [];
api.defaults.adapter = async (config) => {
  const fd = config.data;
  enviados.push({
    url: config.url,
    tempId: fd.get("client_temp_id"),
    reply: fd.get("reply_meta"),
    arquivo: fd.get("file")?.name,
  });
  return {
    data: { ok: true, results: [{ ok: true, id: 950 + enviados.length, conversa_id: CONV, client_temp_id: fd.get("client_temp_id") }] },
    status: 200, statusText: "OK", headers: {}, config,
  };
};
const r = await outbox.flushMediaOutbox();
assert.equal(r.enviadas, 2);
assert.deepEqual(enviados.map((e) => e.tempId), ["temp-fila-1", "temp-fila-2"], "FIFO e mesmo client_temp_id");
assert.deepEqual(JSON.parse(enviados[0].reply), CITACAO, "reenvio pela fila leva a citação");
assert.equal(enviados[1].reply, null, "item sem citação não manda o campo");

// Regravar o item na falha (encerra a janela "em voo") não pode perder a citação.
await outbox.enqueueMediaOutboxItem({
  tempId: "temp-fila-3", conversaId: CONV, blob: foto(), filename: "a.jpg", replyMeta: CITACAO, emVooMs: 60_000,
});
await outbox.enqueueMediaOutboxItem({
  tempId: "temp-fila-3", conversaId: CONV, blob: foto(), filename: "a.jpg", replyMeta: CITACAO,
});
assert.deepEqual(itensIdb.get("temp-fila-3").replyMeta, CITACAO);

assert.deepEqual(loadReplyMetaMap(CONV), {}, "nada gravado em replyMeta por estes caminhos");
/* 6) Descarte do áudio da conversa A que chega já com os callbacks da B: a citação não vai para a B.
   O hook importa módulos com JSX; aqui ele roda sozinho, com useRef/useCallback mínimos. */
{
  const fonte = readFileSync(new URL("../src/conversa/hooks/useMediaReplyQuote.js", import.meta.url), "utf8")
    .replace(/^import .*$/gm, "")
    .replace("export function useMediaReplyQuote", "return function useMediaReplyQuote");
  const refs = [];
  let i = 0;
  const useRef = (v) => {
    refs[i] ??= { current: v };
    return refs[i++];
  };
  const useMediaReplyQuote = new Function("useRef", "useCallback", "buildReplyMetaForPersist", fonte)(
    useRef,
    (fn) => fn,
    (m) => ({ name: "Cliente", snippet: m.texto, replyToId: m.whatsapp_id })
  );
  let replyTo = { id: 1, whatsapp_id: "WAID.A", texto: "Da conversa A" };
  const setReplyTo = (fn) => {
    replyTo = typeof fn === "function" ? fn(replyTo) : fn;
  };
  const render = (conversaId) => {
    i = 0;
    return useMediaReplyQuote({
      conversaId, replyTo, setReplyTo, nome: "Cliente", chat: null, composerRef: { current: { getText: () => "" } },
    });
  };
  const a = render(1);
  const citacao = a.lerCitacao();
  assert.equal(citacao?.meta?.replyToId, "WAID.A", "lê a citação da conversa A");
  a.consumirCitacao(citacao);
  assert.equal(replyTo, null, "consumida ao nascer a bolha");
  render(2).devolverCitacao(citacao);
  assert.equal(replyTo, null, "a citação da A não reabre na conversa B (seria outro cliente)");
  render(1).devolverCitacao(citacao);
  assert.equal(replyTo?.whatsapp_id, "WAID.A", "na própria conversa ela volta");
}

await outbox.limparMediaOutboxLocal();
console.log("OK — citação com mídia: bolha, reconcile, socket, miniatura e fila durável.");
process.exit(0);
