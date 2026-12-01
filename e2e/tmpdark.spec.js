import { test, expect } from '@playwright/test';

/**
 * Card que nasce quando o cliente manda mensagem numa conversa FORA da lista (finalizada que
 * reabre). O backend emite `conversa_atualizada` + `conversa_reaberta` (linha crua do banco, sem
 * mensagem/foto/etiqueta) ANTES de o robô responder e de a mensagem ser gravada. O card não pode
 * nascer dessa linha: aparecia "Sem mensagens", com a data de criação, sem foto e fora de ordem.
 */
const API = process.env.VITE_API_URL || 'http://localhost:5000';
const user = { id: 1, company_id: 7, nome: 'Auditoria', perfil: 'admin', role: 'admin', departamento_ids: [1] };
const agora = Date.now();
const iso = (msAtras) => new Date(agora - msAtras).toISOString();
const msgDe = (id, conversa_id, texto, msAtras, direcao = 'in') => ({
  id, conversa_id, company_id: 7, direcao, fromMe: direcao === 'out', tipo: 'texto', texto,
  status: direcao === 'out' ? 'delivered' : 'received', status_mensagem: direcao === 'out' ? 'delivered' : 'received',
  criado_em: iso(msAtras),
});
const linha = (id, nome, texto, msAtras, extra = {}) => ({
  id, company_id: 7, contato_nome: nome, nome_contato_cache: nome, telefone: `55119999900${id}`,
  atendente_id: null, departamento_id: null, status_atendimento: 'aberta', status_atendimento_real: 'aberta',
  exibir_badge_aberta: true, unread_count: 0, tags: [], criado_em: '2026-01-10T10:00:00Z', ultima_atividade: iso(msAtras),
  ultima_mensagem: msgDe(id * 10, id, texto, msAtras), ...extra,
});
const FOTO = 'https://example.test/nicolas.jpg';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Linha crua: exatamente o `update(...).select()` que o webhook emite em `conversa_reaberta`. */
const crua = {
  id: 33, company_id: 7, telefone: '5511988880033', status_atendimento: 'aberta', atendente_id: null,
  departamento_id: null, criado_em: '2026-09-03T14:00:00Z', ultima_atividade: iso(1000), tipo: 'cliente',
  nome_contato_cache: 'Nicolas', foto_perfil_contato_cache: null, cliente_id: 330,
  reaberta_falta_interacao_em: null, reaberta_por_falta_interacao: false,
};

async function emitServerEvent(page, event, payload) {
  await page.evaluate(({ event, payload }) => {
    const socket = window.auditSocketModule.getSocket();
    for (const listener of socket.listenersAny()) listener(event, payload);
    for (const listener of socket.listeners(event)) listener(payload);
  }, { event, payload });
}

async function abrirLista(page, estado) {
  await page.addInitScript((user) => localStorage.setItem('zap_erp_auth', JSON.stringify({ token: 'audit-card', user })), user);
  await page.route('https://example.test/**', (route) => route.fulfill({ body: PIXEL, contentType: 'image/png' }));
  await page.route(`${API}/**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.startsWith('/socket.io')) return route.abort();
    if (path === '/usuarios/me') return route.fulfill({ json: user });
    if (path === '/usuarios/me/permissoes') return route.fulfill({ json: { permissoes: [] } });
    if (path === '/config/empresa') return route.fulfill({ json: { id: 7, nome: 'Auditoria' } });
    if (path.startsWith('/media/proxy')) return route.fulfill({ body: PIXEL, contentType: 'image/png' });
    if (path === '/chats/counts') {
      if (url.searchParams.get('unread') === '1') {
        return route.fulfill({ json: { unread_by_id: {}, unread_total: 0, company_id: 7, usuario_id: 1 } });
      }
      return route.fulfill({ json: { total: 10, minha_fila: estado.contador(), abertas: 2, finalizadas: 5 } });
    }
    if (path === '/chats') {
      // O servidor responde com o que tinha quando o pedido chegou; a rede demora.
      const corpo = estado.lista();
      await new Promise((r) => setTimeout(r, estado.atrasoLista || 0));
      return route.fulfill({ json: corpo });
    }
    const m = path.match(/^\/chats\/(\d+)$/);
    if (m) {
      const d = estado.detalhe(Number(m[1]));
      await new Promise((r) => setTimeout(r, 120));
      return d ? route.fulfill({ json: d }) : route.fulfill({ status: 403, json: { error: 'Sem acesso' } });
    }
    if (path === '/tags' || path === '/dashboard/departamentos') return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
  await page.goto('/atendimento');
  await expect(page.locator('.chat-list-row').filter({ hasText: 'Laura' })).toBeVisible();
  await page.getByRole('button', { name: /^Minha fila/ }).click();
  await expect(page.locator('.chat-list-row').filter({ hasText: 'Laura' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Minha fila/ })).toContainText(String(estado.contador()));
  await page.evaluate(async () => {
    const live = (p) => performance.getEntriesByType('resource').find((e) => new URL(e.name).pathname === p)?.name;
    window.auditStoreModule = await import(live('/src/chats/chatsStore.js'));
    window.auditSocketModule = await import(live('/src/socket/socket.js'));
    // Filma TODO estado pintado do card: um quadro errado basta para o bug existir.
    window.auditQuadros = [];
    window.auditChips = [];
    const foto = () => {
      const chip = [...document.querySelectorAll('button')].find((c) => c.textContent.startsWith('Minha fila'))?.textContent;
      if (chip && window.auditChips.at(-1) !== chip) window.auditChips.push(chip);
      const r = document.querySelector('.chat-list-row[data-chat-id="33"]');
      if (!r) return;
      const q = JSON.stringify({
        nome: r.querySelector('.chat-list-title')?.textContent,
        previa: r.querySelector('.chat-list-preview')?.textContent,
        hora: r.querySelector('.chat-list-time')?.textContent,
        temFoto: !!r.querySelector('.chat-list-avatar-img'),
        tags: [...r.querySelectorAll('.chat-list-tag-mini')].map((t) => t.textContent).join(),
      });
      if (window.auditQuadros.at(-1) !== q) window.auditQuadros.push(q);
    };
    new MutationObserver(foto).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
}

const detalhe = (mensagens, extra = {}) => ({
  ...crua, contato_nome: 'Nicolas', cliente_nome: 'Nicolas', foto_perfil: FOTO,
  tags: [{ id: 3, nome: 'Campanha: teste 3', cor: '#0d9488' }], mensagens,
  // Mesma regra do detalharChat: sem mensagem gravada não há selo nem status de lista.
  exibir_badge_aberta: mensagens.length > 0, sem_mensagens: mensagens.length === 0,
  status_atendimento: mensagens.length > 0 ? 'aberta' : null, status_atendimento_real: 'aberta', ...extra,
});

async function reabrir(page, { comPrevia = null } = {}) {
  if (comPrevia) await emitServerEvent(page, 'conversa_atualizada', comPrevia);
  await emitServerEvent(page, 'atualizar_conversa', { id: 33 });
  await emitServerEvent(page, 'conversa_atualizada', {
    id: 33, departamento_id: null, atendente_id: null, status_atendimento: 'aberta', ultima_atividade: crua.ultima_atividade,
    telefone: crua.telefone, exibir_badge_aberta: true, reaberta_por_falta_interacao: false,
    reaberta_falta_interacao_em: null, reordenar_suave: true,
  });
  await emitServerEvent(page, 'conversa_reaberta', crua);
}

const quadros = (page) => page.evaluate(() => window.auditQuadros.map((q) => JSON.parse(q)));

function conferirQuadros(lista) {
  expect(lista.length, 'o card apareceu').toBeGreaterThan(0);
  const tudo = JSON.stringify(lista, null, 1);
  for (const q of lista) {
    expect.soft(q.nome, tudo).toBe('Nicolas');
    expect.soft(q.previa, tudo).not.toContain('Sem mensagens');
    expect.soft(q.hora, tudo).toMatch(/^\d{2}:\d{2}$|^Ontem$/);
    expect.soft(q.temFoto, tudo).toBe(true);
    expect.soft(q.tags, tudo).toContain('Campanha: teste 3');
  }
}

for (const comHistorico of [false, true]) {
  test(`card reaberto nunca nasce incompleto (${comHistorico ? 'com' : 'sem'} histórico)`, async ({ page }) => {
    const base = [linha(11, 'Laura Oficina', 'Esse?', 25 * 60_000), linha(12, 'Samuel', 'combinado', 30 * 60_000)];
    let persistidas = comHistorico ? [msgDe(1, 33, 'Promoção', 40 * 60_000, 'out')] : [];
    let reaberta = false;
    const estado = {
      lista: () => (reaberta && persistidas.length
        ? [...base, detalhe(persistidas.slice(-1), { ultima_mensagem: persistidas.at(-1) })]
        : base),
      contador: () => (reaberta && persistidas.length ? 3 : 2),
      detalhe: (id) => (id === 33 ? detalhe(persistidas.slice(-1)) : null),
      atrasoLista: 150,
    };
    await abrirLista(page, estado);
    reaberta = true;
    await reabrir(page);
    await page.waitForTimeout(2500); // o robô ainda está respondendo; a mensagem não foi gravada

    const doCliente = msgDe(501, 33, 'Boa tarde', 2000);
    const doRobo = msgDe(502, 33, 'Olá! Seja bem-vindo(a) à WM', 500, 'out');
    persistidas = [...persistidas, doCliente, doRobo];
    await emitServerEvent(page, 'nova_mensagem', doRobo);
    await emitServerEvent(page, 'atualizar_conversa', { id: 33, motivo: 'nova_mensagem' });
    await emitServerEvent(page, 'nova_mensagem', doCliente);
    const card = page.locator('.chat-list-row[data-chat-id="33"]');
    await expect(card).toContainText('Olá! Seja bem-vindo(a)');
    await expect(page.locator('.chat-list-row').first()).toHaveAttribute('data-chat-id', '33');
    await page.waitForTimeout(2500);
    conferirQuadros(await quadros(page));
    const chips = await page.evaluate(() => window.auditChips);
    expect.soft(chips.every((c) => /[23]$/.test(c)), chips.join(' | ')).toBe(true);
    await expect(page.getByRole('button', { name: /^Minha fila/ })).toContainText('3');
  });
}

test('com a prévia do servidor o card nasce na hora, já certo e no topo', async ({ page }) => {
  const base = [linha(11, 'Laura Oficina', 'Esse?', 25 * 60_000), linha(12, 'Samuel', 'combinado', 30 * 60_000)];
  const estado = { lista: () => base, contador: () => 2, detalhe: (id) => (id === 33 ? detalhe([]) : null), atrasoLista: 150 };
  await abrirLista(page, estado);
  await reabrir(page, {
    comPrevia: {
      id: 33, company_id: 7, status_atendimento: 'aberta', status_atendimento_real: 'aberta', atendente_id: null,
      departamento_id: null, exibir_badge_aberta: true, contato_nome: 'Nicolas', nome_contato_cache: 'Nicolas',
      tem_novas_mensagens: true, lida: false, reordenar_suave: true,
      ultima_mensagem_preview: { texto: 'Boa tarde', tipo: 'texto', criado_em: iso(1000), direcao: 'in', fromMe: false },
    },
  });
  const card = page.locator('.chat-list-row[data-chat-id="33"]');
  await expect(card).toContainText('Boa tarde', { timeout: 1200 });
  await expect(page.locator('.chat-list-row').first()).toHaveAttribute('data-chat-id', '33');
  // Reconciliações (GET /chats e GET /chats/:id) ainda sem a mensagem gravada não derrubam o card.
  await page.waitForTimeout(2500);
  await expect(card).toContainText('Aberta');
  await expect(page.locator('.chat-list-row').first()).toHaveAttribute('data-chat-id', '33');
  conferirQuadros(await quadros(page));
});

test('resposta do cliente logo após o usuário finalizar traz o card de volta', async ({ page }) => {
  const base = [linha(11, 'Laura Oficina', 'Esse?', 25 * 60_000)];
  const doCliente = msgDe(501, 33, 'Só mais uma coisa', 1000);
  const aberta = () => detalhe([doCliente], { ultima_mensagem: doCliente });
  let reaberta = false;
  await abrirLista(page, {
    lista: () => (reaberta ? [...base, aberta()] : base),
    contador: () => (reaberta ? 2 : 1),
    detalhe: (id) => (id === 33 ? aberta() : null),
  });
  await emitServerEvent(page, 'conversa_encerrada', { ...crua, status_atendimento: 'fechada', atendente_id: 1 });
  await page.waitForTimeout(800);
  reaberta = true;
  await reabrir(page);
  await emitServerEvent(page, 'nova_mensagem', doCliente);
  await expect(page.locator('.chat-list-row[data-chat-id="33"]')).toContainText('Só mais uma coisa', { timeout: 4000 });
  conferirQuadros(await quadros(page));
});

test('quem não pode ver a conversa não ganha card nem número no chip', async ({ page }) => {
  const base = [linha(11, 'Laura Oficina', 'Esse?', 25 * 60_000)];
  await abrirLista(page, { lista: () => base, contador: () => 1, detalhe: () => null });
  await reabrir(page);
  await page.waitForTimeout(1500);
  await expect(page.locator('.chat-list-row')).toHaveCount(1);
  expect(await quadros(page)).toEqual([]);
  const chips = await page.evaluate(() => window.auditChips);
  expect(chips.every((c) => /1$/.test(c)), chips.join(' | ')).toBe(true);
});

test('aba Todas: reabertura não pinta "Sem mensagens" enquanto a mensagem não chega', async ({ page }) => {
  const base = [linha(11, 'Laura Oficina', 'Esse?', 25 * 60_000)];
  let persistidas = [];
  await abrirLista(page, {
    lista: () => base,
    contador: () => 1,
    detalhe: (id) => (id === 33 ? detalhe(persistidas) : null),
  });
  await page.getByRole('button', { name: /^Todas/ }).click();
  await expect(page.locator('.chat-list-row').filter({ hasText: 'Laura' })).toBeVisible();
  await reabrir(page);
  await page.waitForTimeout(1200);
  expect(await quadros(page)).toEqual([]);
  persistidas = [msgDe(501, 33, 'Boa tarde', 1000)];
  await emitServerEvent(page, 'nova_mensagem', persistidas[0]);
  await expect(page.locator('.chat-list-row[data-chat-id="33"]')).toContainText('Boa tarde');
  conferirQuadros(await quadros(page));
});

test('aviso "reaberta por falta" tem faixa própria: rótulo inteiro, prévia livre e altura dentro da reserva', async ({ page }, info) => {
  const base = [
    linha(11, 'Laura Oficina dinâmica', 'Esse?', 25 * 60_000, { departamento_id: 1, setor: 'Suporte', reaberta_por_falta_interacao: true }),
    linha(12, 'Samuel Silvério Batista', 'combinado, pode deixar que eu confirmo amanhã cedo', 30 * 60_000, {
      reaberta_por_falta_interacao: true, tags: [{ id: 3, nome: 'Campanha: teste 3', cor: '#0d9488' }],
    }),
    linha(13, 'Carla', 'Voltei, podem me ajudar com o pedido?', 35 * 60_000, { ui_hint_reaberto_ausencia_cliente: Date.now() }),
    linha(14, 'Nicolas', 'Bom dia', 40 * 60_000, { foto_perfil: FOTO, tags: [{ id: 3, nome: 'Campanha: teste 3', cor: '#0d9488' }] }),
  ];
  await abrirLista(page, { lista: () => base, contador: () => 4, detalhe: () => null });
  const medidas = await page.evaluate(() => [...document.querySelectorAll('.chat-list-row')].map((r) => {
    const label = r.querySelector('.chat-list-status-tech-reaberta-label');
    const main = r.querySelector('.chat-list-row-main').getBoundingClientRect();
    const caixa = r.getBoundingClientRect();
    const aviso = r.querySelector('.chat-list-row-aviso')?.getBoundingClientRect();
    const previa = r.querySelector('.chat-list-row-mid').getBoundingClientRect();
    const selo = r.querySelector('.chat-list-statusRow')?.getBoundingClientRect();
    return {
      id: r.dataset.chatId, cortado: label ? label.scrollWidth > label.clientWidth : null,
      dentro: main.bottom <= caixa.bottom + 0.5 && main.top >= caixa.top - 0.5,
      avisoAbaixo: aviso ? aviso.top >= Math.max(previa.bottom, selo?.bottom || 0) - 0.5 : null,
      previaLargura: previa.width, mainLargura: main.width, seloDuplo: !!r.querySelector('.chat-list-statusRow-sub'),
    };
  }));
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; }); await page.waitForTimeout(500);
  await page.screenshot({ path: info.outputPath('cards.png') });
  await info.attach('cards', { path: info.outputPath('cards.png'), contentType: 'image/png' });
  console.log(JSON.stringify(medidas));
  expect(medidas).toHaveLength(4);
  for (const m of medidas) {
    expect(m.dentro, JSON.stringify(m)).toBe(true);
    expect(m.seloDuplo).toBe(false);
    if (m.avisoAbaixo != null) expect(m.avisoAbaixo, JSON.stringify(m)).toBe(true);
    if (m.cortado != null) expect(m.cortado, JSON.stringify(m)).toBe(false);
    expect(m.previaLargura / m.mainLargura, JSON.stringify(m)).toBeGreaterThan(0.6);
  }
});
