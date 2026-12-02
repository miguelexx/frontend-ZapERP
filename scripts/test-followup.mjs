// Follow-up Inteligente — formatação, fuso da empresa, formulário e vocabulário (puro, sem rede).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const f = await import("../src/integracoes/followup/followupFormat.js");
const TZ = "America/Sao_Paulo";
const brt = (d, h) => Date.parse(`${d}T${h}:00-03:00`);
const agora = brt("2026-12-01", "10:00");

// --- datas no fuso da empresa ---------------------------------------------------
assert.equal(f.formatarQuando("2026-12-01T17:30:00Z", TZ, agora), "hoje, 14:30");
assert.equal(f.formatarQuando(new Date(brt("2026-12-02", "08:30")).toISOString(), TZ, agora), "amanhã, 08:30");
assert.equal(f.formatarQuando(new Date(brt("2026-11-30", "17:02")).toISOString(), TZ, agora), "ontem, 17:02");
assert.equal(f.formatarQuando(new Date(brt("2026-12-07", "08:30")).toISOString(), TZ, agora), "seg, 07/12, 08:30");
assert.equal(f.formatarQuando(new Date(brt("2027-01-04", "08:30")).toISOString(), TZ, agora), "seg, 04/01/2027, 08:30");
// 02:00 UTC ainda é "ontem" no Brasil: nunca usa o fuso do navegador.
assert.equal(f.formatarQuando("2026-12-01T02:00:00Z", TZ, agora), "ontem, 23:00");
assert.equal(f.formatarQuando("2026-12-01T17:30:00Z", "America/Manaus", agora), "hoje, 13:30");
for (const x of [null, undefined, "", "x"]) assert.equal(f.formatarQuando(x, TZ, agora), "—");
// Fuso inválido não derruba a tela.
assert.ok(f.formatarQuando("2026-12-01T17:30:00Z", "Fuso/Invalido", agora).includes(":30"));

assert.equal(f.formatarFalta(new Date(agora + 12 * 60_000).toISOString(), agora), "em 12 min");
assert.equal(f.formatarFalta(new Date(agora + 125 * 60_000).toISOString(), agora), "em 2 h 05 min");
assert.equal(f.formatarFalta(new Date(agora + 180 * 60_000).toISOString(), agora), "em 3 h");
assert.equal(f.formatarFalta(new Date(agora + 26 * 3600_000).toISOString(), agora), "em 1 dia");
assert.equal(f.formatarFalta(new Date(agora - 1000).toISOString(), agora), "agora");

assert.deepEqual([1, 5, 60, 90, 240, 1440, 2880, 1500].map(f.formatarDuracao), ["1 minuto", "5 minutos", "1 hora", "1 h 30 min", "4 horas", "1 dia", "2 dias", "25 horas"]);
for (const x of [0, -1, NaN, null, "x"]) assert.equal(f.formatarDuracao(x), "—");

// --- inputs de data/hora ⇄ UTC ----------------------------------------------------
assert.deepEqual(f.paraInputs("2026-12-01T02:00:00Z", TZ), { data: "2026-11-30", hora: "23:00" });
assert.equal(f.deInputs("2026-12-01", "14:30", TZ), "2026-12-01T17:30:00.000Z");
assert.equal(f.deInputs("2026-12-01", "14:30", "America/Manaus"), "2026-12-01T18:30:00.000Z");
for (const tz of [TZ, "America/Manaus", "America/Rio_Branco", "America/Noronha"]) {
  const iso = "2026-12-31T23:45:00.000Z";
  const { data, hora } = f.paraInputs(iso, tz);
  assert.equal(f.deInputs(data, hora, tz), iso, tz);
}
for (const [d, h] of [["", "10:00"], ["2026-12-01", ""], ["01/12/2026", "10:00"], [null, null]]) assert.equal(f.deInputs(d, h, TZ), null);

// --- situação e motivos -------------------------------------------------------------
assert.deepEqual(f.infoEstado({ estado: "programado" }), { rotulo: "Programado", tom: "info" });
assert.equal(f.infoEstado({ estado: "enviado", resposta_em: "x" }).rotulo, "Respondido após envio");
assert.equal(f.infoEstado({ estado: "novo_estado" }).rotulo, "novo_estado");
assert.equal(f.textoMotivo({ estado: "programado", espera_motivo: "limite_diario" }), "Limite diário deste número atingido");
assert.equal(f.textoMotivo({ estado: "programado" }), null);
assert.equal(f.textoMotivo({ estado: "expirado", motivo: "aguardando_entrega" }), "Expirou: aguardando o WhatsApp confirmar a entrega do orçamento.");
// Erro cru do provedor nunca chega à tela.
assert.ok(!f.textoMotivo({ estado: "falhou", motivo: "HTTP 400 invalid jid" }).includes("HTTP"));
assert.equal(f.textoMotivo({ estado: "cancelado_manual", motivo: "qualquer" }), null);
assert.equal(f.textoMotivo(null), null);

// Todo estado e motivo que o backend grava tem texto na tela.
const sql = readFileSync(new URL("../../backend/supabase/migrations/20261202120000_followup_inteligente.sql", import.meta.url), "utf8");
const estados = [...sql.slice(sql.indexOf("CHECK (estado IN ("), sql.indexOf("motivo                 text")).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
assert.equal(estados.length, 12);
for (const e of estados) assert.ok(f.ESTADOS[e], `estado sem rótulo: ${e}`);
const back = (p) => readFileSync(new URL(`../../backend/services/followup/${p}`, import.meta.url), "utf8");
const fontes = ["avaliacaoService.js", "envioService.js", "deteccaoService.js"].map(back).join("\n");
const motivos = new Set([...fontes.matchAll(/'cancelado_[a-z]+', '([a-z_]+)'/g)].map((m) => m[1]));
["cliente_respondeu", "reconhecido_tarde", "prazo_vencido", "recusado_depois_do_aceite", "novo_orcamento", "desativado", "interrompido_no_envio", "cancelado_pelo_usuario"].forEach((m) => motivos.add(m));
assert.ok(motivos.size >= 18, [...motivos].join());
for (const m of motivos) assert.ok(f.textoMotivo({ estado: "cancelado_sistema", motivo: m }), `motivo sem texto: ${m}`);
for (const m of fontes.matchAll(/segurar\(a, '([a-z_]+)'/g)) assert.notEqual(f.textoMotivo({ estado: "programado", espera_motivo: m[1] }), "Aguardando para enviar", m[1]);
for (const m of fontes.matchAll(/evento: '([a-z_]+)'/g)) assert.notEqual(f.textoEvento(m[1]), "Atualização", m[1]);

// --- próxima ação ---------------------------------------------------------------------
const em = new Date(agora + 2 * 3600_000).toISOString();
assert.deepEqual(f.textoProximaAcao({ proxima_acao: { tipo: "enviar", em } }, TZ, agora), { titulo: "Enviar em 2 h", detalhe: "hoje, 12:00" });
assert.equal(f.textoProximaAcao({ proxima_acao: { tipo: "simular", em } }, TZ, agora).titulo, "Simular em 2 h");
assert.equal(f.textoProximaAcao({ proxima_acao: { tipo: "segurado", motivo: "fora_do_horario", em } }, TZ, agora).titulo, "Aguardando o horário comercial");
assert.equal(f.textoProximaAcao({ proxima_acao: { tipo: "aguardar_resposta", em } }, TZ, agora).detalhe, "até hoje, 12:00");
assert.deepEqual(f.textoProximaAcao({}, TZ, agora), { titulo: "Nenhuma", detalhe: null });

// --- formulário -------------------------------------------------------------------------
const vars = ["primeiro_nome_cliente", "nome_cliente", "vendedor", "numero_orcamento", "valor_orcamento"];
for (const v of vars) assert.ok(f.VARIAVEL_ROTULO[v], v);
const limites = { espera_min: [5, 10080], carencia_vendedor_min: [0, 60], limite_diario: [1, 500], intervalo_envio_seg: [20, 3600], mensagem: 1000 };
const base = f.formDaConfig({ ativo: true, modo: "observacao", espera_min: 240, carencia_vendedor_min: 10, mensagem: null, somente_horario_comercial: true, limite_diario: 50, intervalo_envio_seg: 60, ativado_em: "x" });
assert.equal(base.mensagem, "");
assert.equal("ativado_em" in base, false);
assert.deepEqual(f.diffConfig(base, base), {});
assert.deepEqual(f.diffConfig(base, { ...base, mensagem: "  " }), {});
assert.deepEqual(f.diffConfig(base, { ...base, espera_min: 60, mensagem: " Oi " }), { espera_min: 60, mensagem: "Oi" });
assert.deepEqual(f.errosConfig(base, limites, vars), {});
for (const [k, v] of [["espera_min", 4], ["espera_min", NaN], ["espera_min", 10081], ["limite_diario", 0], ["intervalo_envio_seg", 19], ["carencia_vendedor_min", 61]]) assert.ok(f.errosConfig({ ...base, [k]: v }, limites, vars)[k], `${k}=${v}`);
assert.ok(f.errosConfig({ ...base, mensagem: "Oi {nome}" }, limites, vars).mensagem.includes("{nome}"));
assert.ok(f.errosConfig({ ...base, mensagem: "x".repeat(1001) }, limites, vars).mensagem);
assert.ok(f.errosConfig({ ...base, mensagem: "{vendedor} !" }, limites, vars).mensagem);
assert.deepEqual(f.errosConfig({ ...base, mensagem: "Oi {Vendedor}" }, limites, vars), {});

// --- indicadores: sem base não inventa número ---------------------------------------------
assert.equal(f.formatarTaxa(null), "—");
assert.equal(f.formatarTaxa(undefined), "—");
assert.equal(f.formatarTaxa(0), "0%");
assert.equal(f.formatarTaxa(66.7), "66,7%");
assert.equal(f.resumoCancelados({}), "pela equipe");
assert.equal(f.resumoCancelados({ cancelados_retomada: 2, substituidos: 1, expirados: 1 }), "+ 2 por retomada, 2 pelo sistema");

// --- avisos: a lista do servidor não apaga o que ela não tem como conhecer ---------------------
const { useFollowupStore: st } = await import("../src/integracoes/followup/followupStore.js");
const idsAvisos = () => st.getState().avisos.map((a) => a.acompanhamento_id);
st.getState().adicionarAviso({ acompanhamento_id: 1, destinatario: "vendedor" });
st.getState().adicionarAviso({ acompanhamento_id: 2, destinatario: "atendente" });
st.getState().definirAvisos([{ acompanhamento_id: 3 }]);
assert.deepEqual(idsAvisos(), [2, 3]); // o do vendedor já foi visto em outra aba; o do atendente fica
st.getState().definirAvisos([{ acompanhamento_id: 2 }]);
assert.deepEqual(idsAvisos(), [2]); // nunca duplica
st.getState().limpar();
const antesDoPedido = Date.now();
st.getState().adicionarAviso({ acompanhamento_id: 4, destinatario: "vendedor" });
st.getState().definirAvisos([{ acompanhamento_id: 5 }], antesDoPedido);
assert.deepEqual(idsAvisos(), [4, 5]); // chegou enquanto a lista vinha
for (let i = 0; i < 30; i += 1) st.getState().adicionarAviso({ acompanhamento_id: 100 + i });
assert.equal(idsAvisos().length, 20);
st.getState().removerAvisos(idsAvisos());
assert.deepEqual(idsAvisos(), []);

// --- contratos que não podem divergir do backend ---------------------------------------------
const consts = back("constantes.js");
for (const v of vars) assert.ok(consts.includes(`'${v}'`), v);
const painel = back("painelService.js");
for (const g of f.GRUPOS) assert.match(painel, new RegExp(`\\b${g.id}:`), g.id);
for (const p of f.PERIODOS) assert.match(painel, new RegExp(`\\b${p.id}:`), p.id);

console.log("OK — Follow-up Inteligente (fuso, situação, formulário, contratos).");
