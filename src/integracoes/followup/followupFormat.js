/**
 * Follow-up Inteligente — rótulos e formatação (puro, sem React e sem rede).
 * Horários sempre no fuso da EMPRESA: o prazo é dela, não do computador de quem olha.
 */

const LOCALE = "pt-BR";

export const PERIODOS = [
  { id: "7", rotulo: "7 dias" },
  { id: "30", rotulo: "30 dias" },
  { id: "90", rotulo: "90 dias" },
  { id: "365", rotulo: "12 meses" },
];

export const GRUPOS = [
  { id: "todos", rotulo: "Todos" },
  { id: "programados", rotulo: "Programados" },
  { id: "enviados", rotulo: "Enviados" },
  { id: "simulados", rotulo: "Simulados" },
  { id: "respondidos", rotulo: "Responderam" },
  { id: "cancelados", rotulo: "Cancelados" },
  { id: "falhas", rotulo: "Falhas" },
];

/** Estado do backend → rótulo e tom. Vocabulário fechado. */
export const ESTADOS = Object.freeze({
  programado: { rotulo: "Programado", tom: "info" },
  enviando: { rotulo: "Enviando", tom: "info" },
  enviado: { rotulo: "Enviado", tom: "ok" },
  simulado: { rotulo: "Simulado", tom: "violet" },
  respondido: { rotulo: "Cliente respondeu", tom: "ok" },
  incerto: { rotulo: "Sem confirmação", tom: "warn" },
  falhou: { rotulo: "Falhou", tom: "erro" },
  cancelado_manual: { rotulo: "Cancelado", tom: "neutro" },
  cancelado_retomada: { rotulo: "Vendedor retomou", tom: "neutro" },
  cancelado_sistema: { rotulo: "Cancelado", tom: "neutro" },
  substituido: { rotulo: "Substituído", tom: "neutro" },
  expirado: { rotulo: "Expirado", tom: "neutro" },
});

export function infoEstado(item) {
  const e = ESTADOS[item?.estado];
  if (!e) return { rotulo: String(item?.estado || "—"), tom: "neutro" };
  if (item.estado === "enviado" && item.resposta_em) return { rotulo: "Respondido após envio", tom: "ok" };
  return e;
}

const MOTIVOS = Object.freeze({
  cliente_respondeu: "O cliente respondeu antes do envio.",
  vendedor_retomou: "O vendedor voltou a falar com o cliente.",
  cancelado_pelo_usuario: "Cancelado manualmente.",
  novo_orcamento: "Um orçamento mais novo foi enviado a este cliente.",
  desativado: "O Follow-up Inteligente foi desativado.",
  atendente_desativado: "O vendedor deixou de participar do follow-up.",
  atendente_inativo: "O vendedor foi desativado no sistema.",
  conversa_removida: "A conversa não existe mais.",
  orcamento_removido: "A mensagem do orçamento não existe mais.",
  orcamento_apagado: "A mensagem do orçamento foi apagada.",
  orcamento_nao_entregue: "O WhatsApp não entregou o orçamento.",
  descadastrado: "O cliente pediu para não receber mensagens.",
  canal_mudou: "A conversa passou para outro número de WhatsApp.",
  telefone_mudou: "O telefone do contato mudou.",
  sem_expediente: "A empresa não tem horário comercial aberto.",
  mensagem_invalida: "A mensagem ficou vazia.",
  prazo_vencido: "O prazo para enviar terminou.",
  reconhecido_tarde: "O envio do orçamento só foi reconhecido depois do prazo.",
  interrompido_no_envio: "O servidor reiniciou durante o envio. Por segurança, não é reenviado.",
  recusado_depois_do_aceite: "O WhatsApp aceitou e depois recusou a mensagem.",
});

const ESPERAS = Object.freeze({
  aguardando_entrega: "Aguardando o WhatsApp confirmar a entrega do orçamento",
  whatsapp_nao_confirmou: "WhatsApp indisponível. Nova tentativa em instantes",
  limite_diario: "Limite diário deste número atingido",
  fora_do_horario: "Aguardando o horário comercial",
  envio_nao_iniciado: "O envio não começou. Nova tentativa em instantes",
  erro_interno: "Nova tentativa em instantes",
  telefone_indisponivel: "Telefone do contato indisponível no momento",
});

/** Motivo em português. Texto do WhatsApp (não mapeado) aparece só em falha/incerto. */
export function textoMotivo(item) {
  if (!item) return null;
  if (item.estado === "programado") return item.espera_motivo ? ESPERAS[item.espera_motivo] || "Aguardando para enviar" : null;
  const m = item.motivo;
  if (!m) return null;
  if (MOTIVOS[m]) return MOTIVOS[m];
  if (ESPERAS[m]) return `Expirou: ${ESPERAS[m].charAt(0).toLowerCase()}${ESPERAS[m].slice(1)}.`;
  return ["falhou", "incerto"].includes(item.estado) ? "O WhatsApp não confirmou a mensagem. Ela não é reenviada, para não duplicar." : null;
}

// ---------------------------------------------------------------------------
// Datas no fuso da empresa
// ---------------------------------------------------------------------------

const ms = (iso) => {
  const t = iso instanceof Date ? iso.getTime() : typeof iso === "number" ? iso : Date.parse(String(iso || ""));
  return Number.isFinite(t) ? t : NaN;
};

const FORMATADORES = new Map();
function formatador(tz, opts) {
  const k = `${tz}|${JSON.stringify(opts)}`;
  if (!FORMATADORES.has(k)) {
    let f;
    try {
      f = new Intl.DateTimeFormat(LOCALE, { timeZone: tz, ...opts });
    } catch {
      f = new Intl.DateTimeFormat(LOCALE, opts);
    }
    FORMATADORES.set(k, f);
  }
  return FORMATADORES.get(k);
}

/** Partes do relógio de parede da empresa. */
export function partes(instante, tz) {
  const out = {};
  for (const p of formatador(tz, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms(instante)))) {
    out[p.type] = p.value;
  }
  return out;
}

const diaChave = (instante, tz) => {
  const p = partes(instante, tz);
  return `${p.year}-${p.month}-${p.day}`;
};

/** "hoje, 14:30" · "amanhã, 08:30" · "ontem, 17:02" · "seg, 07/12, 08:30" */
export function formatarQuando(iso, tz, agora = Date.now()) {
  const t = ms(iso);
  if (!Number.isFinite(t)) return "—";
  const hora = formatador(tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(t));
  const dia = diaChave(t, tz);
  const DIA = 86_400_000;
  if (dia === diaChave(agora, tz)) return `hoje, ${hora}`;
  if (dia === diaChave(agora + DIA, tz)) return `amanhã, ${hora}`;
  if (dia === diaChave(agora - DIA, tz)) return `ontem, ${hora}`;
  const p = partes(t, tz);
  const semana = formatador(tz, { weekday: "short" }).format(new Date(t)).replace(".", "");
  const ano = partes(agora, tz).year === p.year ? "" : `/${p.year}`;
  return `${semana}, ${p.day}/${p.month}${ano}, ${hora}`;
}

/** "em 2 h 05 min" · "em 12 min" · "agora" — para o prazo de um programado. */
export function formatarFalta(iso, agora = Date.now()) {
  const t = ms(iso);
  if (!Number.isFinite(t)) return "";
  const min = Math.ceil((t - agora) / 60_000);
  if (min <= 0) return "agora";
  if (min < 60) return `em ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `em ${h} h ${String(min % 60).padStart(2, "0")} min` : `em ${h} h`;
  const d = Math.floor(h / 24);
  return d === 1 ? "em 1 dia" : `em ${d} dias`;
}

/** 240 → "4 horas" · 90 → "1 h 30 min" · 1440 → "1 dia" */
export function formatarDuracao(minutos) {
  const n = Math.round(Number(minutos));
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n < 60) return n === 1 ? "1 minuto" : `${n} minutos`;
  if (n % 1440 === 0) return n === 1440 ? "1 dia" : `${n / 1440} dias`;
  if (n % 60 === 0) return n === 60 ? "1 hora" : `${n / 60} horas`;
  const d = Math.floor(n / 1440);
  const h = Math.floor((n % 1440) / 60);
  const m = n % 60;
  return [d ? `${d} d` : "", h ? `${h} h` : "", m ? `${m} min` : ""].filter(Boolean).join(" ");
}

/** Valores de <input type="date"> e <input type="time"> no fuso da empresa. */
export function paraInputs(iso, tz) {
  const p = partes(iso, tz);
  return { data: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}` };
}

/** Data + hora digitadas (relógio da EMPRESA) → ISO em UTC, ou null se inválidas. */
export function deInputs(data, hora, tz) {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(data || ""));
  const h = /^(\d{2}):(\d{2})/.exec(String(hora || ""));
  if (!d || !h) return null;
  const alvo = Date.UTC(+d[1], +d[2] - 1, +d[3], +h[1], +h[2]);
  if (!Number.isFinite(alvo)) return null;
  let palpite = alvo;
  for (let i = 0; i < 3; i += 1) {
    const p = partes(palpite, tz);
    const diff = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - alvo;
    if (diff === 0) break;
    palpite -= diff;
  }
  return new Date(palpite).toISOString();
}

// ---------------------------------------------------------------------------
// Próxima ação, mensagem e configuração
// ---------------------------------------------------------------------------

/** @returns {{titulo: string, detalhe: string|null}} */
export function textoProximaAcao(item, tz, agora = Date.now()) {
  const p = item?.proxima_acao || { tipo: "nenhuma" };
  switch (p.tipo) {
    case "enviar":
      return { titulo: `Enviar ${formatarFalta(p.em, agora)}`, detalhe: formatarQuando(p.em, tz, agora) };
    case "simular":
      return { titulo: `Simular ${formatarFalta(p.em, agora)}`, detalhe: formatarQuando(p.em, tz, agora) };
    case "segurado":
      return { titulo: ESPERAS[p.motivo] || "Aguardando para enviar", detalhe: formatarQuando(p.em, tz, agora) };
    case "enviando":
      return { titulo: "Enviando agora", detalhe: null };
    case "aguardar_resposta":
      return { titulo: "Aguardando resposta", detalhe: `até ${formatarQuando(p.em, tz, agora)}` };
    default:
      return { titulo: "Nenhuma", detalhe: null };
  }
}

export const VARIAVEL_ROTULO = Object.freeze({
  primeiro_nome_cliente: "Primeiro nome",
  nome_cliente: "Nome completo",
  vendedor: "Vendedor",
  numero_orcamento: "Nº do orçamento",
  valor_orcamento: "Valor",
});

export function variaveisDesconhecidas(texto, conhecidas) {
  const out = [];
  for (const m of String(texto || "").matchAll(/\{([^{}\s]{1,40})\}/g)) {
    if (!conhecidas.includes(m[1].toLowerCase()) && !out.includes(m[0])) out.push(m[0]);
  }
  return out;
}

export const TEMPOS = [
  { min: 60, rotulo: "1 h" },
  { min: 120, rotulo: "2 h" },
  { min: 240, rotulo: "4 h" },
  { min: 480, rotulo: "8 h" },
  { min: 1440, rotulo: "24 h" },
  { min: 2880, rotulo: "48 h" },
];

const CAMPOS = ["ativo", "modo", "espera_min", "carencia_vendedor_min", "mensagem", "somente_horario_comercial", "limite_diario", "intervalo_envio_seg"];

export function formDaConfig(config) {
  const f = {};
  for (const c of CAMPOS) f[c] = config?.[c];
  f.mensagem = config?.mensagem || "";
  return f;
}

/** Só o que mudou vai para o servidor: duas pessoas salvando campos diferentes não se sobrescrevem. */
export function diffConfig(base, form) {
  const d = {};
  for (const c of CAMPOS) {
    const a = c === "mensagem" ? String(base?.[c] || "").trim() : base?.[c];
    const b = c === "mensagem" ? String(form?.[c] || "").trim() : form?.[c];
    if (a !== b) d[c] = b;
  }
  return d;
}

/** Erros do formulário por campo ({} = válido). Os limites vêm do servidor. */
export function errosConfig(form, limites, variaveis) {
  const e = {};
  const rotulos = { espera_min: "O tempo de espera", carencia_vendedor_min: "A carência", limite_diario: "O limite diário", intervalo_envio_seg: "O espaçamento" };
  for (const [c, r] of Object.entries(rotulos)) {
    const [min, max] = limites?.[c] || [];
    const v = form[c];
    if (!Number.isInteger(v) || v < min || v > max) e[c] = `${r} deve ficar entre ${min} e ${max}.`;
  }
  const t = String(form.mensagem || "").trim();
  const ruins = variaveisDesconhecidas(t, variaveis || []);
  if (t.length > (limites?.mensagem || 1000)) e.mensagem = `A mensagem tem ${t.length} caracteres; o máximo é ${limites?.mensagem || 1000}.`;
  else if (ruins.length) e.mensagem = `Variável não reconhecida: ${ruins.join(", ")}.`;
  else if (t && !/[\p{L}\p{N}]/u.test(t.replace(/\{[^{}\s]{1,40}\}/g, ""))) e.mensagem = "Escreva um texto além das variáveis.";
  return e;
}

/** Eventos do histórico → frase. */
const EVENTOS = Object.freeze({
  programado: "Acompanhamento iniciado",
  reprogramado: "Reprogramado",
  respondido: "Cliente respondeu",
  resposta_recebida: "Cliente respondeu ao follow-up",
  cancelado_manual: "Cancelado manualmente",
  cancelado_retomada: "Vendedor retomou a conversa",
  cancelado_sistema: "Cancelado automaticamente",
  substituido: "Substituído por um orçamento mais novo",
  expirado: "Expirou sem envio",
  simulado: "Simulado (nada foi enviado)",
  enviado: "Mensagem enviada",
  incerto: "Envio sem confirmação",
  falhou: "Falha no envio",
  recuperado: "Retomado após reinício do servidor",
});

export const textoEvento = (tipo) => EVENTOS[tipo] || "Atualização";

export function formatarTaxa(v) {
  return v == null || !Number.isFinite(Number(v)) ? "—" : `${Number(v).toLocaleString(LOCALE, { maximumFractionDigits: 1 })}%`;
}

/** Cancelados por pessoas ou pelo sistema, para o subtítulo do indicador. */
export function resumoCancelados(i) {
  const partesTxt = [];
  if (i?.cancelados_retomada) partesTxt.push(`${i.cancelados_retomada} por retomada`);
  const outros = (i?.cancelados_sistema || 0) + (i?.substituidos || 0) + (i?.expirados || 0);
  if (outros) partesTxt.push(`${outros} pelo sistema`);
  return partesTxt.length ? `+ ${partesTxt.join(", ")}` : "pela equipe";
}
