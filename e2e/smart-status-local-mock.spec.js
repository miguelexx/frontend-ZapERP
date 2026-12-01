import { test, expect } from "@playwright/test";

/**
 * Smart Status — API simulada (nenhum backend real). Cobre: invisível quando desligado, botão e
 * janela individual, início de ausência, aviso de retorno + pendentes, gates do painel e as
 * abas antigas do IA / Bot intactas. O fluxo com banco e agendador reais está em
 * backend/tests/smartStatus.test.js.
 */

const user = (perfil) => ({ id: 2, nome: "Maria Costa", email: "maria@local.test", perfil, role: perfil, company_id: 1, departamento_ids: [] });
const PERMS = { ver: true, alterar: true, horarios: true, mensagens: true, equipe_ver: true, equipe_gerenciar: true, regras: true, historico: true, exportar: true };
const TIPOS = ["almoco", "pausa", "reuniao", "treinamento", "indisponivel", "personalizada"];
const textos = Object.fromEntries(TIPOS.map((t) => [t, "Olá, {nome_cliente}! Volto às {hora_retorno}."]));

async function montar(page, { perfil = "atendente", ativo = true, retorno = null, pendentes = [] } = {}) {
  const estado = { sessao: null, retorno, posts: [] };
  const resumo = () =>
    ativo
      ? { ativo: true, agora: new Date().toISOString(), permissoes: PERMS, sessao: estado.sessao, retorno: estado.retorno, pendentes }
      : { ativo: false, agora: new Date().toISOString() };
  await page.addInitScript((u) => localStorage.setItem("zap_erp_auth", JSON.stringify({ token: "t", user: u })), user(perfil));
  await page.route("**/*", async (route) => {
    const req = route.request();
    const { pathname: path } = new URL(req.url());
    const isApi = ["/usuarios", "/config", "/dashboard", "/tags", "/clientes", "/api", "/chats", "/socket.io", "/push", "/conversas"].some((p) => path === p || path.startsWith(`${p}/`));
    if (!isApi) return route.continue();
    if (path.startsWith("/socket.io")) return route.abort();
    if (path.startsWith("/api/disponibilidade")) {
      const p = path.slice("/api/disponibilidade".length);
      if (req.method() !== "GET") estado.posts.push([p, req.postDataJSON?.() ?? null]);
      if (p === "/resumo") return route.fulfill({ json: resumo() });
      if (p === "/minha/iniciar") {
        estado.sessao = { id: 9, tipo: req.postDataJSON().tipo, rotulo: "Em pausa", cor: "amarelo", status: "ativa", inicio: new Date().toISOString(), retorno_previsto: new Date(Date.now() + 15 * 60000).toISOString() };
        return route.fulfill({ json: { sessao: estado.sessao } });
      }
      if (p === "/minha/retornar") {
        estado.sessao = null;
        return route.fulfill({ json: { encerrada: true } });
      }
      if (p === "/minha/pendentes") return route.fulfill({ json: { itens: pendentes.map((x) => ({ ...x, ultima: x.desde, total_mensagens: 2 })) } });
      if (p === "/minha") {
        return route.fulfill({
          json: {
            ...resumo(), usuario: { id: 2, nome: "Maria Costa", departamentos: [{ id: 1, nome: "Comercial" }] }, empresa_nome: "Empresa", fuso: { timezone: "America/Sao_Paulo", timezone_label: "Horário de Brasília" },
            config: { modo: "manual" }, horarios: [], mensagens: {}, proximo_almoco: null, textos_padrao: textos, variaveis: ["nome_cliente", "hora_retorno"], max_mensagem: 1000,
            pode: { manual: true, horarios: true, automatico: true, mensagens: true, resposta: true, prorrogar: true, retorno: true },
          },
        });
      }
      if (p === "/equipe") {
        return route.fulfill({
          json: {
            modulo_ligado: true, instalado: true, ativo, permissoes: PERMS, fuso: { timezone: "America/Sao_Paulo" },
            indicadores: { total: 1, disponiveis: 1, almoco: 0, pausa: 0, reuniao: 0, treinamento: 0, indisponiveis: 0, clientes_aguardando: 0 }, departamentos: [{ id: 1, nome: "Comercial" }],
            itens: [{ id: 5, nome: "João Silva", perfil: "atendente", departamentos: [{ id: 1, nome: "Comercial" }], status: "disponivel", status_rotulo: "Disponível", status_cor: "verde", sessao: null, proximo_almoco: null, almoco_inicio: "12:00", retorno_previsto: null, modo: "automatico", automacao_ativa: true, resposta_automatica: true, clientes_aguardando: 0 }],
          },
        });
      }
      return route.fulfill({ json: {} });
    }
    if (path === "/usuarios/me") return route.fulfill({ json: user(perfil) });
    if (path === "/usuarios/me/permissoes") return route.fulfill({ json: { permissoes: [] } });
    if (path === "/config/empresa") return route.fulfill({ json: { id: 1, nome: "Empresa" } });
    if (path === "/chats") return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  return estado;
}

const botao = (page) => page.getByRole("button", { name: /^Minha disponibilidade/ });

test("desligado para a empresa: a barra do atendimento fica como sempre foi", async ({ page }) => {
  await montar(page, { ativo: false });
  await page.goto("/atendimento");
  await expect(page.getByRole("button", { name: "Recarregar página" })).toBeVisible();
  await page.waitForTimeout(4000);
  await expect(botao(page)).toHaveCount(0);
  await expect(page.locator(".chat-list-header-btn")).toHaveCount(3);
});

test("backend sem a rota (deploy antigo): nada aparece e nada quebra", async ({ page }) => {
  await montar(page);
  await page.route("**/api/disponibilidade/**", (r) => r.fulfill({ status: 404, json: { error: "Not found" } }));
  const erros = [];
  page.on("pageerror", (e) => erros.push(e.message));
  await page.goto("/atendimento");
  await page.waitForTimeout(4500);
  await expect(botao(page)).toHaveCount(0);
  expect(erros).toEqual([]);
});

test("janela individual: inicia pausa, botão muda de status e volta ao atendimento", async ({ page }) => {
  const estado = await montar(page);
  await page.goto("/atendimento");
  await expect(botao(page)).toBeVisible();
  await botao(page).click();
  const dlg = page.getByRole("dialog", { name: "Minha disponibilidade" });
  await expect(dlg.getByText("Avise quando sair e o que o cliente recebe enquanto isso.")).toBeVisible();
  await dlg.getByRole("button", { name: /^Pausa/ }).click();
  await expect(dlg.getByText("O cliente não recebe aviso nesta ausência.")).toBeVisible();
  await dlg.getByRole("button", { name: "Iniciar pausa" }).last().click();
  await expect(dlg.getByRole("timer")).toHaveText(/\d\d:\d\d/);
  expect(estado.posts.find(([p]) => p === "/minha/iniciar")[1]).toEqual({ tipo: "pausa", duracao_min: 15, substituir: false });
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(botao(page)).toHaveAccessibleName(/Em pausa, retorno previsto/);
  const corte = await page.locator(".chat-list-header-left").evaluate((e) => e.scrollWidth - e.clientWidth);
  expect(corte).toBeLessThanOrEqual(0);
  await botao(page).click();
  await dlg.getByRole("button", { name: "Retornar ao atendimento" }).first().click();
  await expect(dlg.getByText("Você está disponível")).toHaveCount(0);
  await expect(botao(page)).toHaveAccessibleName("Minha disponibilidade: Disponível");
});

test("retorno: saudação com o total e lista por maior tempo de espera", async ({ page }) => {
  const desde = (min) => new Date(Date.now() - min * 60000).toISOString();
  await montar(page, {
    retorno: { sessao: { id: 7 }, clientes_aguardando: 2 },
    pendentes: [{ conversa_id: 1, nome: "Cliente Recente", desde: desde(3) }, { conversa_id: 2, nome: "Cliente Antigo", desde: desde(40) }],
  });
  await page.goto("/atendimento");
  await expect(page.getByText("Durante sua ausência, 2 clientes enviaram mensagens e estão aguardando seu retorno.")).toBeVisible();
  await page.getByRole("button", { name: "Visualizar atendimentos pendentes" }).click();
  const dlg = page.getByRole("dialog", { name: "Atendimentos pendentes" });
  await expect(dlg.locator(".dsp-pend strong").first()).toHaveText("Cliente Antigo");
  await expect(dlg.getByText("há 40 min")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("Bem-vindo de volta!")).toHaveCount(0);
});

test("painel: nova aba no fim, as antigas intactas e sem rolagem lateral", async ({ page }) => {
  await montar(page, { perfil: "admin" });
  await page.goto("/ia?tab=disponibilidade");
  await expect(page.locator(".ia-tab")).toHaveText(["Chatbot de Triagem", "Respostas automáticas", "IA (sugestões)", "Automações", "Alertas de Atendimento", "Logs do bot", "Ranking", "Disponibilidade dos Atendentes"]);
  await expect(page.getByRole("heading", { name: "Disponibilidade dos Atendentes" })).toBeVisible();
  await expect(page.getByText("João Silva")).toBeVisible();
  await page.getByRole("searchbox", { name: "Buscar atendente" }).fill("zzz");
  await expect(page.getByText("Nenhum atendente encontrado")).toBeVisible();
  const sobra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(sobra).toBeLessThanOrEqual(0);
});
