import { memo, useEffect, useRef } from "react";
import { devolverFocoSeSolto } from "../../atendimento/devolverFocoSeSolto";
import { IconClose, IconForward } from "../conversaViewIcons";
import { IconTrash, IconCopy } from "@tabler/icons-react";

/**
 * Barra de seleção estilo WhatsApp: fina, fixada no rodapé (overlay do .wa-shell).
 * Esquerda: fechar (X) + contagem. Direita: ações em ícone (encaminhar / apagar).
 * Estado, limites e handlers permanecem no ConversaView.
 */
function ConversaSelectionBar({
  open,
  forwardSelectIntent,
  compactMessageUx,
  selectedCount,
  forwardSending,
  deleteBusy = false,
  onDismiss,
  onForward,
  onDelete,
  onCopy,
}) {
  const deleteBtnRef = useRef(null);
  const closeBtnRef = useRef(null);

  /*
   * Apagar em lote com falha parcial: a seleção continua, mas a lixeira ficou desabilitada
   * durante o envio e o foco caiu no <body> (A1-04). Ao terminar, ponteiro fino: o foco volta
   * à lixeira (para tentar de novo) ou ao "Cancelar seleção". Sucesso total sai da seleção, e
   * quem devolve o foco é o useConversationSelection (ao composer).
   */
  const deleteBusyAntesRef = useRef(deleteBusy);
  useEffect(() => {
    const estava = deleteBusyAntesRef.current;
    deleteBusyAntesRef.current = deleteBusy;
    if (!open || deleteBusy || !estava) return undefined;
    return devolverFocoSeSolto(() => [deleteBtnRef.current, closeBtnRef.current]);
  }, [open, deleteBusy]);

  if (!open) return null;

  const hasSelection = selectedCount > 0;
  const forwardDisabled = !hasSelection || forwardSending;
  const deleteDisabled = !hasSelection || deleteBusy;

  return (
    <div
      className={`wa-selectBar${forwardSelectIntent ? " wa-selectBar--forwardIntent" : ""}${
        compactMessageUx ? " wa-selectBar--compactUx" : ""
      }`}
      role="region"
      aria-label="Modo seleção"
    >
      <div className="wa-selectBar-left">
        <button
          ref={closeBtnRef}
          type="button"
          className="wa-selectBar-iconBtn wa-selectBar-close"
          onClick={onDismiss}
          title="Cancelar seleção"
          aria-label="Cancelar seleção"
        >
          <IconClose />
        </button>
        <span className="wa-selectBar-countBadge" aria-live="polite" aria-atomic="true">
          {selectedCount} selecionada{selectedCount !== 1 ? "s" : ""}
        </span>
      </div>

      <div className="wa-selectBar-actions">
        {/* Copiar várias (26/11/2026): trecho da conversa com data/hora e autor, como no WhatsApp. */}
        {!forwardSelectIntent && onCopy ? (
          <button
            type="button"
            className="wa-selectBar-iconBtn"
            onClick={onCopy}
            disabled={!hasSelection}
            title="Copiar selecionadas"
            aria-label="Copiar mensagens selecionadas"
          >
            <IconCopy size={20} strokeWidth={1.8} aria-hidden="true" />
          </button>
        ) : null}
        {!forwardSelectIntent ? (
          <button
            ref={deleteBtnRef}
            type="button"
            className="wa-selectBar-iconBtn wa-selectBar-iconBtn--danger"
            onClick={onDelete}
            disabled={deleteDisabled}
            aria-busy={deleteBusy ? "true" : undefined}
            title={deleteBusy ? "Apagando…" : "Apagar selecionadas"}
            aria-label={deleteBusy ? "Apagando mensagens selecionadas" : "Apagar mensagens selecionadas"}
          >
            <IconTrash size={20} strokeWidth={1.8} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="wa-selectBar-iconBtn wa-selectBar-iconBtn--forward"
          onClick={onForward}
          disabled={forwardDisabled}
          title="Encaminhar selecionadas"
          aria-label="Encaminhar mensagens selecionadas"
        >
          <IconForward />
        </button>
      </div>
    </div>
  );
}

export default memo(ConversaSelectionBar);
