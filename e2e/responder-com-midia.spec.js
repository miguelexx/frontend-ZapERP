// Responder (citar) com mídia (29/11/2026). Antes a resposta aberta era ignorada: a prévia avisava
// que "a mídia vai sem a citação" e o POST /arquivo não levava nada. Aqui: a bolha nasce citando,
// o POST leva `reply_meta`, a citação sobrevive à resposta do servidor, ao "Tentar novamente" e ao
// F5 com a fila offline — e nunca gruda na mensagem seguinte.
import { test, expect } from "@playwright/test";

const API = process.env.VITE_API_URL || "http://localhost:5000";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nkwAAAAASUVORK5CYII=",
  "base64"
);
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");

const conversa = {
  id: 1,
  contato_nome: "Cliente Citado",
  nome_contato_cache: "Cliente Citado",
  telefone: "5511999990001",
  status_atendimento: "em_atendimento",
  status_atendimento_real: "em_atendimento",
  atendente_id: 1,
  departamento_id: 1,
  unread_count: 0,
  ultima_atividade: "2026-07-24T20:00:00.000Z",
};

const historico = [
  { id: 100, whatsapp_id: "WAID.PRIMEIRA", texto: "Bom dia, tem no estoque?" },
  { id: 101, whatsapp_id: "WAID.SEGUNDA", texto: "E qual o prazo de entrega?" },
].map((m, i) => ({
  ...m,
  conversa_id: 1,
  direcao: "in",
  tipo: "texto",
  status: "lido",
  criado_em: new Date(Date.UTC(2026, 6, 24, 12, i)).toISOString(),
}));

/** Campo de texto do multipart (o corpo tem binário: lê como latin1 e devolve UTF-8). */
function campo(req, nome) {
  const corpo = (req.postDataBuffer() || Buffer.alloc(0)).toString("latin1");
  const m = corpo.match(new RegExp(`name="${nome}"\\r?\\n\\r?\\n([^\\r\\n]*)`));
  return m ? Buffer.from(m[1], "latin1").toString("utf8") : null;
}
const contarArquivos = (req) =>
  ((req.postDataBuffer() || Buffer.alloc(0)).toString("latin1").match(/name="file"; filename=/g) || []).length;

/**
 * `responder(envio)` decide a resposta de cada POST /arquivo: undefined = aceito;
 * { abort } = sem rede; { status, json } = resposta própria; { extra } = campos a mais no aceite.
 */
async function montar(page, { responder = () => undefined, atrasoMs = 0, gravador = null } = {}) {
  const envios = [];
  const textos = [];
  const persistidas = [];
  await page.route(/https:\/\/fonts\./, (r) => r.abort());
  await page.addInitScript(() =>
    localStorage.setItem(
      "zap_erp_auth",
      JSON.stringify({ token: "t", user: { id: 1, nome: "Atendente", perfil: "admin", role: "admin", departamento_ids: [1] } })
    )
  );
  if (gravador) await instalarGravadorFalso(page, gravador);
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p.startsWith("/socket.io")) return route.abort();
    if (p.startsWith("/uploads/")) return route.fulfill({ contentType: "image/png", body: PNG });
    if (p === "/usuarios/me") return route.fulfill({ json: { id: 1, perfil: "admin", role: "admin" } });
    if (p === "/usuarios/me/permissoes") return route.fulfill({ json: { permissoes: [] } });
    if (p === "/chats/whatsapp-instances") return route.fulfill({ json: { instances: [], active_count: 0 } });
    if (p === "/chats/counts") return route.fulfill({ json: { todas: 1, minha_fila: 1, em_atendimento: 1 } });
    if (p === "/tags" || p === "/dashboard/departamentos") return route.fulfill({ json: [] });
    if (p === "/chats" && req.method() === "GET") return route.fulfill({ json: [conversa] });
    if (p === "/chats/1" && req.method() === "GET") {
      return route.fulfill({
        json: { conversa: { ...conversa, mensagens_bloqueadas: false }, mensagens: [...historico, ...persistidas], next_cursor: null, tags: [] },
      });
    }
    if (p === "/chats/1/arquivo" && req.method() === "POST") {
      const bruto = campo(req, "reply_meta");
      const lote = campo(req, "client_temp_ids");
      const envio = {
        arquivos: contarArquivos(req),
        tempIds: lote ? JSON.parse(lote) : [campo(req, "client_temp_id")],
        tipo: campo(req, "tipo"),
        legenda: campo(req, "caption"),
        reply: bruto ? JSON.parse(bruto) : null,
      };
      envios.push(envio);
      if (atrasoMs) await new Promise((r) => setTimeout(r, atrasoMs));
      const r = responder(envio, envios.length);
      if (r?.abort) return route.abort("internetdisconnected");
      if (r?.status) return route.fulfill({ status: r.status, json: r.json || {} });
      // De propósito SEM reply_meta na resposta: a citação da bolha tem de sobreviver ao reconcile.
      return route.fulfill({
        json: {
          ok: true,
          conversa_id: 1,
          id: 9000 + envios.length * 10,
          results: envio.tempIds.map((tempId, i) => ({
            ok: true,
            id: 9000 + envios.length * 10 + i,
            conversa_id: 1,
            client_temp_id: tempId,
            status: "pending",
            url: `/uploads/${tempId}-${i}.png`,
          })),
          ...(r?.extra || {}),
        },
      });
    }
    if (p === "/chats/1/mensagens" && req.method() === "POST") {
      const body = req.postDataJSON();
      textos.push(body);
      return route.fulfill({
        json: {
          mensagem: {
            id: 8000 + textos.length, conversa_id: 1, texto: body.texto, client_temp_id: body.client_temp_id,
            direcao: "out", criado_em: new Date().toISOString(), status: "enviado",
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
  return { envios, textos, persistidas };
}

async function instalarGravadorFalso(page, { atrasoStopMs = 0 } = {}) {
  await page.addInitScript((atraso) => {
    const track = { readyState: "live", stop() { this.readyState = "ended"; }, addEventListener() {}, removeEventListener() {} };
    const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => stream } });
    Object.defineProperty(navigator, "permissions", { configurable: true, value: { query: async () => ({ state: "granted" }) } });
    class FakeMediaRecorder {
      static isTypeSupported() { return true; }
      constructor(_s, o = {}) { this.mimeType = o.mimeType || "audio/webm"; this.state = "inactive"; this.emitted = false; }
      start() { this.state = "recording"; }
      requestData() {
        if (this.emitted) return;
        this.emitted = true;
        this.ondataavailable?.({ data: new Blob([new Uint8Array(2048)], { type: this.mimeType }) });
      }
      stop() {
        this.requestData();
        this.state = "inactive";
        if (atraso > 0) setTimeout(() => this.onstop?.(), atraso);
        else queueMicrotask(() => this.onstop?.());
      }
    }
    class FakeAudio { removeAttribute() {} load() {} set src(_v) { queueMicrotask(() => this.onerror?.()); } }
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: FakeMediaRecorder });
    Object.defineProperty(window, "Audio", { configurable: true, value: FakeAudio });
  }, atrasoStopMs);
}

const ehMobile = (testInfo) => testInfo.project.name.includes("mobile");

async function abrirConversa(page, testInfo) {
  await page.goto("/atendimento");
  const linha = page.locator(".chat-list-row").filter({ hasText: "Cliente Citado" });
  await expect(linha).toBeVisible({ timeout: 30_000 });
  if (ehMobile(testInfo)) await linha.tap();
  else await linha.click();
  await expect(page.locator(".wa-input")).toBeVisible();
  await expect(page.locator(".wa-messages")).not.toHaveClass(/wa-messages--opening/);
}

/** Abre a resposta pelo caminho real de cada aparelho: menu ⋯ (desktop) ou arrastar (celular). */
async function responderA(page, testInfo, texto) {
  const bolha = page.locator(".wa-bubble-in").filter({ hasText: texto }).first();
  await expect(bolha).toBeVisible();
  if (ehMobile(testInfo)) {
    const caixa = await bolha.boundingBox();
    const y = caixa.y + caixa.height / 2;
    const x = caixa.x + Math.min(24, caixa.width / 3);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const dx of [16, 34, 52, 72]) await page.mouse.move(x + dx, y);
    await page.mouse.up();
  } else {
    await bolha.hover();
    await bolha.getByRole("button", { name: "Abrir opções da mensagem" }).click();
    await page.getByRole("menuitem", { name: "Responder", exact: true }).click();
  }
  await expect(page.locator(".wa-replyBar-text")).toContainText(texto);
}

const INPUT_GERAL = 'input[type="file"][accept*="image/*"][accept*="audio/*"][accept*="video/*"]';
const notaPrevia = (page) => page.locator(".wa-mediaPreview-replyNote");
const bolhasOut = (page) => page.locator(".wa-bubble-out");
const citacaoDe = (bolha) => bolha.locator(".wa-replyCtx");
const barraResposta = (page) => page.locator(".wa-replyBar");

async function confirmarPrevia(page) {
  await page.getByRole("button", { name: /^(Confirmar envio|Enviar foto|Enviar imagem|Enviar)$/ }).last().click();
}

for (const caso of [
  { nome: "foto", arquivo: { name: "produto.png", mimeType: "image/png", buffer: PNG } },
  { nome: "documento", arquivo: { name: "orcamento.pdf", mimeType: "application/pdf", buffer: PDF } },
]) {
  test(`responder com ${caso.nome}: prévia mostra a citada, bolha nasce citando e o POST leva reply_meta`, async ({ page }, testInfo) => {
    const { envios, textos } = await montar(page, { atrasoMs: 1200 });
    await abrirConversa(page, testInfo);
    await responderA(page, testInfo, "tem no estoque?");

    await page.locator(INPUT_GERAL).setInputFiles(caso.arquivo);
    await expect(notaPrevia(page)).toBeVisible();
    await expect(notaPrevia(page)).toContainText("Respondendo a Cliente Citado");
    await expect(notaPrevia(page)).toContainText("tem no estoque?");
    await expect(page.getByText(/sem a citação/i)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`previa-${caso.nome}.png`) });

    await confirmarPrevia(page);
    // Bolha otimista JÁ com a citação, com o servidor ainda a processar (1,2 s).
    await expect(bolhasOut(page)).toHaveCount(1, { timeout: 1000 });
    await expect(citacaoDe(bolhasOut(page).first())).toContainText("tem no estoque?", { timeout: 1000 });
    await expect(citacaoDe(bolhasOut(page).first())).toContainText("Cliente Citado");
    await expect(barraResposta(page)).toHaveCount(0);

    await expect.poll(() => envios.length).toBe(1);
    expect(envios[0].reply).toMatchObject({ replyToId: "WAID.PRIMEIRA", name: "Cliente Citado", snippet: "Bom dia, tem no estoque?" });
    expect(envios[0].tempIds[0]).toMatch(/^temp-/);

    // Depois do reconcile (resposta sem reply_meta): mesma bolha, mesma citação.
    await expect(page.locator(".wa-row[data-msg-id='9010']")).toBeVisible({ timeout: 10_000 });
    await expect(bolhasOut(page)).toHaveCount(1);
    await expect(citacaoDe(bolhasOut(page).first())).toContainText("tem no estoque?");
    await page.screenshot({ path: testInfo.outputPath(`thread-${caso.nome}.png`) });

    // A citação não gruda no texto seguinte.
    await page.locator(".wa-input").fill("Segue o preço");
    await page.locator(".wa-input").press(ehMobile(testInfo) ? "Control+Enter" : "Enter");
    if (ehMobile(testInfo) && textos.length === 0) {
      await page.getByRole("button", { name: /^Enviar/ }).last().click();
    }
    await expect.poll(() => textos.length).toBe(1);
    expect(textos[0].reply_meta ?? null).toBeNull();
  });
}

test("sem resposta aberta: foto vai sem reply_meta e sem nota na prévia", async ({ page }, testInfo) => {
  const { envios } = await montar(page);
  await abrirConversa(page, testInfo);
  await page.locator(INPUT_GERAL).setInputFiles({ name: "x.png", mimeType: "image/png", buffer: PNG });
  await expect(page.locator(".wa-mediaPreview, .wa-imageSendPreview").first()).toBeVisible();
  await expect(notaPrevia(page)).toHaveCount(0);
  await confirmarPrevia(page);
  await expect.poll(() => envios.length).toBe(1);
  expect(envios[0].reply).toBeNull();
  await expect(citacaoDe(bolhasOut(page).first())).toHaveCount(0);
});

test("cancelar a prévia mantém a resposta aberta", async ({ page }, testInfo) => {
  const { envios } = await montar(page);
  await abrirConversa(page, testInfo);
  await responderA(page, testInfo, "tem no estoque?");
  await page.locator(INPUT_GERAL).setInputFiles({ name: "orcamento.pdf", mimeType: "application/pdf", buffer: PDF });
  await expect(notaPrevia(page)).toBeVisible();
  await page.getByRole("button", { name: "Cancelar envio" }).click();
  await expect(notaPrevia(page)).toHaveCount(0);
  await expect(barraResposta(page)).toContainText("tem no estoque?");
  expect(envios).toHaveLength(0);
});

test("lote: só o 1.º arquivo cita, num pedido só, e a resposta fecha", async ({ page }, testInfo) => {
  const { envios } = await montar(page, { atrasoMs: 600 });
  await abrirConversa(page, testInfo);
  await responderA(page, testInfo, "prazo de entrega?");
  await page.locator('input[type="file"][multiple]').first().setInputFiles([
    { name: "a.png", mimeType: "image/png", buffer: PNG },
    { name: "b.png", mimeType: "image/png", buffer: Buffer.concat([PNG, Buffer.from([0])]) },
    { name: "c.png", mimeType: "image/png", buffer: Buffer.concat([PNG, Buffer.from([0, 0])]) },
  ]);
  await expect(bolhasOut(page)).toHaveCount(3);
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toHaveCount(1);
  await expect(citacaoDe(bolhasOut(page).first())).toContainText("prazo de entrega?");
  await expect(barraResposta(page)).toHaveCount(0);
  await expect.poll(() => envios.length).toBe(1);
  expect(envios[0].arquivos).toBe(3);
  expect(envios[0].reply).toMatchObject({ replyToId: "WAID.SEGUNDA" });
  await expect(page.locator(".wa-row[data-msg-id='9010']")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toHaveCount(1);
});

test("áudio: a bolha do toque já cita e o POST leva a MESMA citação, mesmo com o aparelho lento", async ({ page }, testInfo) => {
  const { envios } = await montar(page, { gravador: { atrasoStopMs: 1500 } });
  await abrirConversa(page, testInfo);
  await responderA(page, testInfo, "tem no estoque?");
  await page.getByRole("button", { name: "Gravar áudio" }).click();
  const enviar = page.getByRole("button", { name: "Enviar áudio" });
  await expect(enviar).toBeVisible();
  await page.waitForTimeout(1300);
  await enviar.click();
  await expect(page.locator(".audio-message")).toHaveCount(1, { timeout: 900 });
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toContainText("tem no estoque?");
  await expect(barraResposta(page)).toHaveCount(0);
  expect(envios).toHaveLength(0);

  // Enquanto o aparelho finaliza o arquivo, o atendente já abre OUTRA resposta: o áudio continua
  // citando a primeira, e a nova resposta não é consumida por ele.
  await responderA(page, testInfo, "prazo de entrega?");
  await expect.poll(() => envios.length, { timeout: 10_000 }).toBe(1);
  expect(envios[0].tipo).toBe("voice");
  expect(envios[0].reply).toMatchObject({ replyToId: "WAID.PRIMEIRA" });
  await expect(page.locator(".wa-row[data-msg-id='9010']")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toContainText("tem no estoque?");
  await expect(page.locator(".audio-message")).toHaveCount(1);
  await expect(barraResposta(page)).toContainText("prazo de entrega?");
});

test('"Tentar novamente" leva a citação da tentativa anterior, não a resposta aberta agora', async ({ page }, testInfo) => {
  const { envios } = await montar(page, {
    responder: (_e, n) => (n === 1 ? { status: 422, json: { error: "Arquivo recusado na simulação" } } : undefined),
  });
  await abrirConversa(page, testInfo);
  await responderA(page, testInfo, "tem no estoque?");
  await page.locator(INPUT_GERAL).setInputFiles({ name: "orcamento.pdf", mimeType: "application/pdf", buffer: PDF });
  await confirmarPrevia(page);
  const retry = page.getByRole("button", { name: /Tentar novamente/ });
  await expect(retry).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toContainText("tem no estoque?");

  await responderA(page, testInfo, "prazo de entrega?");
  await retry.click();
  await expect.poll(() => envios.length).toBe(2);
  expect(envios[1].reply).toMatchObject({ replyToId: "WAID.PRIMEIRA" });
  expect(envios[1].tempIds).toEqual(envios[0].tempIds);
  await expect(page.locator(".wa-row[data-msg-id='9020']")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toHaveCount(1);
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toContainText("tem no estoque?");
  // A resposta que estava aberta continua aberta para a próxima mensagem.
  await expect(barraResposta(page)).toContainText("prazo de entrega?");
});

test("sem rede + F5: a bolha volta citando e a fila reenvia com a citação", async ({ page }, testInfo) => {
  let semRede = true;
  const { envios } = await montar(page, { responder: () => (semRede ? { abort: true } : undefined) });
  await abrirConversa(page, testInfo);
  await responderA(page, testInfo, "tem no estoque?");
  await page.locator(INPUT_GERAL).setInputFiles({ name: "orcamento.pdf", mimeType: "application/pdf", buffer: PDF });
  await confirmarPrevia(page);
  await expect.poll(() => envios.length).toBeGreaterThan(0);
  const tempId = envios[0].tempIds[0];
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toContainText("tem no estoque?");
  await page.waitForTimeout(600); // gravação assíncrona no IndexedDB

  await abrirConversa(page, testInfo); // F5
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toContainText("tem no estoque?", { timeout: 10_000 });

  semRede = false;
  const antes = envios.length;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => envios.length, { timeout: 15_000 }).toBeGreaterThan(antes);
  const ultimo = envios.at(-1);
  expect(ultimo.reply).toMatchObject({ replyToId: "WAID.PRIMEIRA", snippet: "Bom dia, tem no estoque?" });
  expect(ultimo.tempIds[0]).toBe(tempId); // mesmo client_temp_id: o servidor deduplica
  await expect(page.locator(".wa-bubble-out .wa-replyCtx")).toHaveCount(1);
});

test("servidor não conseguiu citar: avisa, sem marcar erro na bolha", async ({ page }, testInfo) => {
  await montar(page, {
    responder: () => ({
      extra: {
        citacao_enviada: false,
        aviso_whatsapp: "O WhatsApp não reconheceu a mensagem citada. O arquivo foi enviado sem a citação.",
      },
    }),
  });
  await abrirConversa(page, testInfo);
  await responderA(page, testInfo, "tem no estoque?");
  await page.locator(INPUT_GERAL).setInputFiles({ name: "orcamento.pdf", mimeType: "application/pdf", buffer: PDF });
  await confirmarPrevia(page);
  await expect(page.getByText("Enviado sem a citação", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: /Tentar novamente/ })).toHaveCount(0);
});
