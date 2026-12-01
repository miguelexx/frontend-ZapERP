import { useState } from "react";
import { createPortal } from "react-dom";
import { IconClose } from "../conversaViewIcons";
import { PIX_TIPOS, canonizarChavePix, erroChavePix } from "../utils/pixKey";

/** Mesmos limites do servidor (pixConfig.js), que cortava em silêncio o que passasse. */
const NOME_MAX = 120;
const MENSAGEM_MAX = 500;

export default function PixConfigModal({
  open,
  tipoChave,
  chave,
  nomeRecebedor,
  mensagemPadrao,
  saving,
  loading,
  onClose,
  onTipoChaveChange,
  onChaveChange,
  onNomeRecebedorChange,
  onMensagemPadraoChange,
  onSave,
}) {
  // O aviso só aparece depois de sair do campo: enquanto digita, a chave está sempre "inválida".
  const [chaveTocada, setChaveTocada] = useState(false);
  if (!open) return null;

  const tipo = PIX_TIPOS.find((t) => t.value === tipoChave) || PIX_TIPOS[0];
  const erroChave = erroChavePix(tipo.value, chave);
  const mostrarErro = chaveTocada && !!String(chave || "").trim() && !!erroChave;
  const copia = canonizarChavePix(tipo.value, chave);
  const mostrarCopia = !erroChave && copia !== String(chave || "").trim();
  const busy = saving || loading;

  const salvar = (e) => {
    e?.preventDefault?.();
    if (busy) return;
    setChaveTocada(true);
    onSave?.();
  };

  return createPortal(
    <div
      className="wa-modalOverlay"
      role="dialog"
      aria-modal="true"
      aria-label="Configurar Pix"
      onMouseDown={() => !saving && onClose?.()}
    >
      <form className="wa-modal wa-pixCfg" noValidate onSubmit={salvar} onMouseDown={(e) => e.stopPropagation()}>
        <div className="wa-modal-head">
          <div className="wa-modal-title">Configurar Pix</div>
          <button type="button" className="wa-iconBtn" onClick={onClose} title="Fechar" aria-label="Fechar" disabled={saving}>
            <IconClose />
          </button>
        </div>
        <div className="wa-modal-body">
          <div className="wa-field">
            <label className="wa-label" htmlFor="pix-tipo">Tipo da chave Pix</label>
            <select
              id="pix-tipo"
              className="wa-input"
              value={tipo.value}
              onChange={(e) => onTipoChaveChange?.(String(e.target.value || "").toLowerCase())}
              disabled={busy}
            >
              {PIX_TIPOS.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>
          <div className="wa-field">
            <label className="wa-label" htmlFor="pix-chave">Chave Pix</label>
            <input
              id="pix-chave"
              className="wa-input"
              value={chave}
              onChange={(e) => onChaveChange?.(e.target.value)}
              onBlur={() => setChaveTocada(true)}
              placeholder={tipo.placeholder}
              inputMode={tipo.inputMode}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={200}
              aria-invalid={mostrarErro || undefined}
              aria-describedby={mostrarErro ? "pix-chave-erro" : mostrarCopia ? "pix-chave-dica" : undefined}
              autoFocus
              disabled={busy}
            />
            {mostrarErro ? (
              <div id="pix-chave-erro" className="wa-pixCfg-erro" role="alert">{erroChave}</div>
            ) : mostrarCopia ? (
              <div id="pix-chave-dica" className="wa-pixCfg-dica">O cliente copia: <strong>{copia}</strong></div>
            ) : null}
          </div>
          <div className="wa-field">
            <label className="wa-label" htmlFor="pix-nome">Nome do recebedor/empresa</label>
            <input
              id="pix-nome"
              className="wa-input"
              value={nomeRecebedor}
              onChange={(e) => onNomeRecebedorChange?.(e.target.value)}
              placeholder="Nome exibido para pagamento"
              maxLength={NOME_MAX}
              disabled={busy}
            />
          </div>
          <div className="wa-field">
            <label className="wa-label" htmlFor="pix-mensagem">
              Mensagem padrão (opcional)
              <span className="wa-pixCfg-contador">{String(mensagemPadrao || "").length}/{MENSAGEM_MAX}</span>
            </label>
            <textarea
              id="pix-mensagem"
              className="wa-input"
              rows={3}
              value={mensagemPadrao}
              onChange={(e) => onMensagemPadraoChange?.(e.target.value)}
              placeholder="Ex.: Banco 000, agência 0001, conta 12345-6"
              maxLength={MENSAGEM_MAX}
              disabled={busy}
            />
            <div className="wa-pixCfg-dica">
              O pedido de comprovante já vai no fim da mensagem. Não precisa repetir aqui.
            </div>
          </div>
        </div>
        <div className="wa-modal-footer">
          <button type="button" className="wa-btn wa-btn-ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </button>
          <button type="submit" className="wa-btn wa-btn-primary" disabled={busy}>
            {saving ? "Salvando..." : "Salvar Pix"}
          </button>
        </div>
      </form>
    </div>,
    document.body
  );
}
