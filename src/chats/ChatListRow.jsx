import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BellOff, ChartBar, Pin, Star } from "lucide-react";
import { getApiBaseUrl } from "../api/baseUrl";
import { formatHoraEmpresa } from "../utils/companyTimezone";
import { formatChatListTimeLabel } from "./chatListTimeLabel";
import { resolveTickState } from "../utils/messageTicks";
import { useEmpresaStore } from "../auth/empresaStore";
import { useAuthStore } from "../auth/authStore";
import {
  isGroupConversation,
  getStatusAtendimentoEffective,
  isAguardandoClienteManual,
  exibirBadgePagamentoConcluido,
  isClosedAttendanceStatus,
  isVCardText,
  parseVCardMeta,
  isModoSimplesAguardandoAtendente,
  isModoSimplesAguardandoCliente,
  resolveModoSimplesAguardandoEffective,
} from "../utils/conversaUtils";
import {
  formatPrazoPagamentoCompacto,
  formatPrazoPagamentoTooltip,
} from "../utils/pagamentoPrazoFormat";
import {
  formatarPrazoCompacto,
  isAutoTagAguardandoCliente,
  nivelFromAutoTags,
} from "../atendimento/aguardarClientePrazo";
import ConversationActionMenuTrigger from "./ConversationActionMenuTrigger";
import { getContactDisplay, lockCardAvatarUrl } from "./chatListDisplay";
import { getAvatarImageSrc } from "../utils/avatarProxyUrl";
import { avatarInitials } from "../utils/avatarColor";
import { contactIdentitySignature } from "./chatContactIdentity";
import { placeholderSnippetLabel } from "../conversa/bubble/utils/bubbleClassify";
import {
  rowPrefs,
  EMPTY_PENDENTES_SET,
  getLastMessage,
  pickListaUltimaMensagem,
  getEsperaMinutosAnchorIso,
  isConversaAguardandoCliente,
  isConversaAguardandoFuncionario,
  isConversaAguardandoClienteEmCobranca,
  getLastDirection,
  atendimentoRowVisualClass,
  isEmAtendimentoUltimaDoCliente,
  getAtendimentoAssigneeNames,
  resolveListaAudioDurationSec,
} from "./chatListRowAtendimento";
import { AguardandoRetornoIndicador } from "../disponibilidade/SmartStatusButton";
import { chatRowPropsAreEqual } from "./chatListRowCompare";
import { useWhatsappLabelsStore, selectConversationLabels } from "./whatsappLabelsStore";
import {
  formatEsperaDuracaoFromMinutes,
  formatEsperaDuracaoTooltip,
} from "../utils/formatEsperaDuracao";

export const CHAT_ROW_TOUCH_MOVE_PX = 12;

/** Referência estável para "sem etiquetas do WhatsApp" (evita re-render/alloc por card). */
const EMPTY_WA_LABELS = [];

const audioDurationCache = new Map(); // url -> seconds
const audioDurationPromiseCache = new Map(); // url -> Promise<number|null>
let audioDurationInFlight = 0;
const AUDIO_DURATION_CONCURRENCY = 4;
/* Teto LRU: numa jornada longa a lista vê centenas de URLs de áudio; sem este limite o
   Map crescia por toda a sessão (pressão de memória no mobile). Mesmo padrão do
   __waAudioDurationCache no ConversaBubble. */
const AUDIO_DURATION_CACHE_MAX = 1000;
const audioDurationQueue = [];

/** Só os minutos ao lado do relógio; recalcula quando minuteTick avança (tick global em ChatListRows). */
const EsperaMinutosInline = memo(function EsperaMinutosInline({
  anchorIso,
  className = "",
  wordUnit = false,
  format = "default",
  minuteTick,
}) {
  const d = parseToDate(anchorIso);
  if (!d) return null;
  const nowMs = typeof minuteTick === "number" && Number.isFinite(minuteTick) ? minuteTick : Date.now();
  const rawMin = Math.floor((nowMs - d.getTime()) / 60000);
  const mins = Number.isFinite(rawMin) ? Math.max(0, rawMin) : 0;
  const label = formatEsperaDuracaoFromMinutes(mins, { format, wordUnit });
  const cn = ["chat-list-time-espera-min", "zap-wait-time", className].filter(Boolean).join(" ");
  const waitLevel = mins < 5 ? "low" : mins <= 15 ? "mid" : "high";

  return (
    <span
      className={cn}
      data-wait-level={waitLevel}
      title={formatEsperaDuracaoTooltip(mins, d)}
    >
      {label}
    </span>
  );
});

function parseToDate(ts) {
  if (!ts) return null;
  if (ts instanceof Date) return ts;
  if (typeof ts === "number") return new Date(ts);
  const s = String(ts).trim();
  if (!s) return null;
  // Se vier sem timezone (ex.: "2026-02-10T20:36:00"), assuma UTC (Supabase timestamp sem TZ)
  const noTzIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/;
  const hasTz = /Z$|[+-]\d{2}:\d{2}$/.test(s);
  const normalized = !hasTz && noTzIso.test(s) ? `${s}Z` : s;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Hora no fuso da empresa (Configurações → Geral → Estado). O formatador vive em
// utils/companyTimezone e é memoizado lá: toLocaleTimeString com options construía um
// Intl.DateTimeFormat novo a cada linha renderizada — custo alto multiplicado pelas rows
// visíveis.
// Como no WhatsApp: hoje → hora; ontem → "Ontem"; até 6 dias → dia da semana; depois →
// data curta (`chatListTimeLabel.js`, dia civil no fuso da empresa). A linha repinta na
// virada do dia pela prop `dayKey` (ChatListRows → chatRowPropsAreEqual).
function formatHora(ts) {
  const d = parseToDate(ts);
  if (!d) return "";
  const rotulo = formatChatListTimeLabel(d);
  if (rotulo) return rotulo;
  const hora = formatHoraEmpresa(d);
  if (hora) return hora;
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/**
 * Só LETRAS (`\p{L}`): a 1.ª letra da primeira e da última palavra que tenham alguma.
 * Sem letra nenhuma (telefone, emoji, pontuação) devolve "" — quem chama desenha o boneco.
 */
function initials(nome = "") {
  const letras = String(nome)
    .trim()
    .split(/\s+/)
    .map((parte) => parte.match(/\p{L}/u)?.[0] || "")
    .filter(Boolean);
  if (!letras.length) return "";
  const a = letras[0];
  const b = letras.length > 1 ? letras[letras.length - 1] : "";
  return (a + b).toUpperCase();
}

function getMediaUrl(url, urlAbsoluta) {
  if (urlAbsoluta) return urlAbsoluta;
  if (!url) return "";
  if (url.startsWith("http://") || url.startsWith("https://")) return url;
  const base = getApiBaseUrl();
  return base.replace(/\/$/, "") + (url.startsWith("/") ? url : "/" + url);
}

function formatDuracaoSegundos(totalSeconds) {
  const s = Number(totalSeconds);
  if (!Number.isFinite(s) || s <= 0) return "";
  const sec = Math.round(s);
  const mm = Math.floor(sec / 60);
  const ss = sec % 60;
  return `${mm}:${String(ss).padStart(2, "0")}`;
}

function isPlaceholderAudioText(txt) {
  const t = String(txt || "").trim().toLowerCase();
  return t === "(áudio)" || t === "(audio)";
}
function isPlaceholderImageText(txt) {
  const t = String(txt || "").trim().toLowerCase();
  return t === "(imagem)" || t === "(foto)";
}
function isPlaceholderVideoText(txt) {
  const t = String(txt || "").trim().toLowerCase();
  return t === "(vídeo)" || t === "(video)";
}
function isPlaceholderStickerText(txt) {
  const t = String(txt || "").trim().toLowerCase();
  return t === "(figurinha)" || t === "(sticker)";
}
function isPlaceholderFileText(txt) {
  const t = String(txt || "").trim().toLowerCase();
  return t === "(arquivo)" || t === "(documento)";
}
function isPlaceholderLocationText(txt) {
  const t = String(txt || "").trim().toLowerCase();
  return t === "(localização)" || t === "(localizacao)";
}
function isPlaceholderGenericMessageText(txt) {
  const t = String(txt || "").trim().toLowerCase();
  return t === "(mensagem)" || t === "(mensagem vazia)";
}

/** Detecta se mensagem é contato compartilhado (vCard) */
function isContactMessage(last) {
  const tipo = String(last?.tipo || "").toLowerCase();
  if (tipo === "contact") return true;
  const txt = last?.texto ?? last?.conteudo ?? last?.body ?? "";
  return typeof txt === "string" && isVCardText(txt);
}

/** Formata telefone para preview compacto */
function formatPhonePreview(phone) {
  if (!phone) return "";
  const p = String(phone).replace(/\D/g, "");
  if (p.startsWith("55") && p.length > 11) {
    const ddd = p.slice(2, 4);
    const rest = p.slice(4);
    if (rest.length >= 8) return `+55 ${ddd} ${rest.slice(0, 5)}-${rest.slice(5)}`;
  }
  return p.length >= 10 ? `+${p}` : String(phone);
}

function PreviewIcon({ type, className = "" }) {
  const t = String(type || "").toLowerCase();
  if (t === "audio") {
    return (
      <svg className={`chat-preview-ico ${className}`} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M12 14a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v5a3 3 0 0 0 3 3Zm7-3a1 1 0 1 0-2 0a5 5 0 0 1-10 0a1 1 0 1 0-2 0a7 7 0 0 0 6 6.92V20H8a1 1 0 1 0 0 2h8a1 1 0 1 0 0-2h-3v-2.08A7 7 0 0 0 19 11Z"
        />
      </svg>
    );
  }
  if (t === "imagem") {
    return (
      <svg className={`chat-preview-ico ${className}`} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M21 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5Zm-2 0v9.2l-2.7-2.7a2 2 0 0 0-2.8 0l-6.3 6.3l-1.7-1.7a2 2 0 0 0-2.8 0L5 18.7V5h14ZM8.5 10A1.5 1.5 0 1 0 7 8.5A1.5 1.5 0 0 0 8.5 10Z"
        />
      </svg>
    );
  }
  if (t === "video") {
    return (
      <svg className={`chat-preview-ico ${className}`} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M17 10.5V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3.5l4 4v-11l-4 4ZM10 9.5v5l4-2.5l-4-2.5Z"
        />
      </svg>
    );
  }
  if (t === "sticker") {
    return (
      <svg className={`chat-preview-ico ${className}`} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M12 2a10 10 0 1 0 10 10c0-.7-.07-1.38-.2-2.03A7 7 0 0 1 14 17h-4a3 3 0 0 1-3-3v-4A7 7 0 0 1 14.03 2.2C13.38 2.07 12.7 2 12 2Zm-3 9a1 1 0 1 0 0-2a1 1 0 0 0 0 2Zm6 0a1 1 0 1 0 0-2a1 1 0 0 0 0 2Zm-6.2 3.3a1 1 0 0 0 1.4 1.4a2.54 2.54 0 0 1 3.6 0a1 1 0 1 0 1.4-1.4a4.54 4.54 0 0 0-6.4 0ZM14 19.5a5.5 5.5 0 0 0 5.5-5.5H17a3 3 0 0 1-3 3v2.5Z"
        />
      </svg>
    );
  }
  if (t === "arquivo") {
    return (
      <svg className={`chat-preview-ico ${className}`} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-6Zm1 7V3.5L18.5 9H15Z"
        />
      </svg>
    );
  }
  if (t === "contact") {
    return (
      <svg className={`chat-preview-ico ${className}`} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm0 16H5V5h14v14Zm-7-2a3 3 0 0 0 3-3a3 3 0 0 0-6 0a3 3 0 0 0 3 3Zm0-10a2.5 2.5 0 1 1 0 5a2.5 2.5 0 0 1 0-5Zm0 8.5a4 4 0 0 1 3.47-2a.5.5 0 0 1 .86.5a5.5 5.5 0 0 1-9.66 0a.5.5 0 0 1 .86-.5A4 4 0 0 1 12 15.5Z"
        />
      </svg>
    );
  }
  if (t === "location") {
    return (
      <svg className={`chat-preview-ico ${className}`} width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6a2.5 2.5 0 0 1 0 5.5Z"
        />
      </svg>
    );
  }
  return null;
}

function enqueueAudioDuration(url) {
  const u = String(url || "").trim();
  if (!u) return Promise.resolve(null);
  if (audioDurationCache.has(u)) return Promise.resolve(audioDurationCache.get(u));
  if (audioDurationPromiseCache.has(u)) return audioDurationPromiseCache.get(u);

  const p = new Promise((resolve) => {
    audioDurationQueue.push({ url: u, resolve });
    pumpAudioDurationQueue();
  });
  audioDurationPromiseCache.set(u, p);
  return p;
}

function pumpAudioDurationQueue() {
  while (audioDurationInFlight < AUDIO_DURATION_CONCURRENCY && audioDurationQueue.length > 0) {
    const job = audioDurationQueue.shift();
    audioDurationInFlight++;
    loadAudioDuration(job.url)
      .then((sec) => {
        if (sec != null && Number.isFinite(sec) && sec > 0) {
          // delete+set renova a recência; despeja o mais antigo acima do teto (LRU).
          audioDurationCache.delete(job.url);
          audioDurationCache.set(job.url, sec);
          while (audioDurationCache.size > AUDIO_DURATION_CACHE_MAX) {
            const oldest = audioDurationCache.keys().next().value;
            if (oldest == null) break;
            audioDurationCache.delete(oldest);
          }
        }
        job.resolve(audioDurationCache.get(job.url) ?? null);
      })
      .catch(() => job.resolve(null))
      .finally(() => {
        audioDurationInFlight--;
        // Resolvida: a duração (se houver) já vive em audioDurationCache e a leitura futura
        // curto-circuita por ele; a promise não é mais necessária. Se deu null (rede), remover
        // aqui permite retry numa próxima passagem. Antes, quando cacheava, a entrada resolvida
        // ficava presa no Map de promessas para sempre.
        audioDurationPromiseCache.delete(job.url);
        pumpAudioDurationQueue();
      });
  }
}

function loadAudioDuration(url) {
  return new Promise((resolve) => {
    try {
      const audio = new Audio();
      audio.preload = "metadata";
      let done = false;
      const finish = (sec) => {
        if (done) return;
        done = true;
        try {
          audio.src = "";
        } catch {}
        resolve(sec ?? null);
      };

      const t = setTimeout(() => finish(null), 7000);

      audio.onloadedmetadata = () => {
        clearTimeout(t);
        const d = Number(audio.duration);
        // alguns browsers retornam Infinity até baixar mais; ignore
        if (!Number.isFinite(d) || d <= 0 || d === Infinity) return finish(null);
        finish(d);
      };
      audio.onerror = () => {
        clearTimeout(t);
        finish(null);
      };

      audio.src = url;
    } catch {
      resolve(null);
    }
  });
}

function getPreview(chat, { audioDurationSec } = {}) {
  const ultima = chat?.ultima_mensagem || chat?.ultima_mensagem_preview;
  const last = ultima || getLastMessage(chat);
  if (!last) return "Sem mensagens";

  const outPrefix = String(last?.direcao || "").toLowerCase() === "out" ? "Você: " : "";
  const tipoRaw = String(last?.tipo || "").toLowerCase();
  const txtRaw = last?.conteudo || last?.body || last?.texto || "";
  const txt = String(txtRaw || "").trim();
  const tipo =
    tipoRaw ||
    (isPlaceholderAudioText(txt) ? "audio" : "") ||
    (isPlaceholderImageText(txt) ? "imagem" : "") ||
    (isPlaceholderVideoText(txt) ? "video" : "") ||
    (isPlaceholderStickerText(txt) ? "sticker" : "") ||
    (isPlaceholderFileText(txt) ? "arquivo" : "") ||
    (isPlaceholderLocationText(txt) ? "location" : "") ||
    (isContactMessage(last) ? "contact" : "");

  if (tipo === "contact") {
    const meta = last?.contact_meta;
    const parsed = parseVCardMeta(txt) || {};
    const nome = (meta?.nome && String(meta.nome).trim()) || parsed.nome || "Contato";
    return `${outPrefix}📇 ${nome}`;
  }

  if (tipo === "location") {
    const lm = last?.location_meta;
    if (lm && typeof lm === "object") {
      const la = Number(lm.latitude);
      const ln = Number(lm.longitude);
      if (Number.isFinite(la) && Number.isFinite(ln)) {
        const n = String(lm.nome || "").trim();
        const e = String(lm.endereco || "").trim();
        const bits = [n, e].filter(Boolean);
        if (bits.length) return `${outPrefix}📍 ${bits.join(" • ")}`;
      }
    }
    const capLoc = txt && !isPlaceholderLocationText(txt) ? txt.slice(0, 60) : "";
    return `${outPrefix}📍 ${capLoc || "Localização"}`;
  }

  if (tipo === "poll" || tipo === "enquete") {
    const title = String(last?.reply_meta?.poll?.title || "").trim();
    const firstLine = txt.split("\n")[0].replace(/^📊\s*/, "").trim();
    return `${outPrefix}📊 ${title || firstLine || "Enquete"}`;
  }

  const isPlaceholder =
    !txt ||
    txt === "(mídia)" ||
    isPlaceholderGenericMessageText(txt) ||
    txt === "(imagem)" ||
    txt === "(áudio)" ||
    txt === "(vídeo)" ||
    txt === "(figurinha)" ||
    txt === "(arquivo)" ||
    isPlaceholderLocationText(txt);
  const cap = !isPlaceholder ? txt.slice(0, 60) : "";

  // Preferir preview por tipo (estilo WhatsApp)
  if (tipo === "audio") {
    const dur = formatDuracaoSegundos(audioDurationSec);
    return `${outPrefix}Áudio${dur ? ` • ${dur}` : ""}`;
  }
  if (tipo === "imagem") return `${outPrefix}Foto${cap ? `: ${cap}` : ""}`;
  if (tipo === "video") return `${outPrefix}Vídeo${cap ? `: ${cap}` : ""}`;
  if (tipo === "sticker") return `${outPrefix}Figurinha${cap ? `: ${cap}` : ""}`;
  if (tipo === "arquivo") {
    const n = String(last?.nome_arquivo || "").trim();
    return `${outPrefix}${n || "Documento"}`;
  }

  // Placeholder tipado sem tipo de mídia na linha: é o caso da foto/vídeo/documento que chega
  // sem o `link` do provedor — o backend grava '(imagem)' com tipo 'texto' (o tipo real só é
  // gravado junto com a URL). Sem esta tradução o card mostraria "(imagem)" cru, que é texto
  // interno nosso e não o que o cliente mandou.
  // Sem o emoji: a lista usa rótulos secos ("Foto", "Áudio", "Documento"), diferente da bolha.
  const rotuloPlaceholder = placeholderSnippetLabel(txt, tipo)?.replace(/^[^\p{L}]+/u, "");
  if (rotuloPlaceholder) return `${outPrefix}${rotuloPlaceholder}`;

  if (txt && !isPlaceholderGenericMessageText(txt)) return `${outPrefix}${txt}`;
  // Existe uma última mensagem, só não temos o texto/tipo dela — "Mensagem" (não "Sem mensagens").
  if (isPlaceholderGenericMessageText(txt)) return `${outPrefix}Mensagem`;
  return `${outPrefix}(sem texto)`;
}

function ChatTicks({ msg, isGroup }) {
  /*
   * A decisão é a MESMA da bolha da thread (`utils/messageTicks.js`). Antes era aqui, por
   * comparação de strings exatas, e divergia: `device` (o ACK cru que o banco guarda) não
   * casava com nada e virava tique único, enquanto a bolha já o lia como entregue. Era o
   * caso do print de 03/11/2026 — ✓✓ na conversa, ✓ no card, até dar F5.
   *
   * Só a marcação é local. Nada de regra de status neste ficheiro.
   */
  const st = resolveTickState(msg, { isGroup, out: true });
  if (!st) return null;
  if (st.isErr) return <span className="chat-ticks chat-ticks--err" title="Erro ao enviar">⚠</span>;
  if (st.isRead) return <span className="chat-ticks chat-ticks--read" title="Visualizada">✓✓</span>;
  if (st.isDelivered) return <span className="chat-ticks" title="Entregue">✓✓</span>;
  // Sem símbolo de relógio (pedido do usuário): use um ✓ suave enquanto "pending"
  if (st.isPending || st.isRetry) {
    return <span className="chat-ticks chat-ticks--pending" title={st.title || "Enviando"}>✓</span>;
  }
  return <span className="chat-ticks" title="Enviada">✓</span>;
}

function PreviewLine({ chat, audioDurationSec }) {
  const last = pickListaUltimaMensagem(chat) || getLastMessage(chat);
  if (!last) return <span className="chat-list-previewText">Sem mensagens</span>;

  const out = String(last?.direcao || "").toLowerCase() === "out";
  const isGroup = isGroupConversation(chat);
  const atendentePrefix = out && last?.enviado_por_usuario && last?.usuario_nome
    ? `${last.usuario_nome}: `
    : "";

  const txtRaw = last?.conteudo || last?.body || last?.texto || "";
  const txt = String(txtRaw || "").trim();

  const tipoRaw = String(last?.tipo || "").toLowerCase();
  const tipo =
    tipoRaw ||
    (isPlaceholderAudioText(txt) ? "audio" : "") ||
    (isPlaceholderImageText(txt) ? "imagem" : "") ||
    (isPlaceholderVideoText(txt) ? "video" : "") ||
    (isPlaceholderStickerText(txt) ? "sticker" : "") ||
    (isPlaceholderFileText(txt) ? "arquivo" : "") ||
    (isPlaceholderLocationText(txt) ? "location" : "") ||
    (isContactMessage(last) ? "contact" : "");

  const isPlaceholder =
    !txt ||
    txt === "(mídia)" ||
    isPlaceholderGenericMessageText(txt) ||
    isPlaceholderImageText(txt) ||
    isPlaceholderAudioText(txt) ||
    isPlaceholderVideoText(txt) ||
    isPlaceholderStickerText(txt) ||
    isPlaceholderFileText(txt) ||
    isPlaceholderLocationText(txt);

  const cap = !isPlaceholder ? txt.slice(0, 60) : "";

  if (tipo === "audio") {
    const dur = formatDuracaoSegundos(audioDurationSec);
    // Sem duração conhecida (ainda medindo, ou a medição falhou): "Áudio", não um "0:00"
    // que parece um áudio vazio.
    const durLabel = dur || "Áudio";
    return (
      <span className={`chat-list-previewLine ${out ? "is-out" : ""}`}>
        {out ? <ChatTicks msg={last} isGroup={isGroup} /> : null}
        <PreviewIcon type="audio" className={out ? "is-accent" : ""} />
        <span className={`chat-list-previewDur ${out ? "is-accent" : ""}`}>{atendentePrefix}{durLabel}</span>
      </span>
    );
  }

  if (tipo === "imagem") {
    return (
      <span className="chat-list-previewLine">
        {out ? <ChatTicks msg={last} isGroup={isGroup} /> : null}
        <PreviewIcon type="imagem" />
        <span className="chat-list-previewText">{atendentePrefix}{cap ? `Foto · ${cap}` : "Foto"}</span>
      </span>
    );
  }
  if (tipo === "video") {
    return (
      <span className="chat-list-previewLine">
        {out ? <ChatTicks msg={last} isGroup={isGroup} /> : null}
        <PreviewIcon type="video" />
        <span className="chat-list-previewText">{atendentePrefix}{cap ? `Vídeo · ${cap}` : "Vídeo"}</span>
      </span>
    );
  }
  if (tipo === "sticker") {
    return (
      <span className="chat-list-previewLine">
        {out ? <ChatTicks msg={last} isGroup={isGroup} /> : null}
        <PreviewIcon type="sticker" />
        <span className="chat-list-previewText">{atendentePrefix}{cap ? `Figurinha · ${cap}` : "Figurinha"}</span>
      </span>
    );
  }
  if (tipo === "arquivo") {
    const n = String(last?.nome_arquivo || "").trim();
    return (
      <span className="chat-list-previewLine">
        {out ? <ChatTicks msg={last} isGroup={isGroup} /> : null}
        <PreviewIcon type="arquivo" />
        <span className="chat-list-previewText">{atendentePrefix}{n || "Documento"}</span>
      </span>
    );
  }

  if (tipo === "location") {
    const lm = last?.location_meta;
    let line = cap;
    if (lm && typeof lm === "object") {
      const la = Number(lm.latitude);
      const ln = Number(lm.longitude);
      if (Number.isFinite(la) && Number.isFinite(ln)) {
        const n = String(lm.nome || "").trim();
        const e = String(lm.endereco || "").trim();
        const bits = [n, e].filter(Boolean);
        if (bits.length) line = bits.join(" · ");
        else if (txt && !isPlaceholderLocationText(txt)) line = txt.slice(0, 60);
        else line = "Localização";
      }
    } else if (!line || isPlaceholderLocationText(txt)) {
      line = txt && !isPlaceholderLocationText(txt) ? txt.slice(0, 60) : "Localização";
    }
    return (
      <span className={`chat-list-previewLine ${out ? "is-out" : ""}`}>
        {out ? <ChatTicks msg={last} isGroup={isGroup} /> : null}
        <PreviewIcon type="location" className={out ? "is-accent" : ""} />
        <span className="chat-list-previewText">{atendentePrefix}{line}</span>
      </span>
    );
  }

  if (tipo === "poll" || tipo === "enquete") {
    const title = String(last?.reply_meta?.poll?.title || "").trim();
    const firstLine = String(txt || "")
      .split("\n")[0]
      .replace(/^📊\s*/, "")
      .trim();
    const line = title || firstLine || "Enquete";
    return (
      <span className={`chat-list-previewLine ${out ? "is-out" : ""}`}>
        {out ? <ChatTicks msg={last} isGroup={isGroup} /> : null}
        <ChartBar className={`chat-preview-ico ${out ? "is-accent" : ""}`} size={14} strokeWidth={2} aria-hidden="true" />
        <span className="chat-list-previewText">{atendentePrefix}{line}</span>
      </span>
    );
  }

  if (tipo === "contact") {
    const meta = last?.contact_meta;
    const parsed = parseVCardMeta(txt) || {};
    const nomeReal = (meta?.nome && String(meta.nome).trim()) || String(parsed.nome || "").trim();
    const nome = nomeReal || "Contato";
    const telefone = meta?.telefone || parsed.telefone;
    // Mesma regra do avatar do card: foto de terceiro vai pelo proxy da API.
    const fotoPerfil = meta?.foto_perfil && String(meta.foto_perfil).trim().startsWith("http")
      ? getAvatarImageSrc(String(meta.foto_perfil).trim()) || null
      : null;
    /* Só letras (A3-06): um contato salvo como "(11) 98765-4321" dava "(9" na mini-foto. Sem
       letra (ou sem nome) desenha o boneco, igual ao avatar do card. */
    const iniciais = avatarInitials(nomeReal);

    return (
      <span className="chat-list-previewLine chat-list-previewLine--contact">
        {out ? <ChatTicks msg={last} isGroup={isGroup} /> : null}
        <PreviewIcon type="contact" className={out ? "is-accent" : ""} />
        <span className="chat-list-previewContact">
          {fotoPerfil ? (
            <img
              src={fotoPerfil}
              alt=""
              className="chat-list-previewContactAvatar"
              referrerPolicy="no-referrer"
              loading="lazy"
            />
          ) : (
            <span className="chat-list-previewContactInitials" aria-hidden="true">
              {iniciais || <IconePessoaAvatar size={13} />}
            </span>
          )}
          <span className="chat-list-previewContactText" title={telefone ? formatPhonePreview(telefone) : nome}>
            {atendentePrefix}{nome}
          </span>
        </span>
      </span>
    );
  }

  return (
    <span className="chat-list-previewLine">
      {out ? <ChatTicks msg={last} isGroup={isGroup} /> : null}
      <span className="chat-list-previewText">{isPlaceholderGenericMessageText(txt) ? "Mensagem" : `${atendentePrefix}${txt || "Sem mensagens"}`}</span>
    </span>
  );
}

/** Remove etiquetas duplicadas antes de exibir. A mesma etiqueta pode chegar por duas fontes
 *  (etiqueta da conversa + etiqueta do cliente) ou como linhas repetidas, às vezes com id
 *  diferente mas o mesmo nome — visualmente é a mesma e a escola reclamava de "aparecer duas".
 *  Chave pelo nome normalizado (etiqueta igual = duplicada mesmo com id diferente); cai para o
 *  id quando não houver nome. Mantém a primeira ocorrência (preserva ordem/cor). */
function dedupeTags(tags) {
  if (!Array.isArray(tags) || tags.length <= 1) return Array.isArray(tags) ? tags : [];
  const seen = new Set();
  const out = [];
  for (const t of tags) {
    if (!t) continue;
    const nome = String(t.nome ?? "").trim().toLowerCase();
    const key = nome ? `n:${nome}` : t.id != null ? `i:${String(t.id)}` : "";
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(t);
  }
  return out;
}

/** Tag criada pelo sistema para sinalizar que a conversa deve voltar ao fluxo pai.
 * Aceita as duas grafias já usadas no produto para não depender do texto exato salvo. */
function isReturnToParentSystemTag(tag) {
  const nome = String(tag?.nome ?? "")
    .trim()
    .toLocaleLowerCase("pt-BR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
  return nome === "retornar ao pai" || nome === "retornar para o pai";
}

/**
 * Texto legível sobre a cor da tag: escuro em cor clara (amarelo, verde-claro), branco no resto.
 * Aceita #rgb/#rrggbb e rgb(); cor que não dá para ler cai no branco de sempre.
 */
function tagTextColor(cor) {
  const s = String(cor || "").trim();
  let r, g, b;
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, "$&$&") : hex[1];
    r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
  } else {
    const m = s.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
    if (!m) return "#fff";
    [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  }
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  // Ponto onde o contraste com branco e com #111b21 se igualam (~0.18).
  return L > 0.18 ? "#111b21" : "#fff";
}

function TagMini({ tag }) {
  if (!tag) return null;
  const cor = String(tag?.cor || "").trim();
  const isSystemReturn = isReturnToParentSystemTag(tag);
  return (
    <span
      className={`chat-list-tag-mini${cor && !isSystemReturn ? " chat-list-tag-mini--colored" : ""}${isSystemReturn ? " chat-list-tag-mini--system-return" : ""}`}
      title={isSystemReturn ? `${tag?.nome} · Tag do sistema` : tag?.nome}
      /* Variáveis, não `background` inline: o `.chat-list-tag-mini` base usa `!important`, que
         vence estilo inline — a tag ficava transparente com texto branco (18/11/2026). */
      style={cor && !isSystemReturn ? { "--tag-cor": cor, "--tag-texto": tagTextColor(cor) } : undefined}
    >
      {isSystemReturn ? (
        <span className="chat-list-tag-system-icon" aria-hidden="true">
          <svg viewBox="0 0 16 16" focusable="false">
            <path d="M6.7 3.2 3 6.8l3.7 3.6M3.4 6.8h5.1c2.8 0 4.5 1.5 4.5 4v2" />
          </svg>
        </span>
      ) : null}
      <span className={isSystemReturn ? "chat-list-tag-system-text" : undefined}>{tag?.nome}</span>
    </span>
  );
}

/** Cor da etiqueta do WhatsApp (nome CSS válido vindo do Whapi); fallback neutro. */
function waLabelColor(color) {
  const c = String(color || "").trim();
  return c || "lightskyblue";
}

/** Chip premium de etiqueta do WhatsApp Business no card — cor viva + brilho sutil. */
function WhatsappLabelMini({ label }) {
  if (!label) return null;
  const cor = waLabelColor(label.color);
  return (
    <span
      className="chat-list-wa-label"
      title={label.name}
      style={{ "--wa-label-color": cor }}
    >
      <span className="chat-list-wa-label-dot" aria-hidden="true" />
      <span className="chat-list-wa-label-text">{label.name}</span>
    </span>
  );
}

function isReabertaPorFaltaInteracao(chat) {
  return chat?.reaberta_por_falta_interacao === true || Boolean(chat?.reaberta_falta_interacao_em);
}

function ReabertaFaltaInteracaoBadge({ sub = false }) {
  return (
    <span
      className={
        "chat-list-status-tech chat-list-status-tech--reaberta-falta zap-badge-reaberta-falta" +
        (sub ? " chat-list-status-tech--reaberta-falta-sub" : "")
      }
      title="Reaberta automaticamente por falta de interação do atendente (gestor notificado)"
    >
      <span className="chat-list-status-tech-reaberta-dot zap-dot" aria-hidden="true" />
      <span className="chat-list-status-tech-reaberta-label">Reaberta por falta de interação do atendente</span>
    </span>
  );
}

function IconeGrupoAvatar() {
  /*
   * Era o emoji "👥": renderizado pela fonte de emoji do sistema, a cores,
   * dentro de um círculo de cor sólida — a única marca da lista que não vinha
   * do mesmo traço dos outros ícones, e com desenho diferente em cada SO.
   * Desenhado aqui no mesmo peso dos ícones do cabeçalho (1.7).
   */
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="9" cy="8" r="3" />
      <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
      <path d="M16 5.6a3 3 0 0 1 0 5.8" />
      <path d="M17.5 14.3A5.5 5.5 0 0 1 20.5 19" />
    </svg>
  );
}

function IconePessoaAvatar({ size = 22 }) {
  /*
   * Contato sem nome (só o número): boneco genérico, como o avatar padrão do WhatsApp.
   * Antes era "#" — e as "iniciais" de um telefone formatado davam "(1". Mesmo traço
   * do ícone de grupo acima.
   */
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={size < 16 ? 2.1 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="8" r="3.6" />
      <path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" />
    </svg>
  );
}

function getAvatarColor(seed = "") {
  const s = String(seed);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  /*
   * OKLCH, não HSL. Em HSL a claridade não é perceptual: com os mesmos
   * `62% 42%`, o amarelo saía quase luminoso e o azul quase preto — medido,
   * o branco das iniciais ia de 2.36:1 (reprova) a 10.38:1 conforme o nome do
   * contacto, e a coluna de avatares andava aos saltos de peso.
   * Em OKLCH a claridade é perceptual: `52% 0.12` dá 4.95:1 no pior ângulo
   * (passa AA) com uma amplitude de 0.97 em toda a volta — a mesma presença
   * para todos os contactos, mantendo um matiz próprio para cada um.
   * O fallback para browsers sem OKLCH está em `chatList.flat.css`
   * (`.chat-list-avatar`): sem ele as iniciais brancas ficariam sobre nada.
   */
  return `oklch(52% 0.12 ${hue})`;
}

/* =====================================================
   UI HELPERS (somente visual)
===================================================== */

function Icon({ children, size = 16 }) {
  return (
    <span
      className="chat-list-icon"
      style={{ width: size, height: size, minWidth: size, minHeight: size }}
      aria-hidden
    >
      {children}
    </span>
  );
}

function HeaderButton({ title, onClick, children, innerRef, disabled }) {
  return (
    <button
      ref={innerRef}
      onClick={onClick}
      className="chat-list-header-btn"
      title={title}
      type="button"
      disabled={disabled}
    >
      {children}
    </button>
  );
}

function Chip({ active, onClick, children, variant = "default", className = "" }) {
  return (
    <button
      type="button"
      className={`chat-list-chip${variant === "primary" ? " chat-list-chip--primary" : ""}${
        active ? " is-active" : ""
      } ${className}`.trim()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function AwaitClienteBadge({ title, auto = false, prazoAte = null, nivel = null, minuteTick }) {
  const nowMs =
    typeof minuteTick === "number" && Number.isFinite(minuteTick) ? minuteTick : Date.now();
  const prazo = prazoAte ? formatarPrazoCompacto(prazoAte, nowMs) : null;
  const nivelNorm = String(nivel || "").trim().toLowerCase();
  // Há alarme quando temos prazo (coluna/socket) OU um nível vindo da etiqueta
  // automática que já chega na lista (fallback robusto no F5).
  const hasAlarm =
    !!prazo || nivelNorm === "aguardando" || nivelNorm === "atrasado" || nivelNorm === "sem_resposta";
  const overdue = prazo ? prazo.overdue : nivelNorm === "atrasado" || nivelNorm === "sem_resposta";
  const semResposta = nivelNorm === "sem_resposta";

  // Rótulo por estado do alarme; sem alarme mantém o texto clássico.
  const label = !hasAlarm
    ? "Aguardando cliente"
    : semResposta
      ? "Sem resposta"
      : overdue
        ? "Cliente atrasado"
        : "Aguardando cliente";

  const modClass = hasAlarm
    ? semResposta
      ? " chat-list-status-tech--await-alarm chat-list-status-tech--await-alarm-overdue chat-list-status-tech--await-alarm-critical"
      : overdue
        ? " chat-list-status-tech--await-alarm chat-list-status-tech--await-alarm-overdue"
        : " chat-list-status-tech--await-alarm"
    : "";

  const hint = prazo
    ? overdue
      ? `${label} — prazo vencido há ${prazo.compact}`
      : `Aguardando cliente — faltam ${prazo.compact}`
    : hasAlarm
      ? label
      : title;

  return (
    <span
      className={
        "chat-list-status-tech chat-list-status-tech--await-client zap-badge-aguardando-cliente" +
        (auto ? " chat-list-status-tech--await-client-auto" : "") +
        modClass
      }
      title={hint}
    >
      <span className="chat-list-status-tech-await-client-badge-icon zap-dot" aria-hidden="true">
        {overdue ? "▲" : "◈"}
      </span>
      <span className="chat-list-status-tech-await-client-label">{label}</span>
      {prazo ? (
        <>
          <span className="chat-list-status-tech-await-sep" aria-hidden="true" />
          <span className="chat-list-status-tech-await-time">{prazo.compact}</span>
        </>
      ) : null}
    </span>
  );
}

function PagamentoPendenteBadge({ prazoAte, prazoOrigem, minuteTick, sub = false }) {
  const nowMs =
    typeof minuteTick === "number" && Number.isFinite(minuteTick) ? minuteTick : Date.now();
  const prazoCompacto = formatPrazoPagamentoCompacto(prazoAte, prazoOrigem, nowMs);
  const prazoData = formatPrazoPagamentoTooltip(prazoAte);
  const prazoHint = prazoData
    ? `Cobrança enviada — prazo até ${prazoData}${prazoCompacto ? ` (${prazoCompacto})` : ""}`
    : "Cobrança enviada — aguardando pagamento";
  return (
    <span
      className={
        "chat-list-status-tech chat-list-status-tech--pagamento-pendente zap-badge-pagamento-pendente" +
        (sub ? " chat-list-status-tech--pagamento-pendente-sub" : "")
      }
      title={prazoHint}
    >
      <span className="chat-list-status-tech-pagamento-dot zap-dot" aria-hidden="true" />
      <span className="chat-list-status-tech-pagamento-label">Pagamento pendente</span>
      {prazoCompacto ? (
        <>
          <span className="chat-list-status-tech-prazo-sep" aria-hidden="true" />
          <span className="chat-list-status-tech-prazo-valor">{prazoCompacto}</span>
        </>
      ) : null}
    </span>
  );
}

function EmAtrasoBadge({ sub = false }) {
  return (
    <span
      className={
        "chat-list-status-tech chat-list-status-tech--em-atraso zap-badge-em-atraso" +
        (sub ? " chat-list-status-tech--em-atraso-sub" : "")
      }
      title="Prazo de pagamento vencido — necessária nova cobrança"
    >
      <span className="chat-list-status-tech-atraso-dot zap-dot" aria-hidden="true" />
      <span className="chat-list-status-tech-atraso-label">Em atraso</span>
    </span>
  );
}

function AguardandoFuncionarioPill({ esperaMinutosAnchorIso = "", minuteTick, title }) {
  const hint =
    title ||
    "Pagamento pendente — última mensagem do cliente; equipe deve responder";
  return (
    <span className="chat-list-status-tech chat-list-status-tech--staff" title={hint}>
      <span className="chat-list-status-tech-staff-main zap-badge-aguardando-funcionario">
        <span className="chat-list-status-tech-staff-label">Aguardando atendente</span>
      </span>
      {String(esperaMinutosAnchorIso || "").trim() ? (
        <EsperaMinutosInline
          anchorIso={String(esperaMinutosAnchorIso).trim()}
          className="chat-list-time-espera-min--staff-pill"
          format="hud"
          minuteTick={minuteTick}
        />
      ) : null}
    </span>
  );
}

/** Etiqueta principal em cobrança conforme última mensagem (in → atendente, out → cliente). */
function CobrancaPrimaryPorUltimaMensagem({
  chat,
  aguardandoFuncionario,
  esperaMinutosAnchorIso,
  minuteTick,
}) {
  if (chat?.atendente_id == null) return null;
  const lastDir = getLastDirection(chat);
  const unread = Number(chat?.unread_count ?? chat?.unread ?? 0);
  const hintNovaMsg =
    !lastDir && (Boolean(chat?.tem_novas_mensagens_em_atendimento) || unread > 0);
  const atendentePorUltimo = lastDir === "out";
  const clientePorUltimo = lastDir === "in" || hintNovaMsg;

  if (atendentePorUltimo) {
    return (
      <AwaitClienteBadge title="Cobrança enviada — aguardando resposta do cliente" auto />
    );
  }
  if (clientePorUltimo || Boolean(aguardandoFuncionario)) {
    return (
      <AguardandoFuncionarioPill
        esperaMinutosAnchorIso={esperaMinutosAnchorIso}
        minuteTick={minuteTick}
      />
    );
  }
  return (
    <AwaitClienteBadge title="Cobrança enviada — aguardando resposta do cliente" auto />
  );
}

/** Pilha: aguardando cliente/atendente + pagamento pendente ou em atraso. */
function CobrancaFinanceiroStatusStack({
  chat,
  statusKey,
  aguardandoFuncionario,
  esperaMinutosAnchorIso,
  minuteTick,
}) {
  const s = String(statusKey || "").toLowerCase().trim();
  const primary = (
    <CobrancaPrimaryPorUltimaMensagem
      chat={chat}
      aguardandoFuncionario={aguardandoFuncionario}
      esperaMinutosAnchorIso={esperaMinutosAnchorIso}
      minuteTick={minuteTick}
    />
  );
  const financeSub =
    s === "em_atraso" ? (
      <EmAtrasoBadge sub />
    ) : (
      <PagamentoPendenteBadge
        sub
        prazoAte={chat?.pagamento_prazo_ate}
        prazoOrigem={chat?.pagamento_prazo_origem}
        minuteTick={minuteTick}
      />
    );

  return (
    <span className="chat-list-statusRow chat-list-statusRow--pagamento-sub chat-list-statusRow--cobranca-dupla">
      {primary ? <span className="chat-list-statusRow-primary">{primary}</span> : null}
      <span className="chat-list-statusRow-sub">{financeSub}</span>
    </span>
  );
}

function PagamentoConcluidoBadge({ sub = false }) {
  return (
    <span
      className={
        "chat-list-status-tech chat-list-status-tech--pagamento-concluido zap-badge-pagamento-concluido" +
        (sub ? " chat-list-status-tech--pagamento-concluido-sub" : "")
      }
      title="Pagamento confirmado neste atendimento"
    >
      <span className="chat-list-status-tech-pagamento-ok-label">Pagamento concluído</span>
    </span>
  );
}

function StatusPill({
  status,
  exibirBadgeAberta,
  chat,
  aguardandoFuncionario,
  esperaMinutosAnchorIso = "",
  minuteTick,
}) {
  const s = String(status || "").toLowerCase().trim().replace(/\s+/g, "_");
  const map = {
    em_atendimento: {
      label: "Em atendimento",
      cls: "chat-list-status in chat-list-status--hud-in",
      prefix: "▹",
      prefixClass: "chat-list-status-hud-prefix--session",
    },
    fechada: {
      label: "Finalizada",
      cls: "chat-list-status closed chat-list-status--hud-closed",
      prefix: "✓",
      prefixClass: "chat-list-status-hud-prefix--check",
    },
    mensagem_disparada: {
      label: "Mensagem disparada",
      cls: "chat-list-status dispatched chat-list-status--hud-dispatched",
      prefix: "↯",
      prefixClass: "chat-list-status-hud-prefix--dispatch",
    },
  };
  const it = map[s];
  const ausenciaFechada =
    s === "fechada" &&
    (String(chat?.finalizacao_motivo) === "ausencia_cliente" || chat?.finalizada_automaticamente === true);
  const aguardandoClienteAutomatico =
    s === "em_atendimento" &&
    chat?.atendente_id != null &&
    chat?.aguardando_cliente_desde != null &&
    !isAguardandoClienteManual(chat);
  const aguardandoFuncionarioVisivel =
    Boolean(aguardandoFuncionario) &&
    (s === "em_atendimento" || s === "pagamento_pendente" || s === "em_atraso") &&
    !aguardandoClienteAutomatico;
  const pagamentoConcluidoVisivel = exibirBadgePagamentoConcluido(chat);
  /** Sem “Em atendimento” quando já há etiqueta de aguardando cliente ou atendente — libera espaço ao nome. */
  const suprimirPilulaEmAtendimento =
    s === "em_atendimento" && (aguardandoClienteAutomatico || aguardandoFuncionarioVisivel);
  const reabertoHint =
    typeof chat?.ui_hint_reaberto_ausencia_cliente === "number" &&
    Date.now() - chat.ui_hint_reaberto_ausencia_cliente < 120000;
  const reabertaFaltaInteracao = isReabertaPorFaltaInteracao(chat);

  // A conversa da campanha permanece "aberta" no backend para preservar o
  // roteamento. Enquanto ainda não houve resposta, porém, o card deve comunicar
  // o que realmente aconteceu: o disparo foi enviado e aguarda o cliente.
  if (chat?.aguardando_resposta_campanha === true) {
    return (
      <span className="chat-list-statusRow">
        <span
          className="chat-list-status dispatched chat-list-status--hud-dispatched"
          title="Disparo enviado — aguardando resposta do cliente"
        >
          <span
            className="chat-list-status-hud-prefix chat-list-status-hud-prefix--dispatch"
            aria-hidden
          >
            ↯
          </span>
          <span className="chat-list-status-hud-text">Disparo enviado</span>
        </span>
      </span>
    );
  }

  if (chat?.atendimento_modo_simples && !isGroupConversation(chat)) {
    const ag = resolveModoSimplesAguardandoEffective(chat);
    if (ag === 'atendente' || ag === 'cliente') {
      const aguardandoAtendente = ag === 'atendente';
      return (
        <span className="chat-list-statusRow chat-list-statusRow--await-solo">
          {aguardandoAtendente ? (
            <span
              className="chat-list-status-tech chat-list-status-tech--staff"
              title="Última mensagem do cliente — equipe deve responder"
            >
              <span className="chat-list-status-tech-staff-main zap-badge-aguardando-funcionario">
                <span className="chat-list-status-tech-staff-label">Aguardando atendente</span>
              </span>
            </span>
          ) : (
            <AwaitClienteBadge title="Aguardando resposta do cliente (modo simples)" auto />
          )}
        </span>
      );
    }
    return null;
  }

  if (chat?.atendimento_modo_simples && isGroupConversation(chat)) {
    return null;
  }

  if (ausenciaFechada && !chat?.atendimento_modo_simples) {
    return (
      <span className="chat-list-statusRow">
        <span
          className="chat-list-status closed chat-list-status--hud-closed chat-list-status--hud-closed-muted chat-list-status--muted"
          title="Encerrada automaticamente por ausência do cliente"
        >
          <span className="chat-list-status-hud-prefix chat-list-status-hud-prefix--check" aria-hidden>
            ✓
          </span>
          <span className="chat-list-status-hud-text">Finalizado por ausência</span>
        </span>
      </span>
    );
  }

  if (s === "pagamento_pendente" || s === "em_atraso") {
    return (
      <CobrancaFinanceiroStatusStack
        chat={chat}
        statusKey={s}
        aguardandoFuncionario={aguardandoFuncionario}
        esperaMinutosAnchorIso={esperaMinutosAnchorIso}
        minuteTick={minuteTick}
      />
    );
  }

  if (s === "aguardando_cliente") {
    const pagamentoSubAguardando = pagamentoConcluidoVisivel ? (
      <span className="chat-list-statusRow-sub">
        <PagamentoConcluidoBadge sub />
      </span>
    ) : null;
    const primaryAguardando = (
      <>
        <AwaitClienteBadge
          title="Aguardando cliente (marcado manualmente)"
          auto={false}
          prazoAte={chat?.aguardando_cliente_prazo_ate}
          nivel={chat?.aguardando_cliente_nivel || nivelFromAutoTags(chat?.tags)}
          minuteTick={minuteTick}
        />
        {reabertoHint ? (
          <span className="chat-list-status-note" title="Cliente voltou a enviar mensagem após encerramento por ausência">
            Reaberto pelo cliente
          </span>
        ) : null}
      </>
    );
    if (pagamentoSubAguardando) {
      return (
        <span className="chat-list-statusRow chat-list-statusRow--await-solo chat-list-statusRow--pagamento-sub">
          <span className="chat-list-statusRow-primary">{primaryAguardando}</span>
          {pagamentoSubAguardando}
        </span>
      );
    }
    return <span className="chat-list-statusRow">{primaryAguardando}</span>;
  }

  if (it) {
    const rowClass =
      "chat-list-statusRow" +
      (suprimirPilulaEmAtendimento ? " chat-list-statusRow--await-solo" : "") +
      (pagamentoConcluidoVisivel ? " chat-list-statusRow--pagamento-sub" : "");
    const mostrarPilulaPrincipal = !(s === "em_atendimento" && suprimirPilulaEmAtendimento);
    const primary = (
      <>
        {mostrarPilulaPrincipal ? (
          <span
            className={`${it.cls}${s === "em_atendimento" ? " zap-badge-em-atendimento" : ""}`.trim()}
            title={it.label}
          >
            <span
              className={`chat-list-status-hud-prefix ${it.prefixClass}${s === "em_atendimento" ? " zap-dot" : ""}`.trim()}
              aria-hidden
            >
              {it.prefix}
            </span>
            <span className="chat-list-status-hud-text">{it.label}</span>
          </span>
        ) : null}
        {reabertoHint ? (
          <span className="chat-list-status-note" title="Cliente voltou a enviar mensagem após encerramento por ausência">
            Reaberto pelo cliente
          </span>
        ) : null}
        {aguardandoClienteAutomatico ? (
          <AwaitClienteBadge title="Aguardando resposta do cliente (detecção automática — em atendimento)" auto />
        ) : null}
        {aguardandoFuncionarioVisivel ? (
          <span
            className="chat-list-status-tech chat-list-status-tech--staff"
            title="Última mensagem do cliente — equipe deve responder"
          >
            <span className="chat-list-status-tech-staff-main zap-badge-aguardando-funcionario">
              <span className="chat-list-status-tech-staff-label">Aguardando atendente</span>
            </span>
            {String(esperaMinutosAnchorIso || "").trim() ? (
              <EsperaMinutosInline
                anchorIso={String(esperaMinutosAnchorIso).trim()}
                className="chat-list-time-espera-min--staff-pill"
                format="hud"
                minuteTick={minuteTick}
              />
            ) : null}
          </span>
        ) : null}
      </>
    );
    return (
      <span className={rowClass}>
        {pagamentoConcluidoVisivel ? (
          <>
            <span className="chat-list-statusRow-primary">{primary}</span>
            <span className="chat-list-statusRow-sub">
              <PagamentoConcluidoBadge sub />
            </span>
          </>
        ) : (
          primary
        )}
      </span>
    );
  }
  // Aberta ou vazio: usar exibir_badge_aberta para decidir se mostra "Aberta"
  if (
    !chat?.atendimento_modo_simples &&
    exibirBadgeAberta === true &&
    !resolveModoSimplesAguardandoEffective(chat)
  ) {
    return (
      <span className={`chat-list-statusRow${reabertaFaltaInteracao ? " chat-list-statusRow--reaberta-falta" : ""}`}>
        <span className="chat-list-statusRow-primary">
          <span className="chat-list-status open chat-list-status--hud-open" title="Aberta">
            <span className="chat-list-status-hud-prefix chat-list-status-hud-prefix--aberta" aria-hidden>
              ▶
            </span>
            <span className="chat-list-status-hud-text">Aberta</span>
          </span>
        </span>
        {reabertaFaltaInteracao ? (
          <span className="chat-list-statusRow-sub">
            <ReabertaFaltaInteracaoBadge sub />
          </span>
        ) : null}
        {reabertoHint ? (
          <span className="chat-list-status-note" title="Cliente voltou a enviar mensagem após encerramento por ausência">
            Reaberto pelo cliente
          </span>
        ) : null}
      </span>
    );
  }
  return null;
}

function ChatRow({
  chat,
  active,
  onSelect,
  onOpenClienteSemConversa,
  currentUserId,
  currentUserName = "",
  isMenuOpen,
  onToggleMenu,
  pendentesFuncionarioSet = EMPTY_PENDENTES_SET,
  minuteTick,
  showWhatsappInstanceUi = false,
  showResponsavelAtendimento = false,
}) {
  const exibirAtendentesNoCard = useEmpresaStore((s) => s.empresa?.exibir_atendentes_no_card === true);
  // Badge "atendente responsável" é exclusivo da visão admin (perfil admin/administrador).
  const isAdminViewer = useAuthStore((s) => {
    const r = String(s.user?.role || s.user?.perfil || "").toLowerCase();
    return r === "admin" || r === "administrador";
  });
  const avatarLockRef = useRef({ identity: null, url: null });
  const id = chat?.id;
  const clienteId = chat?.cliente_id;
  const semConversa = Boolean(chat?.sem_conversa && chat?.cliente_id);
  const atendimentoRowClass = atendimentoRowVisualClass(
    chat,
    pendentesFuncionarioSet,
    semConversa,
    currentUserId
  );
  const atendimentoTechClass = isEmAtendimentoUltimaDoCliente(chat) ? "chat-list-row--atendimento-tech" : "";
  const esperaMinutosAnchor = useMemo(
    () => getEsperaMinutosAnchorIso(chat, pendentesFuncionarioSet),
    [chat, pendentesFuncionarioSet]
  );
  const statusEff = getStatusAtendimentoEffective(chat);
  const aguardandoClienteAutomaticoRow =
    statusEff === "em_atendimento" &&
    chat?.atendente_id != null &&
    chat?.aguardando_cliente_desde != null &&
    !isAguardandoClienteManual(chat);
  const cobrancaFinanceiraRow =
    statusEff === "pagamento_pendente" || statusEff === "em_atraso";
  const aguardandoFuncionarioVisivelRow =
    !chat?.atendimento_modo_simples &&
    isConversaAguardandoFuncionario(chat, pendentesFuncionarioSet) &&
    (statusEff === "em_atendimento" ||
      cobrancaFinanceiraRow) &&
    !aguardandoClienteAutomaticoRow;
  const aguardandoClienteCobrancaRow = isConversaAguardandoClienteEmCobranca(chat);
  const modoSimplesAg = chat?.atendimento_modo_simples
    ? resolveModoSimplesAguardandoEffective(chat)
    : "";
  /*
   * Modo simples (pele WhatsApp): os minutos ficam SEMPRE ao lado do relógio.
   * Dentro da badge eles empurravam nome e prévia para fora da linha na coluna
   * estreita do desktop — a badge fica só com o rótulo.
   */
  const mostrarEsperaMinutosAoLadoDoRelogio =
    Boolean(esperaMinutosAnchor) && !aguardandoFuncionarioVisivelRow;
  // Borda esquerda acompanha a badge (modo simples inclusive — antes só cliente ganhava cor).
  const staffPremiumRowClass =
    aguardandoFuncionarioVisivelRow || modoSimplesAg === "atendente"
      ? " chat-list-row--await-staff-premium"
      : "";
  const reabertaFaltaRowClass = isReabertaPorFaltaInteracao(chat) ? " chat-list-row--reaberta-falta-card" : "";
  const somenteAbertaRowClass =
    !chat?.atendimento_modo_simples &&
    !semConversa &&
    !isGroupConversation(chat) &&
    chat?.exibir_badge_aberta === true &&
    !isReabertaPorFaltaInteracao(chat) &&
    !aguardandoFuncionarioVisivelRow &&
    modoSimplesAg !== "atendente" &&
    !aguardandoClienteAutomaticoRow &&
    modoSimplesAg !== "cliente" &&
    statusEff !== "aguardando_cliente" &&
    !cobrancaFinanceiraRow &&
    statusEff !== "fechada" &&
    statusEff !== "mensagem_disparada"
      ? " chat-list-row--somente-aberta-card"
      : "";
  const awaitClientCardClass =
    !aguardandoFuncionarioVisivelRow &&
    modoSimplesAg !== "atendente" &&
    (aguardandoClienteAutomaticoRow ||
      statusEff === "aguardando_cliente" ||
      aguardandoClienteCobrancaRow ||
      modoSimplesAg === "cliente")
      ? " chat-list-row--await-client-card"
      : "";
  const contact = getContactDisplay(chat);
  const { displayName, phone, isGroup } = contact;
  const encontradoPor = !isGroup ? String(chat?.encontrado_por || "").trim() : "";
  // Trava a foto pela pessoa (conversa + cliente + telefone). Trocar de cliente no mesmo id solta a URL antiga.
  const avatarIdentity = contactIdentitySignature(chat);
  avatarLockRef.current = lockCardAvatarUrl(avatarLockRef.current, avatarIdentity, contact.avatarUrl);
  const avatarUrl = avatarLockRef.current.url;
  const empresa = String(chat?.cliente?.empresa ?? chat?.cliente_empresa ?? chat?.empresa ?? "").trim();
  const hasName = displayName !== phone;
  const last = pickListaUltimaMensagem(chat) || getLastMessage(chat);
  const lastTxt = String(last?.conteudo || last?.body || last?.texto || "").trim();
  const lastTipoRaw = !semConversa ? String(last?.tipo || "").toLowerCase() : "";
  const lastTipoResolved =
    lastTipoRaw ||
    (isPlaceholderAudioText(lastTxt) ? "audio" : "") ||
    (isPlaceholderImageText(lastTxt) ? "imagem" : "") ||
    (isPlaceholderVideoText(lastTxt) ? "video" : "") ||
    (isPlaceholderStickerText(lastTxt) ? "sticker" : "") ||
    (isPlaceholderFileText(lastTxt) ? "arquivo" : "");
  const ts = last?.criado_em || chat?.criado_em;
  const hora = formatHora(ts);
  const audioUrl =
    !semConversa && lastTipoResolved === "audio" && (last?.url || last?.url_absoluta)
      ? (last?.url_absoluta || getMediaUrl(String(last.url)))
      : "";
  /*
   * Duração que já vem na mensagem (mesmos campos da thread) ganha de medir o arquivo:
   * não depende de rede e está certa na primeira pintura. Só sem ela é que se baixa o
   * metadado do áudio; enquanto isso — ou se falhar — o card mostra só "Áudio", nunca "0:00".
   */
  const knownAudioSec =
    !semConversa && lastTipoResolved === "audio" ? resolveListaAudioDurationSec(last) : null;
  const [audioSec, setAudioSec] = useState(() => (audioUrl && audioDurationCache.has(audioUrl) ? audioDurationCache.get(audioUrl) : null));

  const lastTipo = lastTipoResolved;
  // thumb removido no chatlist para ficar igual WhatsApp (sem cortes / mais alinhado)

  useEffect(() => {
    let cancelled = false;
    if (!audioUrl || knownAudioSec != null) {
      setAudioSec(null);
      return;
    }
    const cached = audioDurationCache.get(audioUrl);
    if (cached != null) {
      setAudioSec(cached);
      return;
    }
    // URL nova sem cache: não herdar a duração do áudio anterior enquanto mede.
    setAudioSec(null);
    enqueueAudioDuration(audioUrl).then((sec) => {
      if (cancelled) return;
      if (sec != null) setAudioSec(sec);
    });
    return () => {
      cancelled = true;
    };
  }, [audioUrl, knownAudioSec]);

  const audioDisplaySec = knownAudioSec ?? audioSec;
  const previewTitle = semConversa ? "Sem mensagens" : getPreview(chat, { audioDurationSec: audioDisplaySec });
  const previewNode = semConversa ? <span className="chat-list-previewText">Sem mensagens</span> : <PreviewLine chat={chat} audioDurationSec={audioDisplaySec} />;
  const unread = Number(chat?.unread_count ?? chat?.unread ?? 0);
  // Etiquetas automáticas de "Aguardar cliente" não entram no card: o selo premium
  // «Aguardando cliente / Cliente atrasado» já comunica o estado (sem duplicar).
  const tagsUnicas = useMemo(
    () => {
      const visibleTags = dedupeTags(chat?.tags).filter((t) => !isAutoTagAguardandoCliente(t));
      // A tag operacional não pode ficar escondida no “+N”: ela vem antes das tags comuns.
      return visibleTags.sort(
        (a, b) => Number(isReturnToParentSystemTag(b)) - Number(isReturnToParentSystemTag(a))
      );
    },
    [chat?.tags]
  );
  const waLabelsRaw = useWhatsappLabelsStore(useMemo(() => selectConversationLabels(id), [id]));
  const waLabels = !isGroup && Array.isArray(waLabelsRaw) ? waLabelsRaw : EMPTY_WA_LABELS;
  const rp = rowPrefs(chat);
  const showMutedIndicator = !isGroup && rp.silenciado;
  const showPinnedIndicator = !isGroup && rp.fixada;
  const showFavoriteIndicator = !isGroup && rp.favorita;
  const avatarSeed = displayName || phone || id || clienteId;
  const color = getAvatarColor(avatarSeed);
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [avatarAttempt, setAvatarAttempt] = useState(0);
  const avatarRetryTimerRef = useRef(null);
  const [opening, setOpening] = useState(false);
  const showAvatarImg = Boolean(avatarUrl && !imgError);
  /*
    A foto vai pelo /media/proxy (mesma origem do resto da mídia) — ver avatarProxyUrl.js.
    `avatarAttempt` entra nas deps de propósito: cada retentativa recalcula a URL com o
    token atual do storage (se o JWT rodou entre a montagem e o retry, a URL velha dava 401).
    Na ÚLTIMA tentativa cai para a URL direta: se o proxy estiver fora, o comportamento
    volta a ser exatamente o de antes desta mudança, nunca pior.
  */
  const avatarSrc = useMemo(
    () => (avatarAttempt >= 2 ? avatarUrl : getAvatarImageSrc(avatarUrl) || avatarUrl),
    [avatarUrl, avatarAttempt]
  );
  const setorLabelNome =
    !isGroup && chat?.departamento_id != null
      ? String(chat.setor ?? chat?.departamento?.nome ?? chat?.departamentos?.nome ?? "").trim()
      : "";
  const whatsappInstanceLabel = !isGroup && showWhatsappInstanceUi
    ? String(
        chat?.whatsapp_instance_nome ||
        chat?.whatsappInstanceNome ||
        chat?.whatsapp_instance_display_phone ||
        chat?.whatsappInstanceDisplayPhone ||
        ""
      ).trim()
    : "";
  const atendimentoAssigneeNames = useMemo(
    () =>
      showResponsavelAtendimento || exibirAtendentesNoCard || isAdminViewer
        ? getAtendimentoAssigneeNames(chat, currentUserId, currentUserName)
        : [],
    [chat, currentUserId, currentUserName, exibirAtendentesNoCard, isAdminViewer, showResponsavelAtendimento]
  );
  const atendimentoAssigneeLabel = atendimentoAssigneeNames.join(", ");
  // Nome do responsável no card dos filtros Em atendimento e Aguardando atendente. Basta a conversa
  // ter um atendente resolvido (`atendente_id`/`atendente_nome`, o mesmo "Responsável" do painel de
  // detalhe) — não exige perfil admin nem status específico, para que o nome apareça para qualquer
  // usuário nessas abas, como pedido.
  const mostrarAtendenteAdmin =
    showResponsavelAtendimento &&
    !isGroup &&
    Boolean(atendimentoAssigneeLabel);
  // Quando a pill admin aparece, ela substitui a linha simples de assignee (evita linha dupla).
  const mostrarAssigneeSimples =
    showResponsavelAtendimento &&
    exibirAtendentesNoCard &&
    Boolean(atendimentoAssigneeLabel) &&
    !mostrarAtendenteAdmin;

  useEffect(() => {
    if (avatarRetryTimerRef.current != null) {
      window.clearTimeout(avatarRetryTimerRef.current);
      avatarRetryTimerRef.current = null;
    }
    setImgError(false);
    setImgLoaded(false);
    setAvatarAttempt(0);
    return () => {
      if (avatarRetryTimerRef.current != null) {
        window.clearTimeout(avatarRetryTimerRef.current);
        avatarRetryTimerRef.current = null;
      }
    };
  }, [avatarUrl]);

  const handleAvatarError = useCallback(() => {
    setImgError(true);
    if (avatarAttempt >= 2 || avatarRetryTimerRef.current != null) return;
    avatarRetryTimerRef.current = window.setTimeout(() => {
      avatarRetryTimerRef.current = null;
      setAvatarAttempt((attempt) => attempt + 1);
      setImgError(false);
    }, avatarAttempt === 0 ? 350 : 900);
  }, [avatarAttempt]);

  useEffect(() => {
    if (active) setOpening(false);
  }, [active]);

  useEffect(() => {
    if (!opening) return undefined;
    const t = window.setTimeout(() => setOpening(false), 5000);
    return () => window.clearTimeout(t);
  }, [opening]);

  /* Se abriu outra conversa ou falhou, não deixar "opening" travar o clique. */
  useEffect(() => {
    if (!opening || active) return undefined;
    const t = window.setTimeout(() => setOpening(false), 400);
    return () => window.clearTimeout(t);
  }, [opening, active]);

  const touchRef = useRef(null);

  const activateRow = useCallback(() => {
    if (semConversa && chat?.cliente_id) {
      setOpening(true);
      const instanceId = chat?.whatsapp_instance_id ?? chat?.whatsappInstanceId ?? null;
      onOpenClienteSemConversa?.(chat.cliente_id, instanceId)
        .finally(() => setOpening(false));
      return;
    }
    if (id == null || id === undefined || id === "") return;
    onSelect?.(id);
  }, [semConversa, chat?.cliente_id, id, onOpenClienteSemConversa, onSelect]);

  function handleTouchStart(e) {
    const t = e.touches?.[0];
    if (!t) return;
    touchRef.current = { x: t.clientX, y: t.clientY, moved: false };
  }

  function handleTouchMove(e) {
    const st = touchRef.current;
    const t = e.touches?.[0];
    if (!st || !t) return;
    if (
      Math.abs(t.clientX - st.x) > CHAT_ROW_TOUCH_MOVE_PX ||
      Math.abs(t.clientY - st.y) > CHAT_ROW_TOUCH_MOVE_PX
    ) {
      st.moved = true;
    }
  }

  function handleTouchEnd(e) {
    const st = touchRef.current;
    touchRef.current = null;
    if (!st || st.moved) return;
    if (e.target?.closest?.(".chat-row-action-trigger")) return;
    e.preventDefault();
    activateRow();
  }

  function handleClick(e) {
    if (e?.target?.closest?.(".chat-row-action-trigger")) return;
    if (typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches) return;
    activateRow();
  }

  function handleRowKeyDown(e) {
    // Só a própria linha abre a conversa. Enter/Espaço no chevron de ações (um <button>
    // filho) sobem até aqui: sem este corte o preventDefault matava o click do botão e
    // a conversa abria em vez do menu.
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      activateRow();
    }
  }

  /*
   * `aria-current` diz ao leitor de ecrã qual conversa está aberta (26/11/2026). `active` e
   * `unread` (que entra no nome acessível) já fazem parte do chatRowPropsAreEqual: nenhum
   * render a mais. Sem listbox/option de propósito — exigiria navegação por setas na lista.
   */
  return (
    <div
      tabIndex={0}
      className={`chat-list-row zap-conversation-card ${active || opening ? "is-active" : ""} ${opening ? "is-opening" : ""} ${semConversa ? "chat-list-row-sem-conversa" : ""} ${unread > 0 ? "has-unread" : ""} ${atendimentoRowClass} ${atendimentoTechClass}${staffPremiumRowClass}${reabertaFaltaRowClass}${somenteAbertaRowClass}${awaitClientCardClass}`.trim()}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onClick={handleClick}
      onKeyDown={handleRowKeyDown}
      aria-disabled={semConversa && opening ? "true" : "false"}
      aria-current={active ? "true" : undefined}
      data-chat-id={id ?? undefined}
      data-cliente-id={clienteId ?? undefined}
      aria-label={`Conversa com ${displayName}${
        unread > 0 ? `, ${unread === 1 ? "1 mensagem não lida" : `${unread} mensagens não lidas`}` : ""
      }`}
    >
      <div className="chat-list-avatar" style={{ background: color }} aria-hidden="true">
        {/* Iniciais SEMPRE desenhadas por baixo: enquanto a foto baixa (ou se falhar) o
            círculo mostra as iniciais coloridas em vez de um anel vazio. A foto entra por
            cima com fade quando carrega (.is-loaded). Sem nome (ou nome sem letras) → boneco. */}
        <span className="chat-list-avatar-text">
          {isGroup ? <IconeGrupoAvatar /> : (hasName && initials(displayName)) || <IconePessoaAvatar />}
        </span>
        {showAvatarImg ? (
          /* decoding="async": era o único <img> da lista sem isto, e a descodificação corria
             na main thread ao entrar a linha — ou seja, durante o scroll. Sem loading="lazy":
             as linhas já são virtualizadas (só montam perto do ecrã) e adiar mais faria a
             foto piscar ao rolar. */
          <img
            key={`${avatarUrl}:${avatarAttempt}`}
            src={avatarSrc}
            alt=""
            className={`chat-list-avatar-img${imgLoaded ? " is-loaded" : ""}`}
            referrerPolicy="no-referrer"
            decoding="async"
            onLoad={() => setImgLoaded(true)}
            onError={handleAvatarError}
          />
        ) : null}
      </div>

      <div className="chat-list-row-main">
        <div className="chat-list-row-top">
          <div className="chat-list-row-title-wrap">
            <div className="chat-list-title-line">
              <div className="chat-list-title" title={displayName}>
                {displayName}
              </div>
              {/* Ícones lucide (A3-04), os mesmos da thread — antes emoji coloridos 🔕 📌 e o ★ de texto. */}
              {showMutedIndicator ? (
                <span className="chat-list-inline-indicator" role="img" title="Notificações silenciadas" aria-label="Notificações silenciadas">
                  <BellOff size={13} strokeWidth={2} aria-hidden="true" />
                </span>
              ) : null}
              {showPinnedIndicator ? (
                <span className="chat-list-inline-indicator" role="img" title="Conversa fixada" aria-label="Conversa fixada">
                  <Pin size={13} strokeWidth={2} aria-hidden="true" />
                </span>
              ) : null}
              {showFavoriteIndicator ? (
                <span className="chat-list-inline-indicator" role="img" title="Conversa favorita" aria-label="Conversa favorita">
                  <Star size={13} strokeWidth={1.8} fill="currentColor" aria-hidden="true" />
                </span>
              ) : null}
              <AguardandoRetornoIndicador conversaId={id} />
              {isGroup ? (
                <span className="chat-list-badge-grupo" title="Conversa de grupo">Grupo</span>
              ) : null}
            </div>
            {!isGroup && encontradoPor && encontradoPor !== displayName ? (
              <div className="chat-list-encontrado-por" title={`Encontrado por: ${encontradoPor}`}>
                Encontrado por: {encontradoPor}
              </div>
            ) : null}
            {!isGroup && setorLabelNome ? (
              <div className="chat-list-setor" title={`Setor: ${setorLabelNome}`}>
                {setorLabelNome}
              </div>
            ) : null}
            {mostrarAtendenteAdmin ? (
              <div
                className="chat-list-atendente-admin"
                title={`Atendente responsável: ${atendimentoAssigneeLabel}`}
                aria-label={`Atendente responsável: ${atendimentoAssigneeLabel}`}
              >
                <span className="chat-list-atendente-admin-avatar" aria-hidden="true">
                  {initials(atendimentoAssigneeNames[0])}
                </span>
                <span className="chat-list-atendente-admin-name">{atendimentoAssigneeLabel}</span>
              </div>
            ) : mostrarAssigneeSimples ? (
              <div
                className="chat-list-assignee"
                title={`Atendimento assumido por ${atendimentoAssigneeLabel}`}
                aria-label={`Atendimento assumido por ${atendimentoAssigneeLabel}`}
              >
                <span className="chat-list-assignee-text">{atendimentoAssigneeLabel}</span>
              </div>
            ) : null}
            {!isGroup && whatsappInstanceLabel ? (
              <div className="chat-list-whatsapp-instance" title={`Número WhatsApp: ${whatsappInstanceLabel}`}>
                {whatsappInstanceLabel}
              </div>
            ) : null}
            {!isGroup && empresa ? (
              <div className="chat-list-empresa" title={`Empresa: ${empresa}`}>
                {empresa}
              </div>
            ) : null}
          </div>
          <div className="chat-list-row-meta">
            <div className="chat-list-time">
              {opening ? "Abrindo…" : hora || (semConversa ? "" : "")}
              {!opening && !semConversa && mostrarEsperaMinutosAoLadoDoRelogio ? (
                <EsperaMinutosInline anchorIso={esperaMinutosAnchor} minuteTick={minuteTick} />
              ) : null}
            </div>
            {semConversa ? (
              <span className="chat-list-badge-sem-conversa" title="Clique para iniciar conversa">Sem conversa</span>
            ) : (
              <StatusPill
                status={statusEff}
                exibirBadgeAberta={chat?.exibir_badge_aberta}
                chat={chat}
                aguardandoFuncionario={isConversaAguardandoFuncionario(chat, pendentesFuncionarioSet)}
                esperaMinutosAnchorIso={esperaMinutosAnchor}
                minuteTick={minuteTick}
              />
            )}
          </div>
        </div>
        {waLabels.length > 0 ? (
          <div className="chat-list-row-wa-labels" aria-label="Etiquetas do WhatsApp">
            {waLabels.slice(0, 3).map((label) => (
              <WhatsappLabelMini key={label.id} label={label} />
            ))}
            {waLabels.length > 3 ? (
              <span className="chat-list-tag-more" title={waLabels.slice(3).map((l) => l.name).join(", ")}>
                +{waLabels.length - 3}
              </span>
            ) : null}
          </div>
        ) : null}
        {!isGroup && tagsUnicas.length > 0 ? (
          <div className={`chat-list-row-tags${tagsUnicas.some(isReturnToParentSystemTag) ? " chat-list-row-tags--has-system" : ""}`}>
            {tagsUnicas.slice(0, 3).map((t) => (
              <TagMini key={t.id ?? t.nome} tag={t} />
            ))}
            {tagsUnicas.length > 3 ? (
              <span className="chat-list-tag-more" title={tagsUnicas.slice(3).map((t) => t.nome).join(", ")}>
                +{tagsUnicas.length - 3}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="chat-list-row-mid">
          <div className="chat-list-midLeft">
            <div className="chat-list-preview-line">
              <div className="chat-list-preview" title={previewTitle}>
                {previewNode}
              </div>
            </div>
          </div>
        </div>
      </div>
      {!semConversa ? (
        <ConversationActionMenuTrigger
          conversationId={id}
          isOpen={isMenuOpen}
          onToggle={onToggleMenu}
        />
      ) : null}
    </div>
  );
}

const MemoChatRow = memo(ChatRow, chatRowPropsAreEqual);

export default MemoChatRow;
