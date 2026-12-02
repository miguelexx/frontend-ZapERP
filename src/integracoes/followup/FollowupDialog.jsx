import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { IconX } from "@tabler/icons-react";

const FOCAVEIS = 'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/**
 * Painel lateral (desktop) / folha inferior (celular) reutilizado pela aba. Usa o visual do drawer
 * de orçamentos. ESC e o fundo fecham; o foco fica preso e volta para quem abriu.
 */
export default function FollowupDialog({ titulo, subtitulo, topo = null, rodape = null, onFechar, compacto = false, travado = false, children }) {
  const painelRef = useRef(null);
  const fecharRef = useRef(onFechar);
  fecharRef.current = travado ? () => {} : onFechar;

  useEffect(() => {
    const antes = document.activeElement;
    const painel = painelRef.current;
    const onKey = (e) => {
      // Um diálogo aberto por cima deste trata o próprio teclado.
      const todos = document.querySelectorAll(".fup-dialogo");
      if (todos[todos.length - 1] !== painel) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        fecharRef.current();
      } else if (e.key === "Tab" && painel) {
        const itens = [...painel.querySelectorAll(FOCAVEIS)].filter((el) => el.offsetParent !== null);
        if (!itens.length) return;
        const primeiro = itens[0];
        const ultimo = itens[itens.length - 1];
        if (e.shiftKey && (document.activeElement === primeiro || document.activeElement === painel)) {
          e.preventDefault();
          ultimo.focus();
        } else if (!e.shiftKey && document.activeElement === ultimo) {
          e.preventDefault();
          primeiro.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    const t = setTimeout(() => painel?.focus(), 30);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      clearTimeout(t);
      if (antes instanceof HTMLElement && document.contains(antes)) antes.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div className="intg-drawer-root" role="presentation">
      <div className="intg-drawer-backdrop" onClick={() => fecharRef.current()} aria-hidden="true" />
      <aside ref={painelRef} className={`intg-drawer fup-dialogo${compacto ? " fup-dialogo--compacto" : ""}`} role="dialog" aria-modal="true" aria-label={titulo} tabIndex={-1}>
        <header className="intg-drawer-head">
          <div className="fup-dialogo-titulo">
            {topo}
            <h3>{titulo}</h3>
            {subtitulo ? <p>{subtitulo}</p> : null}
          </div>
          <button type="button" className="intg-icon-btn" onClick={() => fecharRef.current()} disabled={travado} aria-label="Fechar">
            <IconX size={18} />
          </button>
        </header>
        <div className="intg-drawer-body">{children}</div>
        {rodape ? <footer className="intg-drawer-foot">{rodape}</footer> : null}
      </aside>
    </div>,
    document.body
  );
}
