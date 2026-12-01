import { memo, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import ZapERPLogo from "../brand/ZapERPLogo";
import { Icon } from "./chatListUiPrimitives";
import { IconFileInvoice, IconRefresh, IconUserPlus, IconUsers, IconWorld } from "@tabler/icons-react";
import useMotionPresence from "../components/ui/useMotionPresence";
import ConfirmDialog from "../components/feedback/ConfirmDialog";
import { hasPendingUploadBytes } from "../conversa/uploadProgressStore";
import SmartStatusButton from "../disponibilidade/SmartStatusButton";

/**
 * Recarrega depois que o atendente JÁ confirmou no ConfirmDialog (A3-05, 27/11/2026). Sem isto o
 * navegador ainda mostrava o "Sair do site?" nativo do aviso de upload (uploadProgressStore):
 * duas perguntas para a mesma decisão.
 *
 * Como: durante ESTA saída, `preventDefault()`/`returnValue` do BeforeUnloadEvent viram no-op.
 * Os ouvintes de `beforeunload` continuam rodando (rascunho salvo, gravação cancelada); só o
 * pedido de diálogo deixa de valer. Um ouvinte "antes dos outros" não serve: medido no Chromium,
 * o de captura no `window` roda DEPOIS do que o store registrou antes. Se a página não sair
 * (navegador recusou), tudo volta ao normal em 4 s.
 * TODO: trocar por uma API do uploadProgressStore ("libera a próxima saída") quando existir.
 */
function recarregarJaConfirmado() {
  const proto = typeof window !== "undefined" ? window.BeforeUnloadEvent?.prototype : null;
  let restaurar = null;
  if (proto) {
    try {
      const pdAntes = Object.getOwnPropertyDescriptor(proto, "preventDefault");
      const rvAntes = Object.getOwnPropertyDescriptor(proto, "returnValue");
      Object.defineProperty(proto, "preventDefault", { configurable: true, writable: true, value() {} });
      Object.defineProperty(proto, "returnValue", { configurable: true, get: () => "", set() {} });
      restaurar = () => {
        try {
          if (pdAntes) Object.defineProperty(proto, "preventDefault", pdAntes);
          else delete proto.preventDefault;
          if (rvAntes) Object.defineProperty(proto, "returnValue", rvAntes);
          else delete proto.returnValue;
        } catch {
          /* ignore */
        }
      };
    } catch {
      /* sem suporte: no pior caso aparece também o diálogo nativo */
    }
  }
  if (restaurar) window.setTimeout(restaurar, 4000);
  window.location.reload();
}

/**
 * `expanded`/`haspopup`/`controls` (A3-10): o "+" abre um menu e o de filtros abre um painel —
 * o leitor de tela agora ouve que o botão abre algo e se está aberto.
 */
function HeaderButton({ title, onClick, children, innerRef, disabled, expanded, haspopup, controls }) {
  return (
    <button
      ref={innerRef}
      onClick={onClick}
      className="chat-list-header-btn"
      title={title}
      aria-label={title}
      aria-haspopup={haspopup || undefined}
      aria-expanded={typeof expanded === "boolean" ? expanded : undefined}
      aria-controls={controls || undefined}
      type="button"
      disabled={disabled}
    >
      {children}
    </button>
  );
}

/**
 * Cabeçalho fixo da lista (marca da empresa + ações).
 * Não assina `chats`; lê empresa do empresaStore globalmente.
 */
function ChatListHeaderBar({
  novoBtnRef,
  showNovoMenu,
  showFilters = false,
  menuPosition,
  novoMenuRef,
  onToggleNovoMenu,
  onToggleFilters,
  onNovoContato,
  onNovoGrupo,
  onNovaComunidade,
  /** Orçamento WM avulso (balcão): gate de módulo+permissão já resolvido pelo chamador (doc 36). */
  canCriarOrcamentoWm,
  onOpenOrcamentoAvulso,
}) {
  const motion = useMotionPresence(showNovoMenu);
  /* "Recarregar página" com foto/vídeo/documento ainda subindo: pergunta aqui dentro antes de
     derrubar o envio (antes era um clique e o arquivo sumia; o aviso nativo veio depois, A3-05). */
  const [confirmReloadOpen, setConfirmReloadOpen] = useState(false);
  const handleReload = useCallback(() => {
    if (hasPendingUploadBytes()) {
      setConfirmReloadOpen(true);
      return;
    }
    window.location.reload();
  }, []);
  const cancelReload = useCallback(() => setConfirmReloadOpen(false), []);
  const confirmReload = useCallback(() => {
    // O envio pode ter terminado enquanto o diálogo estava aberto: aí é um reload comum.
    const recarregar = () => (hasPendingUploadBytes() ? recarregarJaConfirmado() : window.location.reload());
    let temEntradaDaCamada = false;
    try {
      temEntradaDaCamada = window.history.state?.waOverlay != null;
    } catch {
      /* ignore */
    }
    setConfirmReloadOpen(false);
    if (!temEntradaDaCamada) {
      recarregar();
      return;
    }
    /* Celular: o ConfirmDialog tem entrada própria no histórico (useMobileOverlayBack) e, ao
       fechar, a consome com um history.back() adiado. Um reload disparado antes seria ABORTADO
       por esse back (medido: a página ficava). Recarrega quando o popstate chegar. */
    let feito = false;
    const seguir = () => {
      if (feito) return;
      feito = true;
      window.removeEventListener("popstate", seguir);
      recarregar();
    };
    window.addEventListener("popstate", seguir);
    window.setTimeout(seguir, 800);
  }, []);
  return (
    <header className="chat-list-header">
      <div className="chat-list-header-left">
        <ZapERPLogo
          variant="horizontal"
          size="md"
          tagline=""
          title="ZapERP"
          interactive={false}
        />
      </div>

      <div className="chat-list-header-actions">
        <HeaderButton
          innerRef={novoBtnRef}
          title="Novo contato, grupo ou comunidade"
          onClick={onToggleNovoMenu}
          haspopup="menu"
          expanded={!!showNovoMenu}
        >
          <Icon size={14}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path
                d="M12 5v14M5 12h14"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </Icon>
        </HeaderButton>

        <HeaderButton
          title="Filtros e tags"
          onClick={onToggleFilters}
          expanded={!!showFilters}
          controls={showFilters ? "chat-list-filtros-avancados" : undefined}
        >
          <Icon size={14}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
              <path
                d="M4 6h16M7 12h10M10 18h4"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </Icon>
        </HeaderButton>

        {canCriarOrcamentoWm ? (
          <HeaderButton title="Novo orçamento" onClick={onOpenOrcamentoAvulso}>
            <IconFileInvoice size={17} stroke={1.7} aria-hidden="true" />
          </HeaderButton>
        ) : null}

        {/* Smart Status: some sozinho quando desligado para a empresa ou para a pessoa. */}
        <SmartStatusButton />

        <HeaderButton
          title="Recarregar página"
          onClick={handleReload}
        >
          <IconRefresh size={17} stroke={1.7} aria-hidden="true" />
        </HeaderButton>
      </div>

      <ConfirmDialog
        open={confirmReloadOpen}
        title="Recarregar a página?"
        confirmLabel="Recarregar mesmo assim"
        cancelLabel="Continuar enviando"
        danger
        onCancel={cancelReload}
        onConfirm={confirmReload}
      >
        <p style={{ margin: 0 }}>
          Ainda há um arquivo sendo enviado. Se recarregar agora, o envio é interrompido e o
          arquivo não chega ao cliente.
        </p>
      </ConfirmDialog>

      {motion.present &&
        createPortal(
          <div
            ref={novoMenuRef}
            data-motion-state={motion.state}
            inert={!showNovoMenu ? "" : undefined}
            aria-hidden={!showNovoMenu || undefined}
            className="chat-list-novo-menu chat-list-novo-menu-portal"
            role="menu"
            style={{
              position: "fixed",
              top: menuPosition.top,
              left: menuPosition.left,
              width: menuPosition.width || 200,
            }}
          >
            <button
              type="button"
              className="chat-list-novo-item"
              onClick={onNovoContato}
              role="menuitem"
            >
              <span className="chat-list-novo-icon" aria-hidden>
                <IconUserPlus size={19} stroke={1.7} />
              </span>
              <span>Novo contato</span>
            </button>
            <button
              type="button"
              className="chat-list-novo-item"
              onClick={onNovoGrupo}
              role="menuitem"
            >
              <span className="chat-list-novo-icon" aria-hidden>
                <IconUsers size={19} stroke={1.7} />
              </span>
              <span>Novo grupo</span>
            </button>
            <button
              type="button"
              className="chat-list-novo-item"
              onClick={onNovaComunidade}
              role="menuitem"
            >
              <span className="chat-list-novo-icon" aria-hidden>
                <IconWorld size={19} stroke={1.7} />
              </span>
              <span>Nova comunidade</span>
            </button>
          </div>,
          document.body
        )}
    </header>
  );
}

function headerPropsAreEqual(prev, next) {
  if (prev.showNovoMenu !== next.showNovoMenu) return false;
  if (prev.showFilters !== next.showFilters) return false;
  if (prev.canCriarOrcamentoWm !== next.canCriarOrcamentoWm) return false;
  if (prev.onOpenOrcamentoAvulso !== next.onOpenOrcamentoAvulso) return false;
  if (prev.menuPosition?.top !== next.menuPosition?.top) return false;
  if (prev.menuPosition?.left !== next.menuPosition?.left) return false;
  if (prev.menuPosition?.width !== next.menuPosition?.width) return false;
  if (prev.novoBtnRef !== next.novoBtnRef) return false;
  if (prev.novoMenuRef !== next.novoMenuRef) return false;
  if (prev.onToggleNovoMenu !== next.onToggleNovoMenu) return false;
  if (prev.onToggleFilters !== next.onToggleFilters) return false;
  if (prev.onNovoContato !== next.onNovoContato) return false;
  if (prev.onNovoGrupo !== next.onNovoGrupo) return false;
  if (prev.onNovaComunidade !== next.onNovaComunidade) return false;
  return true;
}

export default memo(ChatListHeaderBar, headerPropsAreEqual);
