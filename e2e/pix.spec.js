// Pix (01/12/2026): envio pelo menu, cartão na conversa e configuração da chave.
import { test, expect } from "@playwright/test";

const API = process.env.VITE_API_URL || "http://localhost:5000";
test.use({ serviceWorkers: "block", permissions: ["clipboard-read", "clipboard-write"] });

const ehCelular = (ti) => ti.project.name.includes("mobile");
const tocar = (ti, loc) => (ehCelular(ti) ? loc.tap() : loc.click());

const conversa = (id, nome) => ({
  id, contato_nome: nome, nome_contato_cache: nome, cliente_id: 100 + id, telefone: `551199999000${id}`,
  status_atendimento: "em_atendimento", status_atendimento_real: "em_atendimento", atendente_id: 1,
  departamento_id: 1, unread_count: 0, ultima_atividade: `2026-07-24T20:0${id}:00.000Z`,
});

const PIX = {
  nome_recebedor: "Mundo dos Presentes", tipo_chave: "cnpj", tipo_label: "CNPJ", chave_pix: "11.222.333/0001-81",
  chave_copia: "11222333000181", mensagem_padrao: "Sicredi agência 0001", copy_label: "Copiar chave Pix",
};
const msgPix = (id, tipo, extra, status) => ({
  id, conversa_id: 1, whatsapp_id: `WA.${id}`, texto: "Segue a chave Pix para pagamento:", direcao: "out", tipo, status,
  status_mensagem: status, criado_em: `2026-07-24T12:0${id % 10}:00.000Z`, reply_meta: { pix: { ...PIX, ...extra } },
});

async function montar(page, { pix, config = { status: 200, json: { configured: true, config: PIX } } } = {}) {
  page.setDefaultTimeout(15_000);
  const estado = { posts: [], puts: [] };
  await page.route(/https:\/\/fonts\./, (r) => r.abort());
  await page.addInitScript(() => {
    localStorage.setItem("zap_erp_auth", JSON.stringify({
      token: "t", user: { id: 1, nome: "Atendente", perfil: "admin", role: "admin", departamento_ids: [1] },
    }));
  });
  await page.route(`${API}/**`, async (route) => {
    const req = route.request();
    const m = req.method();
    const p = new URL(req.url()).pathname;
    if (p.startsWith("/socket.io")) return route.abort();
    if (p === "/usuarios/me") return route.fulfill({ json: { id: 1, perfil: "admin", role: "admin" } });
    if (p === "/usuarios/me/permissoes") return route.fulfill({ json: { permissoes: [] } });
    if (p === "/chats/whatsapp-instances") return route.fulfill({ json: { instances: [], active_count: 0 } });
    if (p === "/chats/counts") return route.fulfill({ json: { todas: 2, minha_fila: 2, em_atendimento: 2 } });
    if (p === "/tags" || p === "/dashboard/departamentos") return route.fulfill({ json: [] });
    if (p === "/chats/pix-config") {
      if (m === "PUT") {
        estado.puts.push(req.postDataJSON());
        return route.fulfill({ json: { ok: true, config: req.postDataJSON() } });
      }
      return route.fulfill(config);
    }
    const envio = p.match(/^\/chats\/(\d+)\/pix$/);
    if (envio && m === "POST") {
      estado.posts.push(Number(envio[1]));
      const r = pix ? await pix(Number(envio[1])) : { json: { ok: true, id: 900 } };
      return r === "abort" ? route.abort() : route.fulfill(r).catch(() => {});
    }
    if (p === "/chats" && m === "GET") return route.fulfill({ json: [conversa(1, "Cliente Um"), conversa(2, "Cliente Dois")] });
    const aberta = p.match(/^\/chats\/(\d+)$/);
    if (aberta && m === "GET") {
      const id = Number(aberta[1]);
      return route.fulfill({
        json: {
          conversa: { ...conversa(id, id === 1 ? "Cliente Um" : "Cliente Dois"), mensagens_bloqueadas: false },
          mensagens: id === 1
            ? [msgPix(101, "interactive", {}, "sent"), msgPix(102, "texto", { enviado_como: "texto", reserva_de: 101 }, "read")]
            : [{ id: 201, conversa_id: 2, texto: "Oi", direcao: "in", tipo: "texto", status: "lido", criado_em: "2026-07-24T12:00:00.000Z" }],
          next_cursor: null, tags: [],
        },
      });
    }
    return route.fulfill({ json: {} }).catch(() => {});
  });
  await page.goto("/atendimento");
  await page.locator(".chat-list-row").first().waitFor();
  return estado;
}

async function abrir(page, ti, nome) {
  await tocar(ti, page.locator(".chat-list-row").filter({ hasText: nome }).first());
  await expect(page.locator(".wa-header")).toContainText(nome);
  await expect(page.locator(".wa-input").first()).toBeVisible();
  await page.waitForTimeout(500);
}
const abrirMenu = async (page, ti) => {
  await tocar(ti, page.locator(".wa-attachPlus"));
  await page.waitForTimeout(300);
};
const item = (page, re) => page.locator(".wa-attachItem").filter({ hasText: re });
const PIX_ITEM = /^(Pix|Enviando Pix\.\.\.)$/;
const enviar = async (page, ti) => { await abrirMenu(page, ti); await tocar(ti, item(page, PIX_ITEM)); };

test("cartão na conversa: copia a chave do banco e avisa quando a reserva em texto foi usada", async ({ page }, ti) => {
  await montar(page);
  await abrir(page, ti, "Cliente Um");
  const cartoes = page.locator(".wa-pixMsg");
  await expect(cartoes).toHaveCount(2);
  // Hora e tiques: sem eles ninguém percebia que o cartão parou em um tique.
  await expect(page.locator(".wa-bubble:has(.wa-pixMsg) .wa-bubble-meta .wa-bubble-time")).toHaveCount(2);
  await expect(page.locator(".wa-bubble:has(.wa-pixMsg) .wa-bubble-meta .wa-ticks")).toHaveCount(2);
  for (const alvo of [".wa-bubble-time", ".wa-ticks"]) await expect(page.locator(`.wa-bubble:has(.wa-pixMsg) .wa-bubble-meta ${alvo}`).last()).toBeVisible();
  await expect(cartoes.nth(0)).not.toContainText("em texto");
  await expect(cartoes.nth(1)).toContainText("O cartão não chegou ao aparelho do cliente");
  const botao = cartoes.nth(1).getByRole("button");
  await botao.scrollIntoViewIfNeeded();
  await tocar(ti, botao);
  await expect(botao).toHaveText(/Chave copiada/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("11222333000181");
  if (process.env.PIX_SHOTS) await page.screenshot({ path: `${process.env.PIX_SHOTS}/cartao-${ti.project.name}.png` });
});

test("um toque envia uma vez; o segundo só avisa", async ({ page }, ti) => {
  const estado = await montar(page);
  await abrir(page, ti, "Cliente Dois");
  await enviar(page, ti);
  await expect(page.getByText("Chave Pix enviada").first()).toBeVisible();
  await enviar(page, ti);
  await expect(page.getByText("Chave Pix já enviada").first()).toBeVisible();
  expect(estado.posts).toEqual([2]);
});

test("envio lento em uma conversa não trava o Pix da outra", async ({ page }, ti) => {
  let soltar;
  const espera = new Promise((r) => (soltar = r));
  const estado = await montar(page, { pix: async (id) => { if (id === 1) await espera; return { json: { ok: true, id: 900 + id } }; } });
  await abrir(page, ti, "Cliente Um");
  await enviar(page, ti);
  await expect.poll(() => estado.posts.length).toBe(1);
  await abrirMenu(page, ti);
  await expect(item(page, PIX_ITEM)).toHaveText(/Enviando Pix/);
  await page.keyboard.press("Escape");
  if (ehCelular(ti)) { await page.evaluate(() => window.history.back()); await page.waitForTimeout(600); }
  if (ehCelular(ti) && await page.locator(".atendimento-layout.conversation-open").count()) {
    await page.evaluate(() => window.history.back()); await page.waitForTimeout(600);
  }
  await abrir(page, ti, "Cliente Dois");
  await enviar(page, ti);
  await expect.poll(() => estado.posts).toEqual([1, 2]);
  soltar();
});

for (const [nome, resposta, texto] of [
  ["recusa do servidor", { status: 422, json: { ok: false, error: "Número sem WhatsApp." } }, "Número sem WhatsApp."],
  ["UltraMSG: ok com status de erro", { json: { ok: true, status: "erro", motivo: "Canal desconectado." } }, "Canal desconectado."],
  ["queda de rede", "abort", "Confira na conversa se a chave foi enviada"],
]) {
  test(`falha visível — ${nome}`, async ({ page }, ti) => {
    await montar(page, { pix: async () => resposta });
    await abrir(page, ti, "Cliente Dois");
    await enviar(page, ti);
    await expect(page.getByText(texto).first()).toBeVisible();
    await expect(page.getByText("Chave Pix enviada")).toHaveCount(0);
  });
}

test("sem configuração abre o formulário", async ({ page }, ti) => {
  await montar(page, {
    pix: async () => ({ status: 400, json: { code: "PIX_NAO_CONFIGURADO", error: "Pix não configurado para esta empresa." } }),
    config: { status: 200, json: { configured: false, config: null } },
  });
  await abrir(page, ti, "Cliente Dois");
  await enviar(page, ti);
  await expect(page.getByRole("dialog", { name: "Configurar Pix" })).toBeVisible();
});

test("falha ao ler a chave atual NÃO abre formulário vazio", async ({ page }, ti) => {
  await montar(page, { config: { status: 500, json: { error: "Erro interno" } } });
  await abrir(page, ti, "Cliente Dois");
  await abrirMenu(page, ti);
  await tocar(ti, item(page, /^Configurar Pix$/));
  await expect(page.getByText("Não foi possível carregar a configuração Pix").first()).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Configurar Pix" })).toHaveCount(0);
});

test("configurar: avisa chave errada, não salva, e mostra o que o cliente copia", async ({ page }, ti) => {
  const estado = await montar(page);
  await abrir(page, ti, "Cliente Dois");
  await abrirMenu(page, ti);
  await tocar(ti, item(page, /^Configurar Pix$/));
  const d = page.getByRole("dialog", { name: "Configurar Pix" });
  const chave = d.getByLabel("Chave Pix", { exact: true });
  await expect(chave).toHaveValue("11.222.333/0001-81");
  await d.getByLabel("Tipo da chave Pix").selectOption("telefone");
  await chave.fill("99999");
  await d.getByLabel("Nome do recebedor/empresa").focus();
  await expect(d.getByRole("alert")).toHaveText("Telefone inválido. Informe com DDD.");
  if (process.env.PIX_SHOTS) await page.screenshot({ path: `${process.env.PIX_SHOTS}/config-${ti.project.name}.png` });
  await tocar(ti, d.getByRole("button", { name: "Salvar Pix" }));
  await page.waitForTimeout(400);
  expect(estado.puts).toHaveLength(0);
  await chave.fill("(34) 99999-8888");
  await expect(d.getByText("O cliente copia:")).toContainText("+5534999998888");
  await tocar(ti, d.getByRole("button", { name: "Salvar Pix" }));
  await expect(d).toHaveCount(0);
  expect(estado.puts[0]).toMatchObject({ tipo_chave: "telefone", chave_pix: "(34) 99999-8888" });
});
