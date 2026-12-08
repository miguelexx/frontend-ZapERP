// Regressão (08/12/2026, 5.ª rodada do "pulo ao entrar na conversa"): foto/vídeo com largura ×
// altura gravadas na mensagem (`reply_meta.media_dims`, backend) nascem com a moldura na forma
// final. Cenário de produção: 1.ª abertura NESTE aparelho (sem cache local de proporção) e fotos que
// chegam ~1,5s depois da conversa aparecer. Antes, a moldura nascia quadrada e mudava de altura
// com a conversa à vista: as bolhas em volta andavam por 1–3s (deslizes em fila). Agora: NADA se
// mexe depois de a conversa aparecer.
// A conversa "Sem medidas" (mensagens antigas, sem media_dims) é só referência no log — segue
// pelo deslize suave do contrato de 19/11 (thread-open-premium.spec.js).
import { test, expect } from "@playwright/test";
const API = process.env.VITE_API_URL || "http://localhost:5000";

const mkChat = (id, nome) => ({
  id, contato_nome: nome, nome_contato_cache: nome, telefone: "55119999800" + id,
  status_atendimento: "em_atendimento", status_atendimento_real: "em_atendimento",
  atendente_id: 1, departamento_id: 1, unread_count: 0,
  ultima_atividade: "2026-07-24T20:00:00.000Z",
});
const chats = [mkChat(1, "Com medidas"), mkChat(2, "Sem medidas")];

// Retrato de celular, paisagem, quadrada, print alto — as formas que mais mudavam a altura.
const FORMAS = [[1080, 1920], [1600, 900], [800, 800], [1170, 2532], [1280, 720]];

function msgs(cid, n, comMedidas) {
  return Array.from({ length: n }, (_, i) => {
    const base = {
      id: cid * 100000 + i, conversa_id: cid, direcao: i % 2 ? "out" : "in", status: "lido",
      criado_em: new Date(Date.UTC(2026, 6, 25, 12) + i * 60000).toISOString(),
    };
    // Fotos concentradas no FIM (o que está à vista ao abrir).
    if (i >= n - 12 && i % 3 === 0) {
      const [w, h] = FORMAS[i % FORMAS.length];
      return {
        ...base, tipo: "imagem", url: `/uploads/foto-${cid}-${i}-${w}x${h}.svg`,
        ...(comMedidas ? { reply_meta: { media_dims: { w, h } } } : {}),
      };
    }
    return { ...base, tipo: "texto", texto: `Msg ${i} ${"conteudo ".repeat((i % 5) + 2)}` };
  });
}

async function setup(page) {
  await page.addInitScript(() => localStorage.setItem("zap_erp_auth", JSON.stringify({ token: "t", user: { id: 1, nome: "A", perfil: "admin", role: "admin", departamento_ids: [1] } })));
  await page.route(`${API}/**`, async (route) => {
    const req = route.request(); const p = new URL(req.url()).pathname;
    if (p.startsWith("/socket.io")) return route.abort();
    const foto = p.match(/^\/uploads\/foto-\d+-(\d+)-(\d+)x(\d+)\.svg$/);
    if (foto) {
      const i = Number(foto[1]);
      await new Promise((r) => setTimeout(r, 1300 + (i % 4) * 250)); // proxy de produção: 1,3–2s
      return route.fulfill({ status: 200, contentType: "image/svg+xml", body: `<svg xmlns="http://www.w3.org/2000/svg" width="${foto[2]}" height="${foto[3]}"><rect width="100%" height="100%" fill="#8bb"/></svg>` });
    }
    if (p === "/usuarios/me") return route.fulfill({ json: { id: 1, perfil: "admin", role: "admin" } });
    if (p === "/usuarios/me/permissoes") return route.fulfill({ json: { permissoes: [] } });
    if (p === "/chats/whatsapp-instances") return route.fulfill({ json: { instances: [], active_count: 0 } });
    if (p === "/tags" || p === "/dashboard/departamentos") return route.fulfill({ json: [] });
    if (p === "/chats" && req.method() === "GET") return route.fulfill({ json: chats });
    const m = p.match(/^\/chats\/(\d+)$/);
    if (m && req.method() === "GET") {
      const cid = Number(m[1]);
      await new Promise((r) => setTimeout(r, 400));
      return route.fulfill({ json: { conversa: { ...chats[cid - 1], mensagens_bloqueadas: false }, mensagens: msgs(cid, 36, cid === 1), next_cursor: null, tags: [] } });
    }
    return route.fulfill({ json: {} });
  });
}

// Mesma sonda pós-pintura do thread-open-premium (rAF → MessageChannel).
async function armProbe(page, ms) {
  await page.evaluate((limit) => {
    window.__probe = []; const s = performance.now();
    const mc = new MessageChannel();
    const tick = () => requestAnimationFrame(() => mc.port2.postMessage(0));
    mc.port1.onmessage = () => {
      const el = document.querySelector(".wa-messages");
      if (el) {
        const root = el.querySelector(".wa-messages-virtual-root, .wa-messages-static-root");
        const op = root ? Number(getComputedStyle(root).opacity) : 0;
        const r = el.getBoundingClientRect();
        const pos = {};
        el.querySelectorAll("[data-msg-id]").forEach((b) => {
          const br = b.getBoundingClientRect();
          if (br.bottom > r.top && br.top < r.bottom) pos[b.getAttribute("data-msg-id")] = Math.round(br.top - r.top);
        });
        window.__probe.push({ t: Math.round(performance.now() - s), op, cls: el.className.includes("opening"), pos });
      }
      if (performance.now() - s < limit) tick();
    };
    tick();
  }, ms);
}

/** Movimento depois de a conversa APARECER: quantos frames alguma bolha visível andou e o total. */
function movimentoAposRevelar(samples) {
  let started = false; let prev = null; let frames = 0; let total = 0; let maior = 0; let ultimo = 0;
  for (const s of samples) {
    if (!started && (s.cls || s.op <= 0.02)) started = true;
    if (!started) continue;
    if (s.op <= 0.02) { prev = null; continue; }
    if (prev) {
      let d = 0;
      for (const k of Object.keys(s.pos)) if (k in prev.pos) d = Math.max(d, Math.abs(s.pos[k] - prev.pos[k]));
      if (d > 1) { frames += 1; total += d; maior = Math.max(maior, d); ultimo = s.t; }
    }
    prev = s;
  }
  return { frames, total, maior, ultimoMovimentoMs: ultimo };
}

test("foto com medidas gravadas: nada se mexe depois de a conversa aparecer", async ({ page }, testInfo) => {
  await setup(page);
  await page.goto("/atendimento");
  const mob = testInfo.project.name.includes("mobile");
  const abrir = async (nome) => {
    const row = page.locator(".chat-list-row").filter({ hasText: nome });
    if (mob) await row.tap(); else await row.click();
  };

  const resultado = {};
  for (const nome of ["Sem medidas", "Com medidas"]) {
    if (mob && nome === "Com medidas") { await page.goBack(); await page.waitForTimeout(600); }
    await armProbe(page, 4500);
    await abrir(nome);
    await page.waitForTimeout(4700);
    resultado[nome] = movimentoAposRevelar(await page.evaluate(() => window.__probe));
    // A sonda tem de ter visto a conversa à vista (senão o teste passaria sem medir nada).
    const viu = await page.evaluate(() => window.__probe.some((s) => s.op > 0.5 && Object.keys(s.pos).length >= 2));
    expect(viu, `${nome}: a sonda precisa ver a conversa aberta`).toBe(true);
  }
  console.log(`[${testInfo.project.name}] movimento após revelar:`, JSON.stringify(resultado));
  expect(resultado["Com medidas"].frames, "com media_dims nenhuma bolha visível pode andar depois de aparecer").toBe(0);
});
