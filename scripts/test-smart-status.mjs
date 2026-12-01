/**
 * Smart Status — funções puras do frontend + garantia de que a resposta automática de ausência
 * nunca "passa a vez" para o cliente na lista de conversas.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import * as u from "../src/disponibilidade/disponibilidadeUtils.js";
import { direcaoEfetiva, ehRespostaAusencia } from "../src/utils/respostaAusencia.js";

const TZ = "America/Sao_Paulo";
const MARCA = String.fromCharCode(0x2063, 0x2060, 0x2063);
let n = 0;
const test = (nome, fn) => {
  fn();
  n += 1;
  console.log(`ok - ${nome}`);
};

test("assinatura: saída automática conta como vez da equipe; humana continua saída", () => {
  assert.equal(ehRespostaAusencia(`Volto às 13:00.${MARCA}`), true);
  assert.equal(direcaoEfetiva({ direcao: "out", texto: `Volto.${MARCA}` }), "in");
  assert.equal(direcaoEfetiva({ direcao: "out", texto: "Volto." }), "out");
  assert.equal(direcaoEfetiva({ direcao: "in", texto: null }), "in");
  assert.equal(direcaoEfetiva({ direcao: "out", texto: `Volto.${MARCA}`, autor_usuario_id: 5 }), "out"); // colado por uma pessoa
  assert.equal(direcaoEfetiva(null), undefined);
});

test("assinatura e prévia são as MESMAS do backend", () => {
  const req = createRequire(import.meta.url);
  const base = new URL("../../backend/", import.meta.url);
  if (!existsSync(new URL("helpers/respostaAusenciaMarcador.js", base))) return; // checkout só do front
  const { MARCADOR } = req("../../backend/helpers/respostaAusenciaMarcador.js");
  assert.equal(MARCADOR, MARCA);
  const { renderizarMensagem } = req("../../backend/services/disponibilidade/regras.js");
  const { MENSAGENS_PADRAO, VARIAVEIS } = req("../../backend/services/disponibilidade/constantes.js");
  const cheio = { nome_cliente: "Carlos Lima", nome_atendente: "João Silva", departamento: "Vendas", hora_retorno: "13:00", data_retorno: "01/12", motivo_ausencia: "reunião", nome_empresa: "ACME" };
  const textos = [...Object.values(MENSAGENS_PADRAO), VARIAVEIS.map((v) => `{${v}}`).join(" / "), "Volto por volta das {hora_retorno}, no dia {data_retorno}.", "{x} {NOME_CLIENTE}, oi"];
  for (const t of textos) for (const v of [cheio, {}, { nome_cliente: "{nome_atendente}" }]) assert.equal(u.renderizarMensagem(t, v), renderizarMensagem(t, v));
  assert.deepEqual(Object.keys(u.VARIAVEL_ROTULO).sort(), [...VARIAVEIS].sort());
});

test("prévia nunca mostra código de variável", () => {
  assert.equal(u.renderizarMensagem("Olá, {nome_cliente}! Volto às {hora_retorno}.", {}), "Olá! Volto em breve.");
  assert.deepEqual(u.variaveisDesconhecidas("Oi {cpf} {nome_cliente}", ["nome_cliente"]), ["{cpf}"]);
});

test("hora digitada vira o próximo instante no fuso da empresa (inclusive depois da meia-noite)", () => {
  const agora = Date.parse("2026-12-01T16:30:20Z"); // 13:30 em Brasília
  assert.equal(u.horaParaIso("14:00", TZ, agora), "2026-12-01T17:00:00.000Z");
  assert.equal(u.horaParaIso("13:00", TZ, agora), "2026-12-02T16:00:00.000Z");
  assert.equal(u.horaParaIso("14:00", "America/Cuiaba", agora), "2026-12-01T18:00:00.000Z");
  assert.equal(u.horaParaIso("24:00", TZ, agora), null);
  assert.equal(u.horaParaIso("", TZ, agora), null);
});

test("contagem regressiva e rótulos de tempo", () => {
  const t = Date.parse("2026-12-01T16:00:00Z");
  assert.equal(u.contagemRegressiva("2026-12-01T16:42:10Z", t), "42:10");
  assert.equal(u.contagemRegressiva("2026-12-01T17:00:05Z", t), "01:00:05");
  assert.equal(u.contagemRegressiva("2026-12-01T16:00:00Z", t), null);
  assert.equal(u.formatarRetorno("2026-12-01T16:00:00Z", TZ, t), "13:00");
  assert.equal(u.formatarRetorno("2026-12-02T16:00:00Z", TZ, t), "02/12 13:00");
  assert.equal(u.formatarMinutos(90), "1h 30 min");
  assert.equal(u.formatarMinutos(null), "—");
  assert.equal(u.formatarEspera("2026-12-01T15:59:40Z", t), "agora");
  assert.equal(u.formatarEspera("2026-12-01T15:48:00Z", t), "há 12 min");
});

test("horários: replicar para dias úteis não mexe no fim de semana; validação igual à do servidor", () => {
  let f = u.horariosParaForm([{ dia_semana: 1, inicio: "11:30", fim: "12:30" }, { dia_semana: 6, inicio: "13:00", fim: "14:00" }]);
  f = u.replicarDiasUteis(f, 1);
  assert.deepEqual(f.filter((h) => h.ativo).map((h) => [h.dia_semana, h.inicio]), [[1, "11:30"], [2, "11:30"], [3, "11:30"], [4, "11:30"], [5, "11:30"], [6, "13:00"]]);
  const com = (inicio, fim) => [{ dia_semana: 1, ativo: true, inicio, fim }];
  assert.equal(u.erroHorarios(com("12:00", "13:00")), "");
  assert.equal(u.erroHorarios(com("23:30", "00:30")), "");
  assert.match(u.erroHorarios(com("13:00", "12:00")), /8 horas/);
  assert.match(u.erroHorarios(com("12:00", "12:00")), /iguais/);
  assert.match(u.erroHorarios(com("12:00", "12:03")), /5 minutos/);
  assert.match(u.erroHorarios(com("", "13:00")), /preencha/);
});

test("formulário: só envia o que mudou; foco no campo padrão não vira mensagem personalizada", () => {
  const padroes = { almoco: "Texto padrão" };
  const base = u.formDaConfig({ config: { modo: "manual" }, horarios: [], mensagens: {} });
  assert.equal(u.diffForm(base, base), null);
  const focado = { ...base, mensagens: { ...base.mensagens, almoco: { ativa: false, texto: "Texto padrão " } } };
  assert.equal(u.diffForm(base, u.semCopiaDoPadrao(focado, padroes)), null);
  const mudou = { ...base, modo: "automatico", mensagens: { ...base.mensagens, almoco: { ativa: true, texto: "Meu texto" } } };
  assert.deepEqual(u.diffForm(base, u.semCopiaDoPadrao(mudou, padroes)), { modo: "automatico", mensagens: { almoco: { ativa: true, texto: "Meu texto" } } });
  const restaurou = u.diffForm(u.formDaConfig({ mensagens: { almoco: { ativa: true, texto: "Meu" } } }), u.formDaConfig({ mensagens: { almoco: { ativa: true, texto: null } } }));
  assert.deepEqual(restaurou, { mensagens: { almoco: { texto: null } } });
  // dia desligado com horário diferente não é alteração
  const off = { ...base, horarios: base.horarios.map((h) => (h.dia_semana === 3 ? { ...h, inicio: "10:00" } : h)) };
  assert.equal(u.diffForm(base, off), null);
});

test("rebase: o que a pessoa mexeu fica, o resto acompanha o servidor (gestor não é revertido)", () => {
  const base = u.formDaConfig({ config: { modo: "manual", retorno_automatico: true }, horarios: [{ dia_semana: 1, inicio: "12:00", fim: "13:00" }], mensagens: {} });
  // eu mudei terça e o texto da pausa; o gestor mudou segunda, o modo e o texto do almoço
  const form = {
    ...base,
    horarios: base.horarios.map((h) => (h.dia_semana === 2 ? { ...h, ativo: true, inicio: "11:00", fim: "12:00" } : h)),
    mensagens: { ...base.mensagens, pausa: { ...base.mensagens.pausa, texto: "Minha pausa" } },
  };
  const novo = u.formDaConfig({ config: { modo: "automatico", retorno_automatico: true }, horarios: [{ dia_semana: 1, inicio: "13:00", fim: "14:00" }], mensagens: { almoco: { ativa: true, texto: "Do gestor" } } });
  const r = u.rebasearForm(base, form, novo);
  assert.equal(r.modo, "automatico");
  const dia = (f, d) => f.horarios.find((h) => h.dia_semana === d);
  assert.equal(dia(r, 1).inicio, "13:00");
  assert.equal(dia(r, 2).inicio, "11:00");
  assert.deepEqual([r.mensagens.almoco.texto, r.mensagens.almoco.ativa, r.mensagens.pausa.texto], ["Do gestor", true, "Minha pausa"]);
  // salvar depois disso manda só o que é meu (os horários vão inteiros, já com a segunda do gestor)
  const d = u.diffConfig(novo, r, {});
  assert.deepEqual(Object.keys(d).sort(), ["horarios", "mensagens"]);
  assert.deepEqual(Object.keys(d.mensagens), ["pausa"]);
  // salvou: enviado = form → nada continua "alterado"
  assert.equal(u.diffConfig(r, u.rebasearForm(r, r, r), {}), null);
  // digitou durante o salvar: só isso continua pendente
  const digitou = { ...r, modo: "manual" };
  assert.deepEqual(u.diffConfig(r, u.rebasearForm(r, digitou, r), {}), { modo: "manual" });
  // texto salvo idêntico ao padrão não deixa a tela "suja" para sempre
  const igual = u.formDaConfig({ mensagens: { almoco: { ativa: true, texto: "Padrão" } } });
  assert.equal(u.diffConfig(igual, igual, { almoco: "Padrão" }), null);
});

test("regras da empresa: só o que mudou; texto apagado vira null", () => {
  const msgs = Object.fromEntries(u.TIPOS.map((t) => [t.id, t.id === "almoco" ? "Oi" : ""]));
  const base = { instalado: true, atualizado_em: "x", ativo: true, modo_filas: "manter", mensagens: msgs };
  assert.deepEqual(u.diffRegras(base, { ...base, mensagens: { ...msgs } }), {});
  assert.deepEqual(u.diffRegras(base, { ...base, modo_filas: "bloquear", mensagens: { ...msgs, almoco: " ", pausa: "P" } }), { modo_filas: "bloquear", mensagens: { almoco: null, pausa: "P" } });
});

test("almoço programado só serve de retorno quando está perto", () => {
  const t = Date.parse("2026-12-01T12:00:00Z");
  assert.equal(u.almocoServeDeRetorno({ inicio: "2026-12-01T15:00:00Z", fim: "2026-12-01T16:00:00Z" }, t), true);
  assert.equal(u.almocoServeDeRetorno({ inicio: "2026-12-01T11:30:00Z", fim: "2026-12-01T12:30:00Z" }, t), true);
  assert.equal(u.almocoServeDeRetorno({ inicio: "2026-12-04T15:00:00Z", fim: "2026-12-04T16:00:00Z" }, t), false);
  assert.equal(u.almocoServeDeRetorno(null, t), false);
});

test("resumo do horário em uma frase", () => {
  const h = (d, i, f) => ({ dia_semana: d, inicio: i, fim: f, ativo: true });
  const uteis = [1, 2, 3, 4, 5].map((d) => h(d, "12:00", "13:00"));
  assert.equal(u.resumoHorarios(uteis), "Seg a Sex, 12:00–13:00");
  assert.equal(u.resumoHorarios([...uteis.slice(0, 4), h(5, "11:30", "12:30")]), "Seg a Qui, 12:00–13:00; Sex, 11:30–12:30");
  assert.equal(u.resumoHorarios([h(1, "12:00", "13:00"), h(3, "12:00", "13:00")]), "Seg, Qua, 12:00–13:00");
  assert.equal(u.resumoHorarios([...uteis, h(6, "12:00", "13:00"), h(0, "12:00", "13:00")]), "Seg a Dom, 12:00–13:00");
  assert.equal(u.resumoHorarios([{ ...h(1, "12:00", "13:00"), ativo: false }]), "");
  assert.equal(u.resumoHorarios(null), "");
});

test("quando: hoje, amanhã e dia da semana no fuso da empresa", () => {
  const t = Date.parse("2026-12-04T23:00:00Z"); // sexta, 20h em Brasília
  assert.equal(u.formatarQuando("2026-12-05T00:30:00Z", TZ, t), "hoje às 21:30");
  assert.equal(u.formatarQuando("2026-12-05T15:00:00Z", TZ, t), "amanhã às 12:00");
  assert.equal(u.formatarQuando("2026-12-07T15:00:00Z", TZ, t), "seg, 07/12 às 12:00");
});

test("aviso ao cliente: diz o que REALMENTE sai (ou por que não sai)", () => {
  const dados = { textos_padrao: { pausa: "Volto às {hora_retorno}." }, usuario: { nome: "Ana" }, fuso: { timezone: TZ } };
  const form = (extra = {}, m = {}) => ({ ...u.formDaConfig({ config: {}, mensagens: { pausa: { ativa: true, texto: "Meu texto {hora_retorno}", ...m } } }), ...extra });
  const p = { tipo: "pausa", dados, retornoIso: "2026-12-01T17:30:00Z" };
  assert.deepEqual(u.avisoDaAusencia({ ...p, form: form() }), { texto: "Meu texto 14:30" });
  assert.match(u.avisoDaAusencia({ ...p, form: form({}, { ativa: false }) }).motivo, /não recebe aviso/);
  assert.match(u.avisoDaAusencia({ ...p, form: form({ automacao_ativa: false }) }).motivo, /pausadas/);
  assert.deepEqual(u.avisoDaAusencia({ ...p, form: form(), dados: { ...dados, permite_mensagens_proprias: false } }), { texto: "Volto às 14:30." });
  assert.deepEqual(u.avisoDaAusencia({ ...p, form: form({}, { texto: "" }), retornoIso: null }), { texto: "Volto em breve." });
});

console.log(`\n${n} testes do Smart Status passaram.`);
