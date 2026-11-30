import { useCallback, useRef } from "react";
import { buildReplyMetaForPersist } from "../utils/conversaMessageDisplay";

/**
 * Citação da resposta aberta para envios de MÍDIA (foto, vídeo, documento, áudio, figurinha).
 *
 * Por que refs e não o `replyTo` do closure: o áudio gravado chega ao envio por callbacks criados
 * quando a gravação COMEÇOU, e a foto do celular depois de exportar o recorte. Com o closure, o
 * áudio saía citando a resposta que estava aberta segundos antes (ou nenhuma).
 *
 * - `lerCitacao()` não consome: a resposta só fecha quando a bolha nasce. Se o envio for recusado
 *   antes disso (arquivo bloqueado, reabrir falhou), a resposta continua aberta.
 * - `consumirCitacao()` fecha a resposta SÓ se ela ainda for a mesma: reabrir a conversa demora, e
 *   o atendente pode ter escolhido outra mensagem no meio.
 * - `devolverCitacao()` segue a regra do texto: a citação nunca volta sozinha por cima de um
 *   rascunho novo (a próxima mensagem sairia citando a errada), nem em OUTRA conversa: o descarte
 *   de um áudio pode chegar segundos depois, já com os callbacks da conversa seguinte. Por isso a
 *   citação carrega a conversa dela (30/11/2026).
 */
export function useMediaReplyQuote({ conversaId, replyTo, setReplyTo, nome, chat, composerRef }) {
  const replyToRef = useRef(replyTo);
  replyToRef.current = replyTo;
  const ctxRef = useRef(null);
  ctxRef.current = { conversaId, nome, chat };

  /** A conversa deste closure ainda é a da tela? Resposta da conversa B não cita no envio da A. */
  const mesmaConversa = useCallback(
    () => String(ctxRef.current?.conversaId ?? "") === String(conversaId ?? ""),
    [conversaId]
  );

  const lerCitacao = useCallback(() => {
    const msg = replyToRef.current;
    if (!msg || !mesmaConversa()) return null;
    const { nome: nomeAtual, chat: chatAtual } = ctxRef.current;
    const meta = buildReplyMetaForPersist(msg, nomeAtual, chatAtual);
    return meta ? { msg, meta, conversaId } : null;
  }, [conversaId, mesmaConversa]);

  const consumirCitacao = useCallback(
    (citacao) => {
      if (!citacao?.msg) return;
      // Ref já limpo: um 2.º envio antes do próximo render não repete a citação.
      if (replyToRef.current === citacao.msg) replyToRef.current = null;
      setReplyTo((atual) => (atual === citacao.msg ? null : atual));
    },
    [setReplyTo]
  );

  const devolverCitacao = useCallback(
    (citacao) => {
      if (!citacao?.msg || String(citacao.conversaId ?? "") !== String(ctxRef.current?.conversaId ?? "")) return;
      if (String(composerRef?.current?.getText?.() ?? "").trim()) return;
      setReplyTo((atual) => atual || citacao.msg);
    },
    [composerRef, setReplyTo]
  );

  return { lerCitacao, consumirCitacao, devolverCitacao };
}
