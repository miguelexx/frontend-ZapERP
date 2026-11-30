// Excluir contato: histórico e tela (29–30/11/2026). Antes: no celular o "voltar" seguinte caía na
// entrada da conversa excluída e não fazia nada; e uma exclusão lenta fechava a conversa que estivesse
// aberta quando terminasse. Aqui também ficam os casos que a primeira versão da correção quebrava.
import { test, expect } from "@playwright/test";

const API = process.env.VITE_API_URL || "http://localhost:5000";
const ANTES = "/__antes";
const EXCLUIDO = "Cliente Excluido";
const OUTRO = "Outro Cliente";

test.use({ serviceWorkers: "block" });

const ehCelular = (ti) => ti.project.name.includes("mobile");
const tocar = (ti, loc) => (ehCelular(ti) ? loc.tap() : loc.click());

function conversa(id, nome) {
  return {
    id,
    contato_nome: nome,
    nome_contato_cache: nome,
    cliente_id: 100 + id,
    telefone: `551199999000${id}`,
    status_atendimento: "em_atendimento",
    status_atendimento_real: "em_atendimento",
    atendente_id: 1,
    departamento_id: 1,
    unread_count: 0,
    ultima_atividade: `2026-07-24T20:0${id}:00.000Z`,
  };
}

/** `excluir` devolve uma promessa: a resposta do DELETE só sai quando ela resolver. */
async function montar(page, { excluir = async () => {} } = {}) {
  page.setDefaultTimeout(15_000);
  const estado = { excluida: false, deletes: 0, exigir401: false, ao401: null };
  const conversas = () => [conversa(1, EXCLUIDO), conversa(2, OUTRO)].filter((c) => !(estado.excluida && c.id === 1));

  await page.route(/https:\/\/fonts\./, (r) => r.abort());
  // Página anterior ao Atendimento: um Voltar na lista tem de chegar AQUI, num toque só.
  await page.route(`**${ANTES}`, (r) => r.fulfill({ contentType: "text/html", body: "<title>antes</title>antes" }));
  await page.addInitScript(() => {
    if (sessionStorage.getItem("__semeado")) return; // documento novo não devolve a sessão que caiu
    sessionStorage.setItem("__semeado", "1");
    localStorage.setItem(
      "zap_erp_auth",
      JSON.stringify({ token: "t", user: { id: 1, nome: "Atendente", perfil: "admin", role: "admin", departamento_ids: [1] } })
    );
  });
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const m = req.method();
    const p = new URL(req.url()).pathname;
    if (p.startsWith("/socket.io")) return route.abort();
    if (p === "/chats/1" && m === "DELETE") {
      estado.deletes += 1;
      await excluir(estado);
      estado.excluida = true;
      return route.fulfill({ json: { ok: true, whatsapp: { ok: true } } }).catch(() => {});
    }
    if (estado.exigir401 && m !== "OPTIONS") {
      estado.ao401?.();
      return route.fulfill({ status: 401, json: { error: "Token inválido" } }).catch(() => {});
    }
    if (p === "/usuarios/me") return route.fulfill({ json: { id: 1, perfil: "admin", role: "admin" } });
    if (p === "/usuarios/me/permissoes") return route.fulfill({ json: { permissoes: [] } });
    if (p === "/chats/whatsapp-instances") return route.fulfill({ json: { instances: [], active_count: 0 } });
    if (p === "/chats/counts") return route.fulfill({ json: { todas: 2, minha_fila: 2, em_atendimento: 2 } });
    if (p === "/tags" || p === "/dashboard/departamentos") return route.fulfill({ json: [] });
    if (p === "/chats" && m === "GET") return route.fulfill({ json: conversas() });
    const aberta = p.match(/^\/chats\/(\d+)$/);
    if (aberta && m === "GET") {
      const c = conversas().find((x) => x.id === Number(aberta[1]));
      if (!c) return route.fulfill({ status: 404, json: { error: "Conversa não encontrada" } });
      return route.fulfill({
        json: {
          conversa: { ...c, mensagens_bloqueadas: false },
          mensagens: [
            { id: c.id * 100, conversa_id: c.id, whatsapp_id: `WAID.${c.id}`, texto: `Mensagem de ${c.contato_nome}`, direcao: "in", tipo: "texto", status: "lido", criado_em: "2026-07-24T12:00:00.000Z" },
          ],
          next_cursor: null,
          tags: [],
        },
      });
    }
    return route.fulfill({ json: {} }).catch(() => {});
  });

  await page.goto(ANTES);
  await page.goto("/atendimento");
  await page.locator(".chat-list-row").first().waitFor();
  return estado;
}

const layoutAberto = (page) => page.locator(".atendimento-layout.conversation-open");
const voltar = async (page) => {
  await page.evaluate(() => window.history.back());
  await page.waitForTimeout(600); // o popstate e os efeitos dele
};
const caminho = (page) => new URL(page.url()).pathname;

async function abrir(page, ti, nome) {
  await tocar(ti, page.locator(".chat-list-row").filter({ hasText: nome }).first());
  await expect(page.locator(".wa-header")).toContainText(nome);
  await expect(page.locator(".wa-input").first()).toBeVisible();
  await page.waitForTimeout(400); // a entrada da conversa no histórico
}

async function confirmarExclusao(page, ti) {
  await tocar(ti, page.getByRole("button", { name: "Dados do contato" }).first());
  const botao = page.locator(".wa-sideCliente[role=dialog] .wa-sideCliente-dangerBtn");
  await botao.scrollIntoViewIfNeeded();
  await tocar(ti, botao);
  const dialogo = page.getByRole("alertdialog", { name: "Excluir contato?" });
  await expect(dialogo).toBeVisible();
  await page.waitForTimeout(300);
  await tocar(ti, dialogo.getByRole("button", { name: "Excluir contato" }));
  // Um Voltar no mesmo instante do toque só consumiria a entrada do próprio diálogo.
  await expect(dialogo).toHaveCount(0);
  await page.waitForTimeout(400);
}

function portao() {
  let soltar;
  const p = new Promise((r) => (soltar = r));
  return { esperar: () => p, soltar };
}

test("excluir volta à lista e um só Voltar sai do Atendimento", async ({ page }, ti) => {
  test.skip(!ehCelular(ti), "histórico por camada só existe no celular");
  await montar(page);
  await abrir(page, ti, EXCLUIDO);
  await confirmarExclusao(page, ti);
  await expect(page.getByText("Contato excluído").first()).toBeVisible();
  await expect(layoutAberto(page)).toHaveCount(0);
  await page.waitForTimeout(800);
  expect(caminho(page)).toBe("/atendimento");
  await voltar(page);
  expect(caminho(page)).toBe(ANTES);
});

test("exclusão lenta não fecha a OUTRA conversa que o atendente abriu", async ({ page }, ti) => {
  const p = portao();
  const estado = await montar(page, { excluir: p.esperar });
  await abrir(page, ti, EXCLUIDO);
  await confirmarExclusao(page, ti);
  await expect.poll(() => estado.deletes).toBe(1);
  if (ehCelular(ti)) {
    await voltar(page); // fecha o painel
    await voltar(page); // volta à lista
  }
  await abrir(page, ti, OUTRO);
  p.soltar();
  await expect(page.getByText("Contato excluído").first()).toBeVisible();
  await page.waitForTimeout(600);
  await expect(page.locator(".wa-header")).toContainText(OUTRO);
  await expect(page.getByText(`Mensagem de ${OUTRO}`).last()).toBeVisible();
  if (ehCelular(ti)) {
    await voltar(page);
    await expect(layoutAberto(page)).toHaveCount(0);
    expect(caminho(page)).toBe("/atendimento");
    await voltar(page);
    expect(caminho(page)).toBe(ANTES);
  }
});

test("conversa aberta por link com outra já selecionada: excluir não a reabre com erro", async ({ page }, ti) => {
  test.skip(!ehCelular(ti), "histórico por camada só existe no celular");
  await montar(page);
  await abrir(page, ti, OUTRO);
  // Mesma mecânica do swBridge: troca de página sem recarregar, com a conversa ainda selecionada.
  const ir = (url) =>
    page.evaluate((u) => {
      window.history.pushState({}, "", u);
      window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
    }, url);
  await ir("/chat-interno");
  await expect(page.locator(".atendimento-layout")).toHaveCount(0);
  await ir("/atendimento?conversa=1");
  await expect(page.locator(".wa-header")).toContainText(EXCLUIDO);
  await page.waitForTimeout(600);
  await confirmarExclusao(page, ti);
  await expect(page.getByText("Contato excluído").first()).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(layoutAberto(page)).toHaveCount(0);
  await expect(page.getByText("Não foi possível abrir a conversa")).toHaveCount(0);
  expect(caminho(page)).toBe("/atendimento");
  await voltar(page);
  expect(caminho(page)).toBe("/chat-interno");
});

for (const painel of ["fechado", "aberto"]) {
  test(`sessão cai durante a exclusão (painel ${painel}): chega ao login`, async ({ page }, ti) => {
    const p = portao();
    const estado = await montar(page, { excluir: p.esperar });
    // O /login demora: é nessa janela que um back nosso cancelava o redirecionamento.
    await page.route("**/login", async (r) => {
      await new Promise((res) => setTimeout(res, 600));
      await r.fallback().catch(() => {});
    });
    await abrir(page, ti, EXCLUIDO);
    await confirmarExclusao(page, ti);
    await expect.poll(() => estado.deletes).toBe(1);
    if (painel === "fechado") {
      if (ehCelular(ti)) await voltar(page);
      else await page.keyboard.press("Escape");
    }
    estado.ao401 = () => {
      estado.ao401 = null;
      setTimeout(p.soltar, 150);
    };
    estado.exigir401 = true;
    // Um pedido autenticado qualquer: o mesmo que o app faz ao voltar do segundo plano.
    await page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    });
    await expect.poll(() => caminho(page), { timeout: 8_000 }).toBe("/login");
    await page.waitForTimeout(800);
    expect(caminho(page)).toBe("/login");
    expect(await page.evaluate(() => localStorage.getItem("zap_erp_auth"))).toBeNull();
  });
}
