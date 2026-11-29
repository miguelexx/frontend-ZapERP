import { isPonteiroFino } from "./useDialogFocus";

/*
 * Foco que cai no <body> quando uma camada fecha (A1-04, 27/11/2026).
 *
 * Fechar a busca com Esc, sair do modo seleção, apagar em lote, fechar o Encaminhar ou o
 * Enviar contato, clicar em Encerrar/Reabrir: o elemento focado desmontava (ou ficava
 * desabilitado) e o foco ia para o <body> — digitar não chegava a lugar nenhum e o leitor de
 * tela perdia o lugar. Este helper devolve o foco a um destino útil, com três regras:
 *
 *  - Só com ponteiro fino (mouse/trackpad). No toque NÃO faz nada: focar o campo do composer
 *    abriria o teclado do celular sem o atendente pedir.
 *  - Só se o foco estiver SOLTO (body/html/nada). Quem fechou e já levou o foco para outro
 *    lugar (outro modal, resposta, edição, o menu que devolve ao gatilho) manda.
 *  - Roda num requestAnimationFrame, depois de o React desmontar a camada.
 *
 * Os destinos vêm de quem chama, em ordem de preferência (ex.: [gatilho, campoDoComposer()]),
 * e são resolvidos SÓ no frame — o composer que reaparece no mesmo commit já conta.
 */

/** O foco está "solto": no <body>, no <html> ou em nada (o elemento focado desmontou). */
export function focoSolto() {
  if (typeof document === "undefined") return false;
  const ativo = document.activeElement;
  return !ativo || ativo === document.body || ativo === document.documentElement;
}

/** Pode receber foco AGORA: na página, habilitado, visível e fora de camada `inert`. */
export function focavelAgora(el) {
  if (typeof document === "undefined" || !el || typeof el.focus !== "function") return false;
  if (el === document.body || el === document.documentElement) return false;
  if (!el.isConnected || el.disabled) return false;
  if (typeof el.closest === "function" && el.closest("[inert]")) return false;
  if (typeof el.getClientRects !== "function" || el.getClientRects().length === 0) return false;
  try {
    if (window.getComputedStyle(el).visibility !== "visible") return false;
  } catch {
    /* sem estilo computado: segue */
  }
  return true;
}

function focar(el) {
  try {
    el.focus({ preventScroll: true });
  } catch {
    try {
      el.focus();
    } catch {
      return false;
    }
  }
  return document.activeElement === el;
}

/**
 * @param {() => Array<Element | null | undefined>} destinos — resolvido no frame, em ordem
 * @returns {() => void} cancela o frame agendado
 */
export function devolverFocoSeSolto(destinos) {
  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return () => {};
  const raf = window.requestAnimationFrame(() => {
    if (!focoSolto() || !isPonteiroFino()) return;
    let lista = [];
    try {
      lista = (typeof destinos === "function" ? destinos() : destinos) || [];
    } catch {
      lista = [];
    }
    for (const el of lista) {
      if (focavelAgora(el) && focar(el)) return;
    }
  });
  return () => window.cancelAnimationFrame(raf);
}
