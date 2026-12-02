import { test, expect } from "@playwright/test";

/**
 * Follow-up Inteligente — API simulada (nenhum backend real). Cobre: abas antigas intactas, estados
 * (desligado, sem rota, erro), painel, cancelar/reprogramar no fuso da EMPRESA, vincular envio,
 * configuração (só o que mudou vai ao servidor) e avisos de resposta. O fluxo com banco, agendador
 * e concorrência reais está em backend/tests/followupInteligente.test.js.
 */

test.use({ timezoneId: "Asia/Tokyo", locale: "pt-BR" }); // navegador em outro fuso: a tela usa o da empresa

const H = 3600_000;
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const item = (id, extra = {}) => ({
  id, conversa_id: 100 + id, cliente: `Cliente ${id}`, telefone: "5534999990000", numero_orcamento: `000004600${id}`, valor: 1250.5, vendedor: "Paula Fernanda", vendedor_erp: "PAULA", usuario_id: 3,
  vinculo: "automatico", modo: "observacao", estado: "programado", motivo: null, espera_motivo: null, enviado_em: iso(-2 * H), programado_para: iso(2 * H), reprogramado: false, followup_enviado_em: null, resposta_em: null, encerrado_em: null,
  proxima_acao: { tipo: "simular", em: iso(2 * H) }, pode_alterar: true, ...extra,
});
const ESTADO = {
  instalado: true, servidor_ligado: true, envio_real_liberado: false, permissoes: { configurar: true, ver_empresa: true },
  config: { ativo: true, ativado_em: iso(-99 * H), modo: "observacao", modo_efetivo: "observacao", espera_min: 240, carencia_vendedor_min: 10, mensagem: "", somente_horario_comercial: true, limite_diario: 50, intervalo_envio_seg: 60 },
  padrao: { mensagem: "Olá, {primeiro_nome_cliente}! Tudo bem?", espera_min: 240 },
  limites: { espera_min: [5, 10080], carencia_vendedor_min: [0, 60], limite_diario: [1, 500], intervalo_envio_seg: [20, 3600], mensagem: 1000 },
  variaveis: ["primeiro_nome_cliente", "nome_cliente", "vendedor", "numero_orcamento", "valor_orcamento"],
  horario: { timezone: "America/Sao_Paulo", dias: ["seg", "ter", "qua", "qui", "sex"], janelas: ["08:00–12:00", "13:30–18:00"], datas_fechadas: 0, aberto: true, aberto_agora: true }, participantes_ativos: 2, participa: true,
};
const IND = { em_acompanhamento: 2, programados: 1, aguardando_resposta: 1, enviados: 3, simulados: 1, cancelados_resposta: 4, cancelados_manual: 1, cancelados_retomada: 2, cancelados_sistema: 0, substituidos: 0, expirados: 0, falhas: 1, incertos: 1, respondidos_apos: 2, total: 9, pendentes_vinculo: 1, taxa_resposta: 66.7 };

async function montar(page, { perfil = "admin", modulo = true, estado = {}, indicadores = {}, itens = [item(1), item(2, { estado: "enviado", followup_enviado_em: iso(-H), pode_alterar: false, proxima_acao: { tipo: "aguardar_resposta", em: iso(100 * H) } })], avisos = [], rotas = {} } = {}) {
  const user = { id: 2, nome: "Maria Costa", email: "m@local.test", perfil, role: perfil, company_id: 1, departamento_ids: [], orcamento_wm_habilitado: modulo };
  const s = { estado: { ...structuredClone(ESTADO), ...estado, config: { ...ESTADO.config, ...estado.config } }, itens, chamadas: [], gets: [], avisos };
  await page.addInitScript((u) => localStorage.setItem("zap_erp_auth", JSON.stringify({ token: "t", user: u })), user);
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const isApi = ["/usuarios", "/config", "/dashboard", "/tags", "/clientes", "/api", "/chats", "/socket.io", "/push", "/conversas"].some((p) => path === p || path.startsWith(`${p}/`));
    if (!isApi) return route.continue();
    if (path.startsWith("/socket.io")) return route.abort();
    if (path.startsWith("/api/followup")) {
      const p = path.slice("/api/followup".length);
      const corpo = req.method() === "GET" ? null : req.postDataJSON?.() ?? null;
      if (req.method() === "GET") s.gets.push(p + url.search);
      else if (p !== "/previa") s.chamadas.push([req.method(), p, corpo]);
      const chave = `${req.method()} ${p}`;
      if (rotas[chave]) return rotas[chave](route, corpo, s);
      if (p === "") return route.fulfill({ json: s.estado });
      if (p === "/config") {
        Object.assign(s.estado.config, corpo);
        return route.fulfill({ json: s.estado });
      }
      if (p === "/painel") return route.fulfill({ json: { agora: new Date().toISOString(), escopo: "empresa", indicadores: { ...IND, ...indicadores }, itens: s.itens, paginacao: { pagina: 1, por_pagina: 20, total: s.itens.length, total_paginas: 1 } } });
      if (p === "/atendentes") return route.fulfill({ json: { atendentes: [{ id: 3, nome: "Paula Fernanda", ativo: corpo ? corpo.ids.includes(3) : true }, { id: 4, nome: "João Pedro", ativo: corpo ? corpo.ids.includes(4) : false }] } });
      if (p === "/previa") return route.fulfill({ json: { texto: `PRÉVIA ${corpo.mensagem || "padrão"}`, exemplo_real: false } });
      if (p === "/avisos") return route.fulfill({ json: { itens: s.avisos } });
      if (p === "/avisos/vistos") return route.fulfill({ json: { ok: true } });
      if (p === "/pendentes") return route.fulfill({ json: { itens: [{ operacao_id: "op-1", conversa_id: 9, numero_orcamento: "0000050001", valor: 1000, cliente: "Alexandre Dutra", vendedor: "Paula Fernanda", criado_em: iso(-5 * H) }] } });
      if (p === "/pendentes/op-1/mensagens") return route.fulfill({ json: { numero_orcamento: "0000050001", mensagens: [{ id: 71, tipo: "arquivo", texto: null, arquivo: "Proposta.pdf", em: iso(-4 * H) }, { id: 72, tipo: "texto", texto: "Segue a proposta", arquivo: null, em: iso(-4 * H) }] } });
      if (p === "/pendentes/op-1/vincular") return route.fulfill({ json: { ok: true, id: 5 } });
      const m = /^\/(\d+)(?:\/(cancelar|reprogramar))?$/.exec(p);
      if (m) {
        const alvo = s.itens.find((i) => i.id === Number(m[1]));
        if (m[2] === "cancelar") Object.assign(alvo, { estado: "cancelado_manual", motivo: "cancelado_pelo_usuario", pode_alterar: false, proxima_acao: { tipo: "nenhuma" } });
        if (m[2] === "reprogramar") return route.fulfill({ json: { ok: true, programado_para: corpo.programado_para, ajustado: false } });
        if (m[2]) return route.fulfill({ json: { ok: true } });
        return route.fulfill({ json: { item: { ...alvo, texto: null }, eventos: [{ id: 1, tipo: "programado", autor: null, detalhes: {}, em: alvo.enviado_em }] } });
      }
      return route.fulfill({ status: 404, json: { error: "x" } });
    }
    if (path === "/usuarios/me") return route.fulfill({ json: user });
    if (path === "/usuarios/me/permissoes") return route.fulfill({ json: { permissoes: [] } });
    if (path === "/config/empresa") return route.fulfill({ json: { id: 1, nome: "Empresa", timezone: "America/Sao_Paulo" } });
    if (path === "/api/orcamentos/integracao") return route.fulfill({ json: { integracao: { ativo: true }, total_orcamentos_criados: 22, permissoes: { ver_historico_empresa: true, criar: true } } });
    if (path === "/api/orcamentos/erp/status") return route.fulfill({ json: { erp_alcancavel: true } });
    if (path === "/api/orcamentos/historico") return route.fulfill({ json: { itens: [], paginacao: { pagina: 1, total: 0, total_paginas: 1 }, resumo: null } });
    if (path === "/chats") return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  const erros = [];
  page.on("pageerror", (e) => erros.push(e.message));
  s.erros = erros;
  return s;
}

const abrir = async (page) => {
  await page.goto("/integracoes?tab=followup");
  await expect(page.getByRole("heading", { name: "Follow-up Inteligente", level: 2 })).toBeVisible();
};
const semRolagemLateral = async (page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
const kpi = (page, rotulo) => page.locator(".intg-kpi", { hasText: rotulo }).locator(".intg-kpi-value");

test("abas antigas continuam iguais e a nova fica por último", async ({ page }) => {
  const s = await montar(page);
  await page.goto("/integracoes");
  const abas = page.getByRole("tablist", { name: "Seções da integração" }).getByRole("tab");
  await expect(abas).toHaveCount(3);
  await expect(abas.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(abas.nth(2)).toHaveAccessibleName(/Follow-up Inteligente/);
  await abas.nth(1).click();
  await expect(page).toHaveURL(/tab=orcamentos/);
  await expect(page.getByRole("heading", { name: /^Orçamentos/ })).toBeVisible();
  await abas.nth(0).click();
  await expect(page).not.toHaveURL(/tab=/);
  expect(s.gets.filter((g) => g !== "/avisos")).toEqual([]); // sem abrir a aba, nenhuma requisição dela
  expect(s.erros).toEqual([]);
});

test("módulo de orçamento desligado: nenhuma chamada e aba bloqueada", async ({ page }) => {
  const s = await montar(page, { modulo: false });
  await page.goto("/integracoes?tab=followup");
  await expect(page.getByText("O Follow-up Inteligente depende do Icthus ativo")).toBeVisible();
  await page.waitForTimeout(5000);
  expect(s.gets).toEqual([]);
  expect(s.erros).toEqual([]);
});

test("backend sem a rota (front publicado antes): estado claro, nada quebra", async ({ page }) => {
  const s = await montar(page, { rotas: { "GET ": (r) => r.fulfill({ status: 404, json: { error: "Not found" } }), "GET /avisos": (r) => r.fulfill({ status: 404, json: {} }) } });
  await page.goto("/integracoes?tab=followup");
  await expect(page.getByText("O Follow-up Inteligente ainda não está instalado")).toBeVisible();
  await page.waitForTimeout(4500);
  expect(s.erros).toEqual([]);
});

test("erro ao abrir: mensagem e nova tentativa", async ({ page }) => {
  let n = 0;
  await montar(page, { rotas: { "GET ": (r, _c, s) => ((n += 1) === 1 ? r.fulfill({ status: 500, json: { error: "relation \"x\" does not exist" } }) : r.fulfill({ json: s.estado })) } });
  await page.goto("/integracoes?tab=followup");
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByText(/relation/)).toHaveCount(0);
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(page.getByText("Em observação", { exact: true })).toBeVisible();
});

test("painel: indicadores do servidor, lista e sem rolagem lateral", async ({ page }) => {
  const s = await montar(page);
  await abrir(page);
  await expect(kpi(page, "Em acompanhamento")).toHaveText("2");
  await expect(kpi(page, "Programados")).toHaveText("1");
  await expect(kpi(page, "Enviados")).toHaveText("3");
  await expect(kpi(page, "Cancelados por resposta")).toHaveText("4");
  await expect(kpi(page, "Cancelados manualmente")).toHaveText("1");
  await expect(kpi(page, "Falhas de envio")).toHaveText("2");
  await expect(kpi(page, "Taxa de resposta")).toHaveText("66,7%");
  await expect(page.getByText("2 respostas em até 7 dias, de 3 envios")).toBeVisible();
  await expect(page.locator(".fup-linha")).toHaveCount(2);
  await expect(page.locator(".fup-linha").first()).toContainText("Simular em 2 h");
  await expect(page.locator(".fup-linha").nth(1)).toContainText("Aguardando resposta");
  await semRolagemLateral(page);
  expect(s.erros).toEqual([]);
});

test("sem envios a taxa é um traço, nunca 0% inventado", async ({ page }) => {
  await montar(page, { itens: [], indicadores: { enviados: 0, respondidos_apos: 0, taxa_resposta: null, falhas: 0, incertos: 0, pendentes_vinculo: 0 } });
  await abrir(page);
  await expect(kpi(page, "Taxa de resposta")).toHaveText("—");
  await expect(page.getByText("Nenhum orçamento acompanhado neste período")).toBeVisible();
  await expect(page.getByRole("button", { name: "Vincular envio" })).toHaveCount(0);
});

test("falha numa recarga não apaga o que está na tela", async ({ page }) => {
  let n = 0;
  await montar(page, { rotas: { "GET /painel": (r, _c, s) => ((n += 1) > 1 ? r.fulfill({ status: 503, json: {} }) : r.fulfill({ json: { agora: new Date().toISOString(), indicadores: IND, itens: s.itens, paginacao: { pagina: 1, total: 2, total_paginas: 1 } } })) } });
  await abrir(page);
  await expect(page.locator(".fup-linha")).toHaveCount(2);
  await page.getByRole("button", { name: "Atualizar" }).click();
  await expect(page.locator(".fup-erro-linha")).toBeVisible();
  await expect(page.locator(".fup-linha")).toHaveCount(2);
});

test("filtros e busca vão ao servidor e voltam para a página 1", async ({ page }) => {
  const s = await montar(page);
  await abrir(page);
  await page.getByRole("tab", { name: /^Responderam/ }).click();
  await page.getByRole("tab", { name: "90 dias" }).click();
  await page.getByRole("searchbox", { name: "Buscar acompanhamentos" }).fill("maria & cia");
  await page.getByText("Só os meus").click();
  await expect.poll(() => s.gets.filter((g) => g.startsWith("/painel")).at(-1)).toMatch(/periodo=90.*grupo=respondidos.*pagina=1.*busca=maria.*apenas_meus=1/);
});

test("cancelar pede confirmação e mostra a nova situação", async ({ page }) => {
  const s = await montar(page);
  await abrir(page);
  await page.locator(".fup-linha").first().click();
  const dlg = page.getByRole("dialog", { name: "Cliente 1" });
  await dlg.getByRole("button", { name: "Cancelar", exact: true }).click();
  expect(s.chamadas).toEqual([]);
  await dlg.getByRole("alertdialog").getByRole("button", { name: "Voltar" }).click();
  await dlg.getByRole("button", { name: "Cancelar", exact: true }).click();
  await dlg.getByRole("button", { name: "Cancelar follow-up" }).click();
  await expect(dlg.getByText("Cancelado manualmente.")).toBeVisible();
  await expect(dlg.getByRole("button", { name: "Reprogramar" })).toHaveCount(0);
  expect(s.chamadas).toEqual([["POST", "/1/cancelar", {}]]);
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(page.locator(".fup-linha").first()).toContainText("Cancelado");
});

test("cancelar o que já saiu (409): avisa e mostra a situação real, sem repetir", async ({ page }) => {
  const s = await montar(page, {
    rotas: {
      "POST /1/cancelar": (r, _c, st) => {
        Object.assign(st.itens[0], { estado: "enviado", followup_enviado_em: iso(0), pode_alterar: false, proxima_acao: { tipo: "aguardar_resposta", em: iso(99 * H) } });
        return r.fulfill({ status: 409, json: { error: "Este acompanhamento já mudou de situação. Atualize a lista.", code: "JA_MUDOU" } });
      },
    },
  });
  await abrir(page);
  await page.locator(".fup-linha").first().click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: "Cancelar", exact: true }).click();
  await dlg.getByRole("button", { name: "Cancelar follow-up" }).click();
  await expect(page.getByText("Este acompanhamento já mudou de situação. Atualize a lista.")).toBeVisible();
  await expect(dlg.getByText("Aguardando resposta")).toBeVisible();
  await expect(dlg.getByRole("button", { name: "Cancelar", exact: true })).toHaveCount(0);
  expect(s.chamadas).toHaveLength(1);
});

test("reprogramar: horário digitado é o da EMPRESA, mesmo com o navegador em Tóquio", async ({ page }) => {
  const s = await montar(page);
  await abrir(page);
  await page.locator(".fup-linha").first().click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: "Reprogramar" }).click();
  const amanha = new Date(Date.now() + 2 * 24 * H - 3 * H).toISOString().slice(0, 10);
  await dlg.getByLabel("Data").fill(amanha);
  await dlg.getByLabel("Hora").fill("14:30");
  await dlg.getByRole("button", { name: "Reprogramar" }).click();
  await expect.poll(() => s.chamadas).toEqual([["POST", "/1/reprogramar", { programado_para: `${amanha}T17:30:00.000Z` }]]);
  await expect(page.getByText("Follow-up reprogramado")).toBeVisible();
});

test("reprogramar para o passado é barrado na tela", async ({ page }) => {
  const s = await montar(page);
  await abrir(page);
  await page.locator(".fup-linha").first().click();
  const dlg = page.getByRole("dialog");
  await dlg.getByRole("button", { name: "Reprogramar" }).click();
  await dlg.getByLabel("Data").fill("2020-01-01");
  await expect(dlg.getByText("Escolha um horário no futuro.")).toBeVisible();
  await expect(dlg.getByRole("button", { name: "Reprogramar" })).toBeDisabled();
  expect(s.chamadas).toEqual([]);
});

test("vincular envio: orçamento → mensagem → vinculado", async ({ page }) => {
  const s = await montar(page);
  await abrir(page);
  await page.getByRole("button", { name: "Vincular envio" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByText("Alexandre Dutra").click();
  await expect(dlg.getByRole("button", { name: "Vincular", exact: true })).toBeDisabled();
  await dlg.getByText("Proposta.pdf").click();
  await dlg.getByRole("button", { name: "Vincular", exact: true }).click();
  await expect(page.getByText("Envio vinculado")).toBeVisible();
  await expect(dlg.getByText("Tudo vinculado")).toBeVisible();
  expect(s.chamadas).toEqual([["POST", "/pendentes/op-1/vincular", { mensagem_id: 71 }]]);
});

test("vincular um orçamento antigo avisa que nada será enviado por ele", async ({ page }) => {
  await montar(page, { rotas: { "POST /pendentes/op-1/vincular": (r) => r.fulfill({ json: { ok: true, id: 5, estado: "substituido" } }) } });
  await abrir(page);
  await page.getByRole("button", { name: "Vincular envio" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByText("Alexandre Dutra").click();
  await dlg.getByText("Proposta.pdf").click();
  await dlg.getByRole("button", { name: "Vincular", exact: true }).click();
  await expect(page.getByText("Envio vinculado, sem follow-up")).toBeVisible();
});

test("configuração: só o que mudou é enviado; variável inválida bloqueia", async ({ page }) => {
  const s = await montar(page);
  await abrir(page);
  await page.getByRole("tab", { name: "Configurações" }).click();
  await expect(page.locator(".fup-salvar")).toHaveCount(0);
  await page.locator("#fup-espera").fill("3");
  await expect(page.getByText("O tempo de espera deve ficar entre 5 e 10080.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Salvar", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "2 h", exact: true }).click();
  await expect(page.locator("#fup-espera")).toHaveValue("120");
  const texto = page.locator(".fup-texto");
  await texto.fill("Oi {nome}");
  await expect(page.getByText("Variável não reconhecida: {nome}.").first()).toBeVisible();
  await texto.fill("Oi ");
  await page.getByRole("button", { name: "Primeiro nome" }).click();
  await expect(texto).toHaveValue("Oi {primeiro_nome_cliente}");
  await expect(page.getByText("PRÉVIA Oi {primeiro_nome_cliente}")).toBeVisible();
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Configurações salvas")).toBeVisible();
  expect(s.chamadas).toEqual([["PUT", "/config", { espera_min: 120, mensagem: "Oi {primeiro_nome_cliente}" }]]);
  await expect(page.locator(".fup-salvar")).toHaveCount(0);
  await semRolagemLateral(page);
  expect(s.erros).toEqual([]);
});

test("ativar e desativar pedem confirmação", async ({ page }) => {
  const s = await montar(page, { estado: { config: { ativo: false } } });
  await abrir(page);
  await expect(page.getByText("Desativado", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Configurações" }).click();
  const chave = page.getByRole("switch", { name: "Acompanhar orçamentos desta empresa" });
  await chave.click();
  expect(s.chamadas).toEqual([]);
  await expect(page.getByText("Em observação: nada é enviado ao cliente.")).toBeVisible();
  await page.getByRole("button", { name: "Ativar", exact: true }).click();
  await expect(chave).toHaveAttribute("aria-checked", "true");
  await chave.click();
  await page.getByRole("button", { name: "Desativar", exact: true }).click();
  await expect(chave).toHaveAttribute("aria-checked", "false");
  expect(s.chamadas.map((c) => c[2])).toEqual([{ ativo: true }, { ativo: false }]);
});

test("envio real bloqueado pelo servidor não pode ser escolhido", async ({ page }) => {
  await montar(page);
  await abrir(page);
  await page.getByRole("tab", { name: "Configurações" }).click();
  await expect(page.locator('input[name="fup-modo"][value="real"]')).toBeDisabled();
});

test("servidor desligado: não deixa ativar e explica", async ({ page }) => {
  await montar(page, { estado: { servidor_ligado: false, config: { ativo: false } } });
  await abrir(page);
  await expect(page.getByText("Desligado no servidor", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Configurações" }).click();
  await expect(page.getByRole("switch")).toBeDisabled();
});

test("atendentes: marca, salva a lista completa e descarta", async ({ page }) => {
  const s = await montar(page);
  await abrir(page);
  await page.getByRole("tab", { name: "Configurações" }).click();
  await page.locator(".fup-atend label", { hasText: "João Pedro" }).click();
  await page.getByRole("button", { name: "Salvar atendentes" }).click();
  await expect(page.getByText("2 atendentes participam do follow-up.")).toBeVisible();
  expect(s.chamadas).toEqual([["PUT", "/atendentes", { ids: [3, 4] }]]);
});

test("sair com alterações não salvas pergunta antes", async ({ page }) => {
  await montar(page);
  await abrir(page);
  await page.getByRole("tab", { name: "Configurações" }).click();
  await page.getByRole("button", { name: "8 h", exact: true }).click();
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("tab", { name: "Acompanhamento" }).click();
  await expect(page.locator("#fup-espera")).toHaveValue("480");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("tab", { name: "Acompanhamento" }).click();
  await expect(page.locator(".fup-kpis")).toBeVisible();
});

test("atendente comum não vê Configurações", async ({ page }) => {
  await montar(page, { perfil: "atendente", estado: { permissoes: { configurar: false, ver_empresa: false } } });
  await abrir(page);
  await expect(page.locator(".fup-linha")).toHaveCount(2);
  await expect(page.getByRole("tab", { name: "Configurações" })).toHaveCount(0);
  await expect(page.getByText("Só os meus")).toHaveCount(0);
});

test("painel lateral: foco preso, ESC fecha e o foco volta para a linha", async ({ page, isMobile }) => {
  test.skip(isMobile, "teclado físico");
  await montar(page);
  await abrir(page);
  const linha = page.locator(".fup-linha").first();
  await linha.focus();
  await page.keyboard.press("Enter");
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByRole("button", { name: "Abrir conversa" })).toBeVisible();
  for (let i = 0; i < 9; i += 1) {
    await page.keyboard.press("Tab");
    expect(await dlg.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dlg).toHaveCount(0);
  await expect(linha).toBeFocused();
});

test("salvar mostra o que o SERVIDOR gravou (ele normaliza) e zera o pendente", async ({ page }) => {
  await montar(page, { rotas: { "PUT /config": (r, _c, s) => r.fulfill({ json: { ...s.estado, config: { ...s.estado.config, mensagem: "Texto do servidor" } } }) } });
  await abrir(page);
  await page.getByRole("tab", { name: "Configurações" }).click();
  const texto = page.locator(".fup-texto");
  await texto.fill("Texto   digitado");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(texto).toHaveValue("Texto do servidor");
  await expect(page.locator(".fup-salvar")).toHaveCount(0);
});

test("aviso de resposta: aparece em qualquer tela, dispensa e marca como visto", async ({ page }) => {
  const s = await montar(page, { avisos: [{ acompanhamento_id: 8, conversa_id: 55, cliente: "Dona Cida", numero_orcamento: "0000046026", valor: 86.4, apos_followup: true, em: iso(-H) }] });
  await page.goto("/integracoes");
  const aviso = page.locator(".fupa-card");
  await expect(aviso).toContainText("Dona Cida respondeu ao orçamento", { timeout: 20000 });
  await expect(aviso).toContainText("Nº 46026 · R$ 86,40");
  await semRolagemLateral(page);
  await aviso.getByRole("button", { name: /Dispensar/ }).click();
  await expect(aviso).toHaveCount(0);
  await expect.poll(() => s.chamadas).toEqual([["POST", "/avisos/vistos", { ids: [8] }]]);
  expect(s.erros).toEqual([]);
});

test("muitas respostas: mostra duas e resume o resto", async ({ page }) => {
  await montar(page, { avisos: [1, 2, 3, 4].map((n) => ({ acompanhamento_id: n, conversa_id: n, cliente: `Cliente ${n}`, numero_orcamento: "1", valor: null, em: iso(-n * H) })) });
  await page.goto("/integracoes");
  await expect(page.locator(".fupa-card")).toHaveCount(2, { timeout: 20000 });
  await page.getByRole("button", { name: /Mais 2 respostas/ }).click();
  await expect(page.locator(".fupa")).toHaveCount(0);
});
