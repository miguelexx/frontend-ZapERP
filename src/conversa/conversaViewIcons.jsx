import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import DSToast from "../components/feedback/Toast";

/* =========================================================
   Icons — finos (stroke ~1.5px), minimalistas
========================================================= */

export function IconClock(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </svg>
  );
}

export function IconMore(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" {...props}>
      <circle cx="12" cy="6" r="1.25" fill="currentColor" />
      <circle cx="12" cy="12" r="1.25" fill="currentColor" />
      <circle cx="12" cy="18" r="1.25" fill="currentColor" />
    </svg>
  );
}

export function IconAttach(props) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

export function IconSend(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="m22 2-7 20-4-9-9-4L22 2z" />
      <path d="M22 2 11 13" />
    </svg>
  );
}

export function IconEmoji(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 14.5s1.5 2 3.5 2 3.5-2 3.5-2" />
      <path d="M9 10h.01" />
      <path d="M15 10h.01" />
    </svg>
  );
}

export function IconPlay(props) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" strokeWidth="1.8" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M8 5v14l12-7-12-7Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconPause(props) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" strokeWidth="1.8" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M7 5h3v14H7z" fill="currentColor" stroke="none" />
      <path d="M14 5h3v14h-3z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconClose(props) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

/** Encaminhar (barra de seleção estilo WhatsApp). */
export function IconSearch(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="1.7" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

export function IconForward(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="2" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M13 5l7 7-7 7" />
      <path d="M5 12h14" />
    </svg>
  );
}

export function IconTag(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z" />
      <path d="M7 7h.01" />
    </svg>
  );
}

export function IconPrint(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M6 9V2h12v7" />
      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
      <path d="M6 14h12v8H6z" />
    </svg>
  );
}

export function IconDownload(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="1.8" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M12 3v12" />
      <path d="M7 11l5 5 5-5" />
      <path d="M4 20h16" />
    </svg>
  );
}

export function IconClipboard(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  );
}

export function IconContact(props) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <circle cx="12" cy="8" r="3.2" />
      <path d="M5 19a7 7 0 0 1 14 0" />
      <rect x="3" y="3" width="5" height="5" rx="1" />
    </svg>
  );
}

export function IconPhone(props) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.86 19.86 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.86 19.86 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.37 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.58 2.81.7A2 2 0 0 1 22 16.92z" />
    </svg>
  );
}

export function IconTrash(props) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </svg>
  );
}

export function IconPencil(props) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" strokeWidth="1.75" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

export function IconLinkOut(props) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" strokeWidth="1.5" stroke="currentColor" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" x2="21" y1="14" y2="3" />
    </svg>
  );
}

/* =========================================================
   UI helpers
========================================================= */

/*
 * Navegador sem CSS anchor positioning (Firefox atual, Safari < 26): a regra ancorada no topo do
 * composer (conversa.css, R7-05) não vale e a pílula cairia nos 92px fixos — por cima do cartão
 * de "Responder", da barra de edição e do modo nota. Aqui o JS faz o mesmo cálculo uma vez, ao
 * aparecer. Só no desktop: no celular quem posiciona é a variável do teclado (zona de perigo).
 */
function snackPrecisaAncorarPorJs() {
  try {
    if (window.matchMedia?.("(max-width: 640px)").matches) return false;
    const css = window.CSS;
    return !(css?.supports?.("anchor-name: --a") && css?.supports?.("position-anchor: --a"));
  } catch {
    return false;
  }
}

/*
 * Confirmação curta ("Copiado", "Fixada para você"…) como pílula discreta acima do composer,
 * centrada na área da conversa (26/11/2026). O cartão grande cobria o nome/ações do cabeçalho
 * por 3,5s para coisas triviais. Erros e avisos continuam no cartão.
 */
function SnackToast({ toast }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chat = document.querySelector(".atendimento-chat-area");
    const r = chat?.getBoundingClientRect?.();
    if (r && r.width > 0) el.style.left = `${Math.round(r.left + r.width / 2)}px`;
    if (!chat || !snackPrecisaAncorarPorJs()) return;
    const topo = chat.querySelector(".wa-composerStack, .wa-closedPanel")?.getBoundingClientRect?.().top;
    const alturaTela = document.documentElement.clientHeight || window.innerHeight;
    if (topo > 0 && topo < alturaTela) el.style.bottom = `${Math.round(alturaTela - topo + 14)}px`;
  }, [toast]);
  const text = [toast.title, toast.message].filter(Boolean).join(" · ");
  return (
    <div ref={ref} className={`wa-snack wa-snack--${toast.type || "info"}`} role="status" aria-live="polite">
      {text}
    </div>
  );
}

export function ChatToast({ toast, onClose }) {
  if (!toast) return null;
  if (toast.variant === "snack") {
    const snack = <SnackToast key={`${toast.title}|${toast.message}|${toast.seq || ""}`} toast={toast} />;
    return typeof document !== "undefined" ? createPortal(snack, document.body) : snack;
  }
  const node = <ChatCardToast toast={toast} onClose={onClose} />;
  /* Portal no body: o toast é fixed centrado no viewport, mas dentro da área do chat
     (`isolation: isolate`) ficava por baixo da lista/rail e do backdrop dos modais. */
  return typeof document !== "undefined" ? createPortal(node, document.body) : node;
}

/*
 * Cartão de aviso da conversa (27/11/2026): fica LOGO ABAIXO do cabeçalho e centrado na área
 * da conversa. Antes era o `.ds-toast` global (top 18px, centro do viewport) e cobria
 * exatamente o nome/estado/botões que ele anunciava. Sem cabeçalho medido (fora da conversa),
 * cai no posicionamento padrão do `.ds-toast`. Só esta instância muda — o toast global das
 * outras páginas continua igual.
 */
function ChatCardToast({ toast, onClose }) {
  useLayoutEffect(() => {
    const el = document.querySelector(".ds-toast--chat");
    if (!el) return;
    const header = document.querySelector(".atendimento-chat-area .wa-header");
    const chat = document.querySelector(".atendimento-chat-area");
    const h = header?.getBoundingClientRect?.();
    const c = chat?.getBoundingClientRect?.();
    if (h && h.height > 0 && h.bottom > 0 && h.bottom < window.innerHeight / 2) {
      el.style.top = `${Math.round(h.bottom + 10)}px`;
    }
    if (c && c.width > 0) el.style.left = `${Math.round(c.left + c.width / 2)}px`;
  }, [toast]);
  return (
    <DSToast
      className="ds-toast--chat"
      title={toast.title || "Aviso"}
      message={toast.message}
      type={toast.type || "info"}
      onClose={onClose}
    />
  );
}

/**
 * Status ✓ / ✓✓ / ✓✓ azul
 * - tenta inferir por campos comuns (status, lida_em, lidaEm, read_at, etc.)
 * - grupos: nunca mostra "read" (azul) — WhatsApp não envia confirmação de leitura em grupos
 */
export const TickSvg = ({ kind }) => (
  <svg className="wa-ticksSvg" viewBox="0 0 18 12" width="18" height="12" aria-hidden="true" focusable="false">
    {kind === "sent" || kind === "delivered" || kind === "read" ? (
      <path d="M2.2 6.2 5.2 9.1 10.4 3.1" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" />
    ) : null}
    {kind === "delivered" || kind === "read" ? (
      <path d="M7.0 6.2 10.0 9.1 15.2 3.1" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" />
    ) : null}
    {kind === "pending" ? (
      <> <circle cx="9" cy="6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.35" opacity="0.9" />
        <path d="M9 3.8v2.5l1.6 1.0" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      </>
    ) : null}
    {kind === "err" ? (
      <> <circle cx="9" cy="6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.35" opacity="0.9" />
        <path d="M9 3.6v3.2" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        <circle cx="9" cy="10" r="0.8" fill="currentColor" />
      </>
    ) : null}
  </svg>
);
