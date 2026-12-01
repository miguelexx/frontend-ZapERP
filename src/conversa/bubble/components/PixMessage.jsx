import { useCallback, useEffect, useRef, useState } from "react";
import { IconCheck, IconCopy, IconKey } from "@tabler/icons-react";
import { copyTextToClipboard } from "../../utils/conversaViewHelpers";

/**
 * Bolha do cartão Pix enviado ao cliente (espelha o cartão nativo do WhatsApp com
 * botão "Copiar chave Pix"). O botão copia a chave de verdade também aqui no CRM.
 */
export default function PixMessage({ pixMeta, texto, out }) {
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef(null);
  useEffect(() => () => clearTimeout(copiedTimerRef.current), []);
  const pix = pixMeta && typeof pixMeta === "object" ? pixMeta : {};
  const chave = String(pix.chave_pix || "").trim();
  const nome = String(pix.nome_recebedor || "").trim();
  const tipoLabel = String(pix.tipo_label || "").trim();
  const extra = String(pix.mensagem_padrao || "").trim();
  const copyLabel = String(pix.copy_label || "Copiar chave Pix").trim();
  // Forma que o banco registra (sem pontuação, telefone com +55): é a mesma que o cliente copia.
  const chaveCopia = String(pix.chave_copia || chave).trim();
  const emTexto = pix.enviado_como === "texto";

  const handleCopy = useCallback(async () => {
    if (!(await copyTextToClipboard(chaveCopia))) return; // a chave continua visível no cartão
    setCopied(true);
    clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopied(false), 1800);
  }, [chaveCopia]);

  if (!chave) {
    // Sem chave estruturada → mostra o texto puro (não quebra).
    return <span className="wa-pixMsg-fallback">{texto}</span>;
  }

  return (
    <div className={`wa-pixMsg${out ? " wa-pixMsg--out" : ""}`} aria-label="Chave Pix">
      <div className="wa-pixMsg-head">
        <span className="wa-pixMsg-icon" aria-hidden="true">
          <IconKey size={16} stroke={1.9} />
        </span>
        <span className="wa-pixMsg-title">Pagamento via Pix</span>
      </div>

      <div className="wa-pixMsg-body">
        {nome ? (
          <div className="wa-pixMsg-row">
            <span className="wa-pixMsg-label">Recebedor</span>
            <span className="wa-pixMsg-value">{nome}</span>
          </div>
        ) : null}
        {tipoLabel ? (
          <div className="wa-pixMsg-row">
            <span className="wa-pixMsg-label">Tipo</span>
            <span className="wa-pixMsg-value">{tipoLabel}</span>
          </div>
        ) : null}
        <div className="wa-pixMsg-row wa-pixMsg-row--key">
          <span className="wa-pixMsg-label">Chave</span>
          <span className="wa-pixMsg-key" title={chave}>{chave}</span>
        </div>
      </div>

      {extra ? <p className="wa-pixMsg-note">{extra}</p> : null}

      {emTexto ? (
        <p className="wa-pixMsg-note wa-pixMsg-note--texto">
          {pix.reserva_de
            ? "O cartão não chegou ao aparelho do cliente. A chave foi enviada também em texto."
            : "Enviada ao cliente em texto."}
        </p>
      ) : null}

      <button
        type="button"
        className={`wa-pixMsg-copyBtn${copied ? " is-copied" : ""}`}
        onClick={handleCopy}
      >
        {copied ? <IconCheck size={16} stroke={2.1} /> : <IconCopy size={16} stroke={1.9} />}
        {copied ? "Chave copiada!" : copyLabel}
      </button>
    </div>
  );
}
