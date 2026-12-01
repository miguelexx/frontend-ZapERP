import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

// Card que nasce do socket: só do GET autorizado, com os eventos por cima (socket/cardRealtimePolicy.js).
const vite = await createServer({ appType: 'custom', configFile: false, logLevel: 'silent',
  root: fileURLToPath(new URL('../', import.meta.url)), server: { middlewareMode: true } });
try {
  const p = await vite.ssrLoadModule('/src/socket/cardRealtimePolicy.js');
  const { mergeActiveTabBackgroundRows } = await vite.ssrLoadModule('/src/chats/chatListQueryHelpers.js');
  const { avisoDoCard, estimateChatListRowSize } = await vite.ssrLoadModule('/src/chats/chatListRowAtendimento.js');
  const T = Date.parse('2026-12-01T18:35:00Z');
  const previa = { texto: 'Boa tarde', tipo: 'texto', direcao: 'in', criado_em: '2026-12-01T18:35:00Z' };
  const get = (extra = {}) => ({ id: 33, contato_nome: 'Nicolas', status_atendimento: null, status_atendimento_real: 'aberta',
    exibir_badge_aberta: false, sem_mensagens: true, mensagens: [], criado_em: '2026-09-03T14:00:00Z', atendente_id: null, ...extra });

  // Registro: acumula por conversa e esvazia ao retirar (id numérico e string são o mesmo).
  const reg = p.criarRegistroDeEventosDoCard();
  reg.adicionar(33, { a: 1 }); reg.adicionar('33', { b: 2 }); reg.adicionar(33, null);
  assert.equal(reg.retirar('33').length, 2);
  assert.deepEqual(reg.retirar(33), []);
  assert.equal(reg.tamanho(), 0);

  // Mensagem ainda não gravada + prévia no evento → entra na fila já, com selo e hora da mensagem.
  let c = p.combinarCardComEventos(get(), [{ id: 33, status_atendimento: 'aberta', ultima_mensagem_preview: previa }], T);
  assert.equal(c.ultima_mensagem.texto, 'Boa tarde');
  assert.equal(c.exibir_badge_aberta, true);
  assert.equal(c.status_atendimento, 'aberta');
  assert.equal(c.ultima_atividade, previa.criado_em);
  assert.equal(c.ui_previa_pendente_ate, T + p.PREVIA_PENDENTE_TTL_MS);
  assert.equal(p.cardEsperaAMensagem(c, [{}]), false);

  // Sem prévia: espera pela mensagem em vez de pintar "Sem mensagens".
  c = p.combinarCardComEventos(get(), [{ id: 33, status_atendimento: 'aberta' }], T);
  assert.equal(c.exibir_badge_aberta, false);
  assert.equal(p.cardEsperaAMensagem(c, [{}]), true);
  assert.equal(p.cardEsperaAMensagem(c, []), false, 'sem evento, conversa vazia é legítima');
  assert.equal(p.cardEsperaAMensagem({ ...c, atendente_id: 1 }, [{}]), false, 'atribuída entra mesmo vazia');

  // Vale sempre a mensagem MAIS NOVA: evento atrasado não troca a resposta do robô pela do cliente.
  const robo = { id: 9, texto: 'Olá!', direcao: 'out', criado_em: '2026-12-01T18:36:00Z' };
  c = p.combinarCardComEventos(get({ mensagens: [robo] }), [{ ultima_mensagem_preview: previa }], T);
  assert.equal(c.ultima_mensagem.texto, 'Olá!');
  assert.equal(c.ui_previa_pendente_ate, undefined);

  // Evento que chegou com o GET em voo vence o status; troca de setor não deixa o nome antigo.
  c = p.combinarCardComEventos(get({ mensagens: [robo], departamento_id: 1, setor: 'Vendas' }),
    [{ departamento_id: null, status_atendimento: 'em_atendimento', atendente_id: 5 }], T);
  assert.deepEqual([c.departamento_id, c.setor, c.status_atendimento, c.atendente_id], [null, null, 'em_atendimento', 5]);
  // `status: null` não é estado; grupo e conversa bloqueada não ganham selo.
  assert.equal(p.combinarCardComEventos(get({ status_atendimento: 'aberta' }), [{ status_atendimento: null }]).status_atendimento, 'aberta');
  assert.equal(p.combinarCardComEventos(get({ is_group: true }), [{ ultima_mensagem_preview: previa }]).exibir_badge_aberta, false);
  assert.equal(p.combinarCardComEventos(get({ mensagens_bloqueadas: true }), [{ ultima_mensagem_preview: previa }]).exibir_badge_aberta, false);
  assert.equal(p.combinarCardComEventos(get({ status_atendimento_real: 'mensagem_disparada' }), [{ ultima_mensagem_preview: previa }]).exibir_badge_aberta, false);

  // Refetch que ainda não vê a mensagem não derruba o card da prévia; vencido o prazo, o GET manda.
  const linha = { id: 33, ultima_mensagem: previa, ui_previa_pendente_ate: T + 1000 };
  assert.equal(p.preservarPreviaPendente(get(), linha, T).exibir_badge_aberta, true);
  assert.equal(p.preservarPreviaPendente(get(), linha, T + 2000).exibir_badge_aberta, false);

  // Reconciliação completa da Minha fila: só o card de prévia pendente resiste.
  const aberta = (id, extra) => ({ id, status_atendimento: 'aberta', exibir_badge_aberta: true, ultima_mensagem: previa, ...extra });
  const opts = { tab: 'minha_fila', user: { id: 1, role: 'admin' }, incomingIsComplete: true };
  const ids = (r) => r.map((x) => x.id);
  assert.deepEqual(ids(mergeActiveTabBackgroundRows([aberta(1), aberta(2)], [aberta(1)], 'recentes', opts)), [1]);
  assert.deepEqual(ids(mergeActiveTabBackgroundRows([aberta(1), aberta(2, { ui_previa_pendente_ate: Date.now() + 5000 })], [aberta(1)], 'recentes', opts)).sort(), [1, 2]);
  assert.deepEqual(ids(mergeActiveTabBackgroundRows([aberta(2, { ui_previa_pendente_ate: Date.now() - 1 })], [aberta(1)], 'recentes', opts)), [1]);
  assert.deepEqual(ids(mergeActiveTabBackgroundRows([aberta(2, { ui_previa_pendente_ate: Date.now() + 5000, status_atendimento: 'fechada' })], [aberta(1)], 'recentes', opts)), [1]);

  // Faixa de aviso: a mesma regra desenha e reserva a altura (contrato do estimador).
  const reab = aberta(1, { reaberta_por_falta_interacao: true });
  assert.equal(avisoDoCard(reab), 'reaberta_falta');
  assert.equal(avisoDoCard({ ...reab, status_atendimento: 'em_atendimento' }), null);
  assert.equal(avisoDoCard({ ...reab, atendimento_modo_simples: true }), null);
  assert.equal(avisoDoCard({ ...reab, aguardando_resposta_campanha: true }), null);
  assert.equal(avisoDoCard(aberta(1, { ui_hint_reaberto_ausencia_cliente: Date.now() })), 'reaberto_cliente');
  assert.equal(avisoDoCard(aberta(1, { ui_hint_reaberto_ausencia_cliente: Date.now() - 121000 })), null);
  // 42 de conteúdo cabem no avatar (48); com a faixa de 24 a linha cresce para 66.
  assert.equal(estimateChatListRowSize(reab, false) - estimateChatListRowSize(aberta(1), false), 66 - 48);
  assert.equal(estimateChatListRowSize({ ...reab, status_atendimento: 'em_atendimento' }, false), estimateChatListRowSize(aberta(1), false));
  console.log('OK card-realtime-policy');
} finally {
  await vite.close();
}
