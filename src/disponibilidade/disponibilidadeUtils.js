/** Smart Status — catálogo e funções puras (sem React, sem rede). */

export const TIPOS = [
  { id: "almoco", acao: "Almoço", rotulo: "Horário de almoço", curto: "Almoço", cor: "laranja" },
  { id: "pausa", acao: "Pausa", rotulo: "Em pausa", curto: "Pausa", cor: "amarelo" },
  { id: "reuniao", acao: "Reunião", rotulo: "Em reunião", curto: "Reunião", cor: "azul" },
  { id: "treinamento", acao: "Treinamento", rotulo: "Em treinamento", curto: "Treinamento", cor: "roxo" },
  { id: "indisponivel", acao: "Ficar indisponível", rotulo: "Indisponível", curto: "Indisponível", cor: "vermelho" },
  { id: "personalizada", acao: "Outra ausência", rotulo: "Ausência personalizada", curto: "Personalizada", cor: "ciano" },
];
export const TIPO_POR_ID = Object.fromEntries(TIPOS.map((t) => [t.id, t]));

export const CORES = [
  { id: "ciano", nome: "Ciano" },
  { id: "azul", nome: "Azul" },
  { id: "roxo", nome: "Roxo" },
  { id: "rosa", nome: "Rosa" },
  { id: "laranja", nome: "Laranja" },
  { id: "cinza", nome: "Cinza" },
];

export const DIAS = [
  { id: 1, nome: "Segunda", curto: "Seg" },
  { id: 2, nome: "Terça", curto: "Ter" },
  { id: 3, nome: "Quarta", curto: "Qua" },
  { id: 4, nome: "Quinta", curto: "Qui" },
  { id: 5, nome: "Sexta", curto: "Sex" },
  { id: 6, nome: "Sábado", curto: "Sáb" },
  { id: 0, nome: "Domingo", curto: "Dom" },
];

export const VARIAVEL_ROTULO = {
  nome_cliente: "Nome do cliente",
  primeiro_nome_cliente: "Primeiro nome do cliente",
  nome_atendente: "Nome do atendente",
  primeiro_nome_atendente: "Primeiro nome do atendente",
  departamento: "Departamento",
  hora_retorno: "Hora de retorno",
  data_retorno: "Data de retorno",
  motivo_ausencia: "Motivo da ausência",
  nome_empresa: "Nome da empresa",
};

export const DURACOES = [15, 30, 45, 60, 90];
export const PRORROGACOES = [5, 10, 15, 30];

/** Status para exibição: ausência ativa ou "Disponível". */
export function statusDe(sessao) {
  if (!sessao) return { tipo: "disponivel", rotulo: "Disponível", cor: "verde" };
  return { tipo: sessao.tipo, rotulo: sessao.rotulo || TIPO_POR_ID[sessao.tipo]?.rotulo || "Ausente", cor: sessao.cor || "cinza" };
}

// ---------------------------------------------------------------------------
// Datas (sempre no fuso da EMPRESA)
// ---------------------------------------------------------------------------

const cacheFmt = new Map();
function formatador(timezone, opcoes) {
  const k = `${timezone}|${JSON.stringify(opcoes)}`;
  if (!cacheFmt.has(k)) {
    let f;
    try {
      f = new Intl.DateTimeFormat("pt-BR", { timeZone: timezone || "America/Sao_Paulo", ...opcoes });
    } catch {
      f = new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", ...opcoes });
    }
    cacheFmt.set(k, f);
  }
  return cacheFmt.get(k);
}

function formatar(iso, timezone, opcoes) {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : formatador(timezone, opcoes).format(d);
}

export const formatarHora = (iso, tz) => formatar(iso, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const formatarData = (iso, tz) => formatar(iso, tz, { day: "2-digit", month: "2-digit" });
export const formatarDataHora = (iso, tz) =>
  formatar(iso, tz, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** "13:00" se for hoje; "02/12 13:00" se for outro dia. */
export function formatarRetorno(iso, tz, agoraMs = Date.now()) {
  if (!iso) return "";
  const hora = formatarHora(iso, tz);
  return formatarData(iso, tz) === formatarData(new Date(agoraMs).toISOString(), tz) ? hora : `${formatarData(iso, tz)} ${hora}`;
}

/** 90 → "1h 30min". */
export function formatarMinutos(min) {
  if (min == null || !Number.isFinite(Number(min))) return "—";
  const n = Math.max(0, Math.round(Number(min)));
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m ? `${h}h ${m} min` : `${h}h`;
}

/** Contagem regressiva: "00:42:10"; vencida → null. */
export function contagemRegressiva(retornoIso, agoraMs) {
  const falta = new Date(retornoIso).getTime() - agoraMs;
  if (!Number.isFinite(falta) || falta <= 0) return null;
  const s = Math.ceil(falta / 1000);
  const p = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const mmss = `${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
  return h > 0 ? `${p(h)}:${mmss}` : mmss;
}

/** Espera do cliente: "agora", "há 12min", "há 1h 5min". */
export function formatarEspera(desdeIso, agoraMs) {
  const min = Math.max(0, Math.floor((agoraMs - new Date(desdeIso).getTime()) / 60000));
  if (!Number.isFinite(min)) return "";
  if (min < 1) return "agora";
  return `há ${formatarMinutos(min)}`;
}

/**
 * "HH:MM" digitado (relógio da empresa) → instante ISO, hoje ou, se já passou, amanhã.
 * Busca por deslocamento para funcionar em qualquer fuso, sem aritmética de offset fixo.
 */
export function horaParaIso(hhmm, tz, agoraMs = Date.now()) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const alvo = Number(m[1]) * 60 + Number(m[2]);
  const agora = formatarHora(new Date(agoraMs).toISOString(), tz).split(":").map(Number);
  let delta = alvo - (agora[0] * 60 + agora[1]);
  if (delta <= 0) delta += 24 * 60;
  const inicioDoMinuto = Math.floor(agoraMs / 60000) * 60000;
  return new Date(inicioDoMinuto + delta * 60000).toISOString();
}

// ---------------------------------------------------------------------------
// Mensagem (prévia) — espelha backend/services/disponibilidade/regras.js
// ---------------------------------------------------------------------------

const tem = (x) => x != null && String(x).trim() !== "";
const primeiroNome = (n) => String(n || "").trim().split(/\s+/)[0] || "";

export function variaveisDesconhecidas(texto, variaveis) {
  const out = [];
  for (const m of String(texto || "").matchAll(/\{([^{}\s]{1,40})\}/g)) {
    if (!variaveis.includes(m[1].toLowerCase()) && !out.includes(m[0])) out.push(m[0]);
  }
  return out;
}

export function renderizarMensagem(template, v = {}) {
  let t = String(template || "");
  if (!tem(v.hora_retorno)) {
    t = t.replace(/(^|\s)(?:por volta d[aeo]s?\s+|a partir d[aeo]s?\s+|às\s+|as\s+|à\s+)?\{hora_retorno\}/gi, "$1em breve");
    t = t.replace(/\{hora_retorno\}/gi, "em breve");
  }
  if (!tem(v.data_retorno)) {
    t = t.replace(/(^|\s)(?:no dia\s+|em\s+|dia\s+|no\s+)?\{data_retorno\}/gi, "$1em breve");
    t = t.replace(/\{data_retorno\}/gi, "em breve");
  }
  if (!tem(v.nome_cliente)) t = t.replace(/\s*,?\s*\{(?:nome_cliente|primeiro_nome_cliente)\}/gi, "");
  const at = tem(v.nome_atendente);
  const valores = {
    nome_cliente: v.nome_cliente,
    primeiro_nome_cliente: primeiroNome(v.nome_cliente),
    nome_atendente: at ? v.nome_atendente : "nossa equipe",
    primeiro_nome_atendente: at ? primeiroNome(v.nome_atendente) : "nossa equipe",
    departamento: tem(v.departamento) ? v.departamento : "nossa equipe",
    hora_retorno: v.hora_retorno,
    data_retorno: v.data_retorno,
    motivo_ausencia: tem(v.motivo_ausencia) ? v.motivo_ausencia : "uma ausência temporária",
    nome_empresa: tem(v.nome_empresa) ? v.nome_empresa : "nossa empresa",
  };
  t = t.replace(/\{([^{}\s]{1,40})\}/g, (_, nome) => {
    const k = nome.toLowerCase();
    const valor = Object.prototype.hasOwnProperty.call(valores, k) ? valores[k] : "";
    return tem(valor) ? String(valor).replace(/[\r\n]+/g, " ").trim() : "";
  });
  return t
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ +([,.!?;:])/g, "$1")
    .replace(/^[\s,;:]+/, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const MOTIVO = {
  almoco: "horário de almoço",
  pausa: "uma breve pausa",
  reuniao: "reunião",
  treinamento: "treinamento",
  indisponivel: "uma ausência temporária",
  personalizada: "uma ausência temporária",
};

/** Valores de exemplo da prévia: cliente fictício, o resto é real. */
export function variaveisDaPrevia({ tipo, usuario, empresaNome, retornoIso, timezone, exporMotivo, rotulo }) {
  return {
    nome_cliente: "Marina Alves",
    nome_atendente: usuario?.nome || "",
    departamento: usuario?.departamentos?.[0]?.nome || "",
    hora_retorno: retornoIso ? formatarHora(retornoIso, timezone) : "",
    data_retorno: retornoIso ? formatarData(retornoIso, timezone) : "",
    motivo_ausencia: exporMotivo ? (tipo === "personalizada" && rotulo) || MOTIVO[tipo] : "",
    nome_empresa: empresaNome || "",
  };
}

// ---------------------------------------------------------------------------
// Horários
// ---------------------------------------------------------------------------

/** Lista da API → 7 linhas editáveis (dia sem registro nasce desligado em 12:00–13:00). */
export function horariosParaForm(horarios) {
  const map = new Map((horarios || []).map((h) => [Number(h.dia_semana), h]));
  return DIAS.map((d) => {
    const h = map.get(d.id);
    return { dia_semana: d.id, ativo: !!h && h.ativo !== false, inicio: h?.inicio || "12:00", fim: h?.fim || "13:00" };
  });
}

export function minutosDaJanela(inicio, fim) {
  const n = (s) => {
    const m = /^(\d{2}):(\d{2})$/.exec(String(s || ""));
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  };
  const d = n(fim) - n(inicio);
  if (!Number.isFinite(d)) return NaN;
  return d > 0 ? d : d + 1440;
}

/** Primeiro erro legível, ou "". Mesmas regras do backend. */
export function erroHorarios(linhas) {
  for (const l of linhas) {
    if (!l.ativo) continue;
    const nome = DIAS.find((d) => d.id === l.dia_semana)?.nome || "";
    const min = minutosDaJanela(l.inicio, l.fim);
    if (!Number.isFinite(min)) return `${nome}: preencha o início e o término.`;
    if (l.inicio === l.fim) return `${nome}: o início e o término são iguais.`;
    if (min < 5) return `${nome}: o intervalo precisa ter pelo menos 5 minutos.`;
    if (min > 480) return `${nome}: o intervalo passa de 8 horas. Confira o início e o término.`;
  }
  return "";
}

/** Copia o horário de um dia para segunda a sexta (fim de semana fica como está). */
export function replicarDiasUteis(linhas, dia) {
  const origem = linhas.find((l) => l.dia_semana === dia);
  if (!origem) return linhas;
  return linhas.map((l) => (l.dia_semana >= 1 && l.dia_semana <= 5 ? { ...l, ativo: true, inicio: origem.inicio, fim: origem.fim } : l));
}

// ---------------------------------------------------------------------------
// Formulário completo do atendente (janela individual e edição pelo gestor)
// ---------------------------------------------------------------------------

export function formDaConfig(dados) {
  const c = dados?.config || {};
  return {
    automacao_ativa: c.automacao_ativa !== false,
    modo: c.modo === "automatico" ? "automatico" : "manual",
    retorno_automatico: c.retorno_automatico !== false,
    lembrete_ativo: c.lembrete_ativo === true,
    lembrete_antecedencia_min: Number(c.lembrete_antecedencia_min) || 5,
    permite_prorrogar: c.permite_prorrogar !== false,
    expor_motivo: c.expor_motivo === true,
    personalizado_rotulo: c.personalizado_rotulo || "",
    personalizado_cor: c.personalizado_cor || "ciano",
    bloqueado_gestor: c.bloqueado_gestor === true,
    horarios: horariosParaForm(dados?.horarios),
    mensagens: Object.fromEntries(
      TIPOS.map((t) => [t.id, { ativa: dados?.mensagens?.[t.id]?.ativa === true, texto: dados?.mensagens?.[t.id]?.texto || "" }])
    ),
  };
}

/** Só o que mudou em relação ao salvo. null = nada mudou. */
export function diffForm(base, atual) {
  const out = {};
  for (const k of Object.keys(base)) {
    if (k === "horarios" || k === "mensagens") continue;
    if (base[k] !== atual[k]) out[k] = k === "personalizado_rotulo" ? atual[k].trim() || null : atual[k];
  }
  const chave = (l) => JSON.stringify(l.map((h) => [h.dia_semana, h.ativo, h.ativo ? h.inicio : "", h.ativo ? h.fim : ""]));
  if (chave(base.horarios) !== chave(atual.horarios)) {
    out.horarios = atual.horarios.filter((h) => h.ativo).map(({ dia_semana, inicio, fim }) => ({ dia_semana, inicio, fim, ativo: true }));
  }
  const msgs = {};
  for (const t of TIPOS) {
    const a = base.mensagens[t.id];
    const b = atual.mensagens[t.id];
    const m = {};
    if (a.ativa !== b.ativa) m.ativa = b.ativa;
    if (a.texto.trim() !== b.texto.trim()) m.texto = b.texto.trim() || null;
    if (Object.keys(m).length) msgs[t.id] = m;
  }
  if (Object.keys(msgs).length) out.mensagens = msgs;
  return Object.keys(out).length ? out : null;
}

/** Texto igual ao padrão = "usar o padrão" (o campo se preenche com ele ao receber o foco). */
export function semCopiaDoPadrao(form, padroes) {
  const mensagens = {};
  for (const t of TIPOS) {
    const m = form.mensagens[t.id];
    mensagens[t.id] = m.texto.trim() === String(padroes?.[t.id] || "").trim() ? { ...m, texto: "" } : m;
  }
  return { ...form, mensagens };
}

/** O que mudou de verdade: os dois lados sem a cópia do texto padrão. */
export function diffConfig(base, form, padroes) {
  if (!base || !form) return null;
  return diffForm(semCopiaDoPadrao(base, padroes), semCopiaDoPadrao(form, padroes));
}

/**
 * Chegou versão nova do servidor (outro aparelho, gestor, resposta do salvar) com a tela em
 * edição: cada campo que a PESSOA mexeu fica; todo o resto acompanha o servidor. Nunca manter o
 * formulário inteiro (reverteria o gestor ao salvar) nem trocá-lo inteiro (perderia a digitação).
 */
export function rebasearForm(base, form, novo) {
  if (!base || !form) return novo;
  const out = { ...novo };
  for (const k of Object.keys(novo)) {
    if (k !== "horarios" && k !== "mensagens" && form[k] !== base[k]) out[k] = form[k];
  }
  out.horarios = novo.horarios.map((h, i) => {
    const b = base.horarios[i];
    const f = form.horarios[i];
    return f.ativo !== b.ativo || f.inicio !== b.inicio || f.fim !== b.fim ? f : h;
  });
  out.mensagens = {};
  for (const t of TIPOS) {
    const b = base.mensagens[t.id];
    const f = form.mensagens[t.id];
    const n = novo.mensagens[t.id];
    out.mensagens[t.id] = { ativa: f.ativa !== b.ativa ? f.ativa : n.ativa, texto: f.texto !== b.texto ? f.texto : n.texto };
  }
  return out;
}

/** O almoço programado serve de retorno para quem inicia AGORA? (mesma janela de 4 h do servidor) */
export function almocoServeDeRetorno(proximo, agoraMs) {
  if (!proximo?.inicio || !proximo?.fim) return false;
  return new Date(proximo.fim).getTime() > agoraMs + 60_000 && new Date(proximo.inicio).getTime() - agoraMs < 4 * 3600_000;
}

/** Só as chaves que mudaram (mensagens por tipo). Objeto vazio = nada mudou. */
export function diffRegras(base, form) {
  const out = {};
  for (const k of Object.keys(base)) {
    if (k === "mensagens" || k === "instalado" || k === "configurada" || k === "atualizado_em") continue;
    if (base[k] !== form[k]) out[k] = form[k];
  }
  for (const t of TIPOS) {
    if ((base.mensagens[t.id] || "").trim() !== (form.mensagens[t.id] || "").trim()) {
      (out.mensagens ||= {})[t.id] = form.mensagens[t.id].trim() || null;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Frases que explicam a configuração (tela do atendente e do gestor)
// ---------------------------------------------------------------------------

const SEMANA = DIAS.map((d) => d.id);

/** "Seg a Sex, 12:00–13:00" · dias diferentes viram grupos: "Seg a Qui, 12:00–13:00; Sex, 11:30–12:30". */
export function resumoHorarios(linhas) {
  const ativos = (linhas || []).filter((h) => h.ativo !== false && h.inicio && h.fim);
  if (!ativos.length) return "";
  const grupos = new Map();
  for (const id of SEMANA) {
    const h = ativos.find((x) => Number(x.dia_semana) === id);
    if (!h) continue;
    const k = `${h.inicio}–${h.fim}`;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(SEMANA.indexOf(id));
  }
  const nome = (i) => DIAS[i].curto;
  return [...grupos].map(([hora, pos]) => {
    const partes = [];
    for (let i = 0; i < pos.length; ) {
      let j = i;
      while (j + 1 < pos.length && pos[j + 1] === pos[j] + 1) j += 1;
      if (j - i >= 2) partes.push(`${nome(pos[i])} a ${nome(pos[j])}`);
      else for (let k = i; k <= j; k += 1) partes.push(nome(pos[k]));
      i = j + 1;
    }
    return `${partes.join(", ")}, ${hora}`;
  }).join("; ");
}

/** "hoje às 12:00", "amanhã às 12:00", "seg, 07/12 às 12:00". */
export function formatarQuando(iso, tz, agoraMs = Date.now()) {
  if (!iso) return "";
  const dia = formatarData(iso, tz);
  const hora = formatarHora(iso, tz);
  if (dia === formatarData(new Date(agoraMs).toISOString(), tz)) return `hoje às ${hora}`;
  if (dia === formatarData(new Date(agoraMs + 86400000).toISOString(), tz)) return `amanhã às ${hora}`;
  return `${formatar(iso, tz, { weekday: "short" }).replace(".", "")}, ${dia} às ${hora}`;
}

/**
 * O que o cliente recebe numa ausência deste tipo, com o que está SALVO. `texto` = mensagem já
 * montada; sem texto, `motivo` explica por que ninguém é avisado.
 */
export function avisoDaAusencia({ tipo, dados, form, retornoIso, rotulo }) {
  if (!form?.automacao_ativa) return { motivo: "As automações estão pausadas pelo gestor: o cliente não recebe aviso." };
  const m = form.mensagens[tipo];
  if (!m?.ativa) return { motivo: "O cliente não recebe aviso nesta ausência." };
  const padrao = dados.textos_padrao?.[tipo] || "";
  const soPadrao = dados.permite_mensagens_proprias === false;
  return {
    texto: renderizarMensagem(
      (soPadrao ? "" : (m.texto || "").trim()) || padrao,
      variaveisDaPrevia({
        tipo,
        usuario: dados.usuario,
        empresaNome: dados.empresa_nome,
        retornoIso,
        timezone: dados.fuso?.timezone,
        exporMotivo: form.expor_motivo,
        rotulo: rotulo || form.personalizado_rotulo,
      })
    ),
  };
}
