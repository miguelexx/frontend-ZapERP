import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { IconX } from "@tabler/icons-react";
import { useDialogFocus } from "../atendimento/useDialogFocus";
import { useMobileOverlayBack } from "../atendimento/useMobileOverlayBack";
import "./smartStatus.css";
import "./disponibilidade.css";

/**
 * Janela modal do Smart Status, com o mesmo contrato dos modais do Atendimento: foco preso e
 * devolvido, ESC, "voltar" do celular fecha só a janela, toque no fundo não atravessa.
 *
 * ESC com outra janela POR CIMA (confirmação): é dela — esta só age quando é a do topo.
 */
export default function Dialogo({ titulo, subtitulo, onClose, children, rodape, largura = "md", lateral = false, chave = "disponibilidade", icone = null }) {
  const base = useId();
  const ref = useRef(null);
  const fecharRef = useRef(onClose);
  fecharRef.current = onClose;

  useDialogFocus({ open: true, dialogRef: ref, getInitialFocus: () => ref.current });
  useMobileOverlayBack(true, () => fecharRef.current?.(), chave);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const abertos = document.querySelectorAll('[aria-modal="true"]');
      if (abertos[abertos.length - 1] !== ref.current) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation?.();
      fecharRef.current?.();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  return createPortal(
    <div
      className={`dsp-overlay${lateral ? " dsp-overlay--lateral" : ""}`}
      role="presentation"
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget || e.pointerType !== "mouse") return;
        e.preventDefault();
        fecharRef.current?.();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) fecharRef.current?.();
      }}
    >
      <div
        ref={ref}
        className={`dsp-dialogo dsp-dialogo--${largura}${lateral ? " dsp-dialogo--lateral" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${base}-t`}
        aria-describedby={subtitulo ? `${base}-s` : undefined}
        tabIndex={-1}
      >
        <header className="dsp-dialogo-topo">
          {icone ? <span className="dsp-dialogo-icone">{icone}</span> : null}
          <div className="dsp-dialogo-titulos">
            <h2 id={`${base}-t`}>{titulo}</h2>
            {subtitulo ? <p id={`${base}-s`}>{subtitulo}</p> : null}
          </div>
          <button type="button" className="dsp-fechar" onClick={() => fecharRef.current?.()} aria-label="Fechar" title="Fechar">
            <IconX size={18} stroke={1.8} aria-hidden="true" />
          </button>
        </header>
        <div className="dsp-dialogo-corpo">{children}</div>
        {rodape ? <footer className="dsp-dialogo-rodape">{rodape}</footer> : null}
      </div>
    </div>,
    document.body
  );
}

/** Abas com setas do teclado (role=tablist). */
export function Abas({ abas, ativa, onTrocar, rotulo, idBase }) {
  const ref = useRef(null);
  const onKeyDown = (e) => {
    const i = abas.findIndex((a) => a.id === ativa);
    let n = -1;
    if (e.key === "ArrowRight") n = (i + 1) % abas.length;
    else if (e.key === "ArrowLeft") n = (i - 1 + abas.length) % abas.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = abas.length - 1;
    if (n < 0) return;
    e.preventDefault();
    onTrocar(abas[n].id);
    ref.current?.querySelectorAll('[role="tab"]')[n]?.focus();
  };
  return (
    <div className="dsp-abas" role="tablist" aria-label={rotulo} ref={ref} onKeyDown={onKeyDown}>
      {abas.map((a) => (
        <button
          key={a.id}
          type="button"
          role="tab"
          id={`${idBase}-aba-${a.id}`}
          aria-controls={`${idBase}-painel-${a.id}`}
          aria-selected={a.id === ativa}
          tabIndex={a.id === ativa ? 0 : -1}
          className={`dsp-aba${a.id === ativa ? " is-ativa" : ""}`}
          onClick={() => onTrocar(a.id)}
        >
          {a.rotulo}
        </button>
      ))}
    </div>
  );
}
