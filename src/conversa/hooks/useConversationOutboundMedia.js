import { useCallback } from "react";
import api from "../../api/http";
import { resolveUploadTimeoutMs } from "../../api/httpTimeouts";
import {
  classifyOutboundAxiosError,
  shouldShowOutboundToast,
  OUTBOUND_ERROR_KIND,
} from "../outboundSendError";
import { useConversaStore } from "../conversaStore";
import { scheduleAfterInitialPaint } from "../../chats/scheduleAfterInitialPaint";
import { MAX_DOCUMENTOS_LOTE_ENVIO, MAX_FOTOS_LOTE_ENVIO, STICKER_RECENTS_LIMIT } from "../conversaConstants";
import {
  isAudioFile,
  isVideoFile,
  isArquivoBloqueadoWhatsApp,
  mensagemArquivoBloqueadoWhatsApp,
  arquivoExcedeLimiteUpload,
  mensagemArquivoExcedeLimite,
  getAudioFilename,
  readRecentStickers,
  writeRecentStickers,
  toDataUrl,
  convertImageToWebp,
} from "../utils/conversaViewHelpers";
import {
  buildOptimisticOutgoingMessage,
  extractArquivoApiFailures,
  extractArquivoApiReconciliations,
  normalizeArquivoApiToMessage,
} from "../conversaOptimisticMessage";
import { OUTBOX_MODO_OFFLINE, OUTBOX_MODO_INCERTO } from "../offlineOutbox";
import { enqueueMediaOutboxItem, removeMediaOutboxItem } from "../mediaOutbox";
import { scheduleOutboxAutoFlush } from "../outboxAutoFlush";
import { audioTraceMarca, audioTraceFim } from "../composer/utils/audioSendTrace";
import { startUploadProgress } from "../uploadProgressStore";
import { saveReplyMeta } from "../replyMeta";

/**
 * Cancelado pelo X do anel (uploadProgressStore)? Só quando o próprio job abortou e o servidor
 * NÃO respondeu: abortar não é falta de rede nem envio incerto — não vai para a outbox, não
 * marca erro, não reenvia. Com resposta HTTP o servidor decidiu; segue o tratamento normal.
 */
function envioCanceladoPeloAtendente(uploadJob, err) {
  return uploadJob?.isCanceled?.() === true && !err?.response;
}

const TOAST_ENVIO_CANCELADO = { type: "info", variant: "snack", title: "Envio cancelado" };

/** Bolha local deste tempId (a tentativa anterior, num "Tentar novamente"). */
function acharBolhaPorTempId(tempId) {
  if (!tempId) return null;
  return (
    (useConversaStore.getState().mensagens || []).find(
      (m) => String(m?.tempId ?? m?.client_temp_id ?? "") === String(tempId)
    ) || null
  );
}

/** Citação no multipart: o mesmo objeto que o envio de texto manda no JSON. */
function anexarCitacaoAoFormData(formData, replyMeta) {
  if (replyMeta) formData.append("reply_meta", JSON.stringify(replyMeta));
}

/**
 * Depois da resposta do servidor: guarda a citação por id (mesmo reforço local do texto) e avisa
 * quando o WhatsApp não recebeu a citação — o arquivo foi, então é só informação.
 */
function concluirCitacaoDaMidia({ replyMeta, mensagemId, data, conversaId, showToast }) {
  if (!replyMeta) return;
  if (mensagemId != null) saveReplyMeta(conversaId, mensagemId, replyMeta);
  if (data?.citacao_enviada === false) {
    showToast({
      type: "info",
      title: "Enviado sem a citação",
      message: data?.aviso_whatsapp || "O WhatsApp não reconheceu a mensagem citada.",
    });
  }
}

/** "2 fotos enviadas. 1 falhou." — plural de verdade (antes "foto(s) enviada(s)... falhou(aram)"). */
function resumoEnvioParcial(ok, falhas, tipo) {
  const foto = tipo === "foto";
  const enviados = ok === 1
    ? `1 ${foto ? "foto enviada" : "documento enviado"}`
    : `${ok} ${foto ? "fotos enviadas" : "documentos enviados"}`;
  return `${enviados}. ${falhas} ${falhas === 1 ? "falhou" : "falharam"}.`;
}

/**
 * Persiste a mídia na outbox durável (IndexedDB) quando a falha é de rede/incerta — a
 * intenção de envio sobrevive a F5 e o auto-flush reenvia com o MESMO client_temp_id
 * (o backend deduplica; nunca duplica no WhatsApp). Fire-and-forget: a UI já mostrou
 * "verificando/aguardando" via applyOutboundSendFailure; se o IDB não aceitar (cota,
 * modo privado), o comportamento permanece o atual (retry manual em sessão).
 */
function persistirMidiaNaOutboxSeRetryavel({
  classified,
  persisted,
  tempId,
  conversaId,
  file,
  filename,
  tipoForcado,
  caption,
  audioMeta,
  conversa,
  criadoEm,
  replyMeta = null,
}) {
  if (!classified || persisted) return;
  const kindOffline = classified.kind === OUTBOUND_ERROR_KIND.OFFLINE;
  if (!kindOffline && classified.uncertain !== true) return;
  void enqueueMediaOutboxItem({
    tempId,
    conversaId,
    blob: file,
    filename,
    tipoForcado,
    caption,
    audioMeta,
    atendimentoId: conversa?.atendimento_id ?? null,
    clienteId: conversa?.cliente_id ?? null,
    phone: conversa?.telefone ?? null,
    criadoEm,
    replyMeta,
    modo: kindOffline ? OUTBOX_MODO_OFFLINE : OUTBOX_MODO_INCERTO,
  }).then((meta) => {
    if (meta) scheduleOutboxAutoFlush(classified.retryAfterMs ?? null);
  });
}

/**
 * Envio de mídia (arquivo único, lote fototeca/documentos, sticker).
 * Extraído verbatim de ConversaView — não altera FIFO, otimista nem timeouts.
 */
export function useConversationOutboundMedia({
  conversaId,
  conversa,
  user,
  podeEnviar,
  showToast,
  debugMessageBoundary,
  clearPending,
  garantirConversaAbertaParaEnvio,
  focusMessageInput,
  reconciliarMensagem,
  marcarMensagemTempErro,
  marcarMensagemEnvioIncerto,
  applyOutboundSendFailure,
  removerMensagemTemp,
  appendOutgoingOptimisticMessage,
  applyOutgoingStatusOptimistic,
  scheduleArquivoSendConsistencyCheck,
  setSendingTracked,
  refresh,
  handleDropFile,
  composerRef,
  arquivoEnvioInFlightRef,
  audioRetryFilesRef,
  enviarAudioQueueRef,
  shouldStickToBottomRef,
  pendingFile,
  pendingPreview,
  pendingCaption,
  pendingSendOptions,
  pendingConversaIdRef,
  pendingWorkFileRef,
  confirmSendLockRef,
  beginSearchResultSendTransition,
  lerCitacao,
  consumirCitacao,
}) {
  const handleEnviarArquivo = useCallback(
    async (file, opts = {}) => {
      // Áudio do composer: a bolha já nasceu no toque em "enviar" (estado "preparando"). Em
      // qualquer saída antecipada ela precisa sumir, senão ficaria órfã girando para sempre.
      const descartarPlaceholder = () => {
        if (!opts.placeholderTempId) return;
        removerMensagemTemp(opts.placeholderTempId);
        try {
          opts.placeholderRevert?.();
          opts.onPlaceholderDescartado?.();
        } catch {
          /* ignore */
        }
      };
      if (!file || !conversaId) {
        descartarPlaceholder();
        return;
      }
      if (isArquivoBloqueadoWhatsApp(file)) {
        descartarPlaceholder();
        showToast({
          type: "error",
          title: "Arquivo não permitido",
          message: mensagemArquivoBloqueadoWhatsApp(file),
        });
        clearPending();
        return;
      }
      // Feedback imediato: o middleware do backend rejeitaria com 400 depois do upload inteiro.
      if (arquivoExcedeLimiteUpload(file)) {
        descartarPlaceholder();
        showToast({
          type: "error",
          title: "Arquivo muito grande",
          message: mensagemArquivoExcedeLimite(file),
        });
        clearPending();
        return;
      }
      if (!podeEnviar) {
        descartarPlaceholder();
        showToast({
          type: "warning",
          title: "Conversa não assumida",
          message: "Clique em Assumir para enviar mensagens.",
        });
        clearPending();
        return;
      }
      /*
       * Citação (29/11/2026): decidida AQUI, antes de qualquer await — vale a resposta que estava
       * aberta no clique. `opts.replyMeta` vem do áudio (a bolha antecipada já consumiu a
       * resposta). No "Tentar novamente" vale a citação da tentativa anterior, nunca a resposta
       * aberta agora: ela é para outra mensagem.
       */
      const citacao =
        opts.reuseTempId || opts.replyMeta !== undefined ? null : lerCitacao?.() ?? null;
      const replyMeta =
        opts.replyMeta !== undefined
          ? opts.replyMeta || null
          : opts.reuseTempId
            ? acharBolhaPorTempId(opts.reuseTempId)?.reply_meta || null
            : citacao?.meta || null;
      const searchResultSendTransition = beginSearchResultSendTransition?.();
      const conversaAberta = await garantirConversaAbertaParaEnvio();
      if (!conversaAberta) {
        descartarPlaceholder();
        clearPending();
        return;
      }
      searchResultSendTransition?.afterConversationReady?.();
  
      const flightKey = `${conversaId}:${file?.name || "arquivo"}:${file?.size ?? 0}:${file?.lastModified ?? 0}`;
      if (arquivoEnvioInFlightRef.current.has(flightKey)) {
        descartarPlaceholder();
        return;
      }
      arquivoEnvioInFlightRef.current.add(flightKey);
  
      const legenda = String(opts.caption ?? "").trim();
      const isVideoSend = isVideoFile(file);
      // Predicado ANTIGO de "vídeo" (antes do conserto do .webm em isVideoFile, 26/11/2026):
      // a nota de voz do Chrome (audio/webm, `audio-*.webm`) contava como vídeo pela extensão
      // e por isso não travava o composer nem refazia a conversa após o envio. Vale SÓ para
      // esses dois pontos — classificação, prévia, outbox e `tipo` seguem os helpers corrigidos.
      const uploadEmSegundoPlano = isVideoSend || /\.webm$/i.test(file?.name || "");
      // Retry por item: reusa o tempId (⇒ mesmo client_temp_id) para o back-end deduplicar e
      // não gerar áudio duplicado. Remove a bolha de erro antiga antes de reanexar a nova (pending).
      const optimisticMsg = buildOptimisticOutgoingMessage({
        conversaId,
        file,
        caption: legenda,
        forceStickerType: opts.forceStickerType,
        forceVoiceType: opts.tipo === "voice" || opts.tipo === "ptt",
        tipo: opts.tipo,
        tempId: opts.reuseTempId || opts.placeholderTempId || undefined,
        replyMeta: replyMeta || undefined,
      });
      const tempId = optimisticMsg.tempId;
      if (opts.reuseTempId) removerMensagemTemp(opts.reuseTempId);
      // Retém o File de áudio para permitir reenvio por item em caso de falha (base do retry).
      // Só áudio: notas de voz são pequenas; outros anexos não entram para não segurar memória.
      const isAudioSend = opts.tipo === "voice" || opts.tipo === "audio" || isAudioFile(file);
      if (isAudioSend) {
        const prev = audioRetryFilesRef.current.get(tempId);
        audioRetryFilesRef.current.set(tempId, {
          file,
          tipo: opts.tipo || "voice",
          attempts: prev?.attempts || 0,
        });
      }
      debugMessageBoundary("send_media", {
        conversa_id: conversaId,
        atendimento_id: conversa?.atendimento_id ?? conversa?.atendimento?.id,
        cliente_id: conversa?.cliente_id ?? conversa?.cliente?.id,
        phone: conversa?.phone ?? conversa?.telefone ?? conversa?.cliente_telefone,
        message_id: tempId,
      });
      const revertOutgoingStatus = applyOutgoingStatusOptimistic();
      // Bolha "preparando" já na tela: completa-a no lugar (mesma posição, sem piscar). Se ela
      // sumiu (conversa trocada/recarregada), cai no caminho normal de anexar.
      const hidratouPlaceholder = opts.placeholderTempId
        ? useConversaStore.getState().hidratarMensagemTemp(tempId, {
            ...optimisticMsg,
            _audioPreparando: false,
          })
        : false;
      const revertModoSimples = hidratouPlaceholder
        ? typeof opts.placeholderRevert === "function"
          ? opts.placeholderRevert
          : null
        : appendOutgoingOptimisticMessage(optimisticMsg);
      audioTraceMarca(hidratouPlaceholder ? "bolha preparada completada" : "bolha otimista na store");
      consumirCitacao?.(citacao);
      clearPending();
  
      const formData = new FormData();
      const nomeArquivo = isAudioFile(file) ? getAudioFilename(file) : (file?.name || "arquivo");
      formData.append("file", file, nomeArquivo);
      if (opts.forceStickerType) {
        formData.append("tipo", "sticker");
      } else if (opts.tipo === "voice" || opts.tipo === "audio") {
        formData.append("tipo", opts.tipo);
      } else if (isVideoSend) {
        // Contrato explícito: impede MIME genérico de celular/browser de cair como documento.
        formData.append("tipo", "video");
      }
      if (opts.tipo === "voice" || opts.tipo === "audio" || isAudioFile(file)) {
        const audioDurationMs = Number(file?.__zaperpAudioDurationMs || 0);
        const audioElapsedMs = Number(file?.__zaperpAudioElapsedMs || 0);
        const audioBytes = Number(file?.__zaperpAudioBytes || file?.size || 0);
        const audioMime = String(file?.__zaperpAudioMimeType || file?.type || "").trim();
        if (Number.isFinite(audioDurationMs) && audioDurationMs > 0) {
          formData.append("audio_duration_ms", String(Math.round(audioDurationMs)));
        }
        if (Number.isFinite(audioElapsedMs) && audioElapsedMs > 0) {
          formData.append("audio_elapsed_ms", String(Math.round(audioElapsedMs)));
        }
        if (Number.isFinite(audioBytes) && audioBytes > 0) {
          formData.append("audio_blob_bytes", String(Math.round(audioBytes)));
        }
        if (audioMime) {
          formData.append("audio_recorded_mime", audioMime);
        }
      }
      if (legenda) {
        formData.append("caption", legenda);
      }
      anexarCitacaoAoFormData(formData, replyMeta);
      formData.append("client_temp_id", tempId);
      formData.append("conversa_id", String(conversaId));
      if (conversa?.atendimento_id != null) formData.append("atendimento_id", String(conversa.atendimento_id));
      if (conversa?.cliente_id != null) formData.append("cliente_id", String(conversa.cliente_id));
      if (conversa?.telefone != null) formData.append("phone", String(conversa.telefone));
  
      // ÁUDIO: grava a intenção na fila durável ANTES do POST. Até aqui a mídia só era
      // persistida depois de uma falha — um F5, o fechamento da aba ou o encerramento do app com
      // o upload em andamento (ou com o áudio esperando atrás de outro) perdia a gravação sem
      // rastro, e áudio não tem como ser "digitado de novo". O item sai da fila na resposta.
      const tipoForcadoEnvio = opts.forceStickerType
        ? "sticker"
        : opts.tipo === "voice" || opts.tipo === "audio"
          ? opts.tipo
          : isVideoSend
            ? "video"
            : null;
      const audioMetaEnvio = isAudioSend
        ? {
            durationMs: Number(file?.__zaperpAudioDurationMs || 0),
            elapsedMs: Number(file?.__zaperpAudioElapsedMs || 0),
            bytes: Number(file?.__zaperpAudioBytes || file?.size || 0),
            mime: String(file?.__zaperpAudioMimeType || file?.type || ""),
          }
        : null;
      const preGravado = isAudioSend
        ? enqueueMediaOutboxItem({
            tempId,
            conversaId,
            blob: file,
            filename: nomeArquivo,
            tipoForcado: tipoForcadoEnvio,
            caption: legenda,
            audioMeta: audioMetaEnvio,
            atendimentoId: conversa?.atendimento_id ?? null,
            clienteId: conversa?.cliente_id ?? null,
            phone: conversa?.telefone ?? null,
            criadoEm: optimisticMsg.criado_em,
            replyMeta,
            modo: OUTBOX_MODO_INCERTO,
            emVooMs: resolveUploadTimeoutMs(file) + 15_000,
          }).catch(() => null)
        : Promise.resolve(null);
      const removerPreGravado = () => {
        if (isAudioSend) void preGravado.then(() => removeMediaOutboxItem(tempId)).catch(() => {});
      };

      // Áudios consecutivos precisam aparecer imediatamente, mas devem chegar ao back-end em FIFO.
      // A bolha otimista já foi anexada acima; somente o POST aguarda o upload anterior.
      let releaseAudioUpload = null;
      if (opts.enqueueAudio) {
        const previousAudioUpload = enviarAudioQueueRef.current.catch(() => {});
        enviarAudioQueueRef.current = new Promise((resolve) => {
          releaseAudioUpload = resolve;
        });
        await previousAudioUpload;
      }
  
      // Vídeos grandes continuam em background sem bloquear o composer inteiro.
      // A bolha otimista + lock por arquivo já impedem duplo envio do mesmo vídeo.
      if (!uploadEmSegundoPlano) setSendingTracked(true);
      // Anel de progresso + X para cancelar na bolha (foto/vídeo/documento). Áudio e figurinha
      // ficam de fora: nota de voz segue exatamente o caminho de antes (sem signal/progresso).
      const uploadJob = !isAudioSend && !opts.forceStickerType ? startUploadProgress(tempId) : null;
      try {
        audioTraceMarca("upload começou");
        const { data } = await api.post(`/chats/${conversaId}/arquivo`, formData, {
          timeout: resolveUploadTimeoutMs(file),
          skipGlobalNetworkToast: true,
          skipGlobal500Toast: true,
          ...(uploadJob ? { signal: uploadJob.signal, onUploadProgress: uploadJob.onUploadProgress } : {}),
        });
  
        audioTraceFim("servidor respondeu");
        const reconciliations = extractArquivoApiReconciliations(data, conversaId, [tempId]);
        if (reconciliations.length) {
          reconciliations.forEach(({ tempId: tid, realMsg }) => reconciliarMensagem(tid, realMsg));
        } else {
          const realMsg = normalizeArquivoApiToMessage(data, conversaId);
          if (realMsg?.id != null || realMsg?.whatsapp_id) {
            reconciliarMensagem(tempId, realMsg);
          }
        }
        concluirCitacaoDaMidia({
          replyMeta,
          mensagemId: reconciliations[0]?.realMsg?.id ?? data?.id ?? null,
          data,
          conversaId,
          showToast,
        });
        if (
          !opts.waitSocketOnly &&
          reconciliations.length === 0 &&
          (!data?.id || Number(data?.conversa_id) !== Number(conversaId))
        ) {
          const targetId = conversaId;
          scheduleAfterInitialPaint(() => {
            const st = useConversaStore.getState();
            if (String(st.selectedId) !== String(targetId)) return;
            void st.refresh({ silent: true });
          }, 400);
        }
        const knownIds = [
          data?.id,
          ...(Array.isArray(data?.ids) ? data.ids : []),
          ...(Array.isArray(data?.results) ? data.results.map((r) => r?.id) : []),
        ];
        scheduleArquivoSendConsistencyCheck(conversaId, [tempId], {
          knownIds,
          // O status chega por socket. Refazer toda a conversa após 2,6 s durante um
          // upload de vídeo era a principal fonte de pulo/travada visual.
          skipPendingStatusRefresh: uploadEmSegundoPlano,
        });
        // Enviado (persistido no back-end): não precisa mais reter o File para retry.
        if (isAudioSend) audioRetryFilesRef.current.delete(tempId);
        removerPreGravado();
        searchResultSendTransition?.afterSendAccepted?.();
      } catch (err) {
        revertModoSimples?.();
        revertOutgoingStatus?.();
        // X do anel: antes de qualquer classificação (o classificador trataria o abort como
        // "incerto" e a mídia iria para a outbox). Mesma limpeza de uma bolha descartada.
        if (envioCanceladoPeloAtendente(uploadJob, err)) {
          removerMensagemTemp(tempId);
          removerPreGravado();
          showToast(TOAST_ENVIO_CANCELADO);
          return;
        }
        const persistedFailure = Array.isArray(err?.response?.data?.results)
          ? err.response.data.results.find(
              (row) =>
                row?.persisted === true &&
                row?.id != null &&
                String(row?.client_temp_id ?? "") === String(tempId)
            )
          : null;
        const classified = applyOutboundSendFailure(tempId, err, {
          toastTitle: "Falha ao enviar",
          mensagemId: persistedFailure?.id ?? null,
          media: true,
        });
        // Falha de rede/incerta: regrava o item (encerra a janela "em voo") para a fila assumir.
        // Recusa definitiva ou falha já registrada no servidor: tira o item pré-gravado da fila.
        const vaiParaFila =
          persistedFailure?.id == null &&
          (classified?.kind === OUTBOUND_ERROR_KIND.OFFLINE || classified?.uncertain === true);
        if (!vaiParaFila) removerPreGravado();
        // Áudio recusado sem linha no servidor (ex.: 422 de conversão, 403 antes de assumir):
        // sem id não havia como reenviar e a gravação se perdia. O File continua retido em
        // audioRetryFilesRef; a marca libera o "Tentar novamente" da bolha para reenviá-lo.
        if (isAudioSend && !vaiParaFila && persistedFailure?.id == null) {
          marcarMensagemTempErro(tempId, {
            erro_mensagem: classified?.message || undefined,
            retry_local: true,
          });
        }
        void preGravado.then(() =>
          persistirMidiaNaOutboxSeRetryavel({
            classified,
            persisted: persistedFailure?.id != null,
            tempId,
            conversaId,
            file,
            filename: nomeArquivo,
            tipoForcado: opts.forceStickerType
              ? "sticker"
              : opts.tipo === "voice" || opts.tipo === "audio"
                ? opts.tipo
                : isVideoSend
                  ? "video"
                  : null,
            caption: legenda,
            audioMeta: isAudioSend
              ? {
                  durationMs: Number(file?.__zaperpAudioDurationMs || 0),
                  elapsedMs: Number(file?.__zaperpAudioElapsedMs || 0),
                  bytes: Number(file?.__zaperpAudioBytes || file?.size || 0),
                  mime: String(file?.__zaperpAudioMimeType || file?.type || ""),
                }
              : null,
            conversa,
            criadoEm: optimisticMsg.criado_em,
            replyMeta,
          })
        );
        // Mantém o File retido apenas durante esta sessão; o botão de retry usa o mensagem_id
        // persistido e o arquivo salvo no servidor.
        if (isAudioSend) {
          const entry = audioRetryFilesRef.current.get(tempId);
          if (entry) entry.attempts = (entry.attempts || 0) + 1;
        }
      } finally {
        uploadJob?.finish();
        releaseAudioUpload?.();
        arquivoEnvioInFlightRef.current.delete(flightKey);
        if (!uploadEmSegundoPlano) setSendingTracked(false);
        focusMessageInput();
      }
    },
    [
      conversaId,
      conversa,
      debugMessageBoundary,
      showToast,
      clearPending,
      podeEnviar,
      garantirConversaAbertaParaEnvio,
      focusMessageInput,
      reconciliarMensagem,
      marcarMensagemTempErro,
      applyOutboundSendFailure,
      removerMensagemTemp,
      appendOutgoingOptimisticMessage,
      applyOutgoingStatusOptimistic,
      scheduleArquivoSendConsistencyCheck,
      setSendingTracked,
      beginSearchResultSendTransition,
      lerCitacao,
      consumirCitacao,
    ]
  );
  
  const handleFileInputChange = useCallback(
    (e) => {
      const file = e.target.files?.[0];
      if (!file) {
        e.target.value = "";
        return;
      }
      handleDropFile(file);
      e.target.value = "";
    },
    [handleDropFile]
  );
  
  const handleCameraInputChange = useCallback(
    (e) => {
      const file = e.target.files?.[0];
      if (!file) {
        e.target.value = "";
        return;
      }
      handleDropFile(file);
      e.target.value = "";
    },
    [handleDropFile]
  );
  
  const handleFototecaInputChange = useCallback(
    async (e) => {
      let files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = "";
      if (!files.length || !conversaId) return;
      // Um arquivo acima do teto (32 MB foto / 128 MB vídeo) faz o middleware do backend
      // rejeitar o LOTE INTEIRO com 400 — nenhuma das outras fotos sairia. Filtra e envia o resto.
      const grandes = files.filter((f) => arquivoExcedeLimiteUpload(f));
      if (grandes.length) {
        showToast({
          type: "warning",
          title: "Arquivo muito grande",
          message:
            grandes.length === files.length
              ? mensagemArquivoExcedeLimite(grandes[0])
              : `${grandes.length === 1 ? "1 arquivo acima do limite (32 MB foto / 128 MB vídeo) não será enviado" : `${grandes.length} arquivos acima do limite (32 MB foto / 128 MB vídeo) não serão enviados`}. Os demais seguem normalmente.`,
        });
        files = files.filter((f) => !arquivoExcedeLimiteUpload(f));
        if (!files.length) return;
      }
      // Acima do máximo o backend rejeita o lote inteiro (400) — corta aqui e avisa.
      if (files.length > MAX_FOTOS_LOTE_ENVIO) {
        showToast({
          type: "warning",
          title: "Limite de fotos",
          message: `Selecione no máximo ${MAX_FOTOS_LOTE_ENVIO} fotos por vez. Apenas as primeiras ${MAX_FOTOS_LOTE_ENVIO} serão enviadas.`,
        });
        files = files.slice(0, MAX_FOTOS_LOTE_ENVIO);
      }
      // Uma foto só => tela de confirmação com legenda/editor, igual ao documento e ao
      // arrastar-e-soltar (mesma regra de `handleIncomingFiles`). Antes a galeria era o
      // ÚNICO caminho que disparava direto para o cliente: anexou errado, já foi, sem
      // chance de revisar nem legendar (auditoria 10/10/2026). Lote segue em lote.
      if (files.length === 1) {
        handleDropFile(files[0]);
        return;
      }
      if (!podeEnviar) {
        showToast({
          type: "warning",
          title: "Conversa não assumida",
          message: "Clique em Assumir para enviar mensagens.",
        });
        return;
      }
      // Lote: a citação vai só no 1.º arquivo (o backend aplica a mesma regra).
      const citacao = lerCitacao?.() ?? null;
      const replyMeta = citacao?.meta || null;
      const searchResultSendTransition = beginSearchResultSendTransition?.();
      const conversaAberta = await garantirConversaAbertaParaEnvio();
      if (!conversaAberta) return;
      searchResultSendTransition?.afterConversationReady?.();
      const tempIds = [];
      shouldStickToBottomRef.current = true;
      const revertOutgoingStatus = applyOutgoingStatusOptimistic();
      let revertModoSimples = null;
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const optimisticMsg = buildOptimisticOutgoingMessage({
          conversaId,
          file: f,
          replyMeta: i === 0 ? replyMeta || undefined : undefined,
        });
        tempIds.push(optimisticMsg.tempId);
        debugMessageBoundary("send_media", {
          conversa_id: conversaId,
          atendimento_id: conversa?.atendimento_id ?? conversa?.atendimento?.id,
          cliente_id: conversa?.cliente_id ?? conversa?.cliente?.id,
          phone: conversa?.phone ?? conversa?.telefone ?? conversa?.cliente_telefone,
          message_id: optimisticMsg.tempId,
        });
        const modoRevert = appendOutgoingOptimisticMessage(optimisticMsg, { bumpList: i === files.length - 1 });
        if (modoRevert) revertModoSimples = modoRevert;
      }
      consumirCitacao?.(citacao);
  
      const formData = new FormData();
      for (let i = 0; i < files.length; i++) {
        formData.append("file", files[i]);
      }
      anexarCitacaoAoFormData(formData, replyMeta);
      formData.append("client_temp_ids", JSON.stringify(tempIds));
      formData.append("conversa_id", String(conversaId));
      if (conversa?.atendimento_id != null) formData.append("atendimento_id", String(conversa.atendimento_id));
      if (conversa?.cliente_id != null) formData.append("cliente_id", String(conversa.cliente_id));
      if (conversa?.telefone != null) formData.append("phone", String(conversa.telefone));
      setSendingTracked(true);
      // Lote = um pedido só: todas as bolhas do lote mostram o mesmo anel e o X cancela o lote.
      const uploadJob = startUploadProgress(tempIds);
      try {
        const batchBytes = files.reduce((sum, f) => sum + (Number(f?.size) || 0), 0);
        const { data } = await api.post(`/chats/${conversaId}/arquivo`, formData, {
          timeout: resolveUploadTimeoutMs(batchBytes),
          skipGlobalNetworkToast: true,
          skipGlobal500Toast: true,
          signal: uploadJob.signal,
          onUploadProgress: uploadJob.onUploadProgress,
        });
        const reconciliations = extractArquivoApiReconciliations(data, conversaId, tempIds);
        reconciliations.forEach(({ tempId, realMsg }) => reconciliarMensagem(tempId, realMsg));
        concluirCitacaoDaMidia({
          replyMeta,
          // Só o 1.º do lote leva a citação; se ele falhou, não há id onde guardá-la.
          mensagemId:
            reconciliations.find((r) => String(r.tempId) === String(tempIds[0]))?.realMsg?.id ?? null,
          data,
          conversaId,
          showToast,
        });
  
        const failures = extractArquivoApiFailures(data, tempIds);
        failures.forEach(({ tempId, error }) =>
          marcarMensagemTempErro(tempId, { erro_mensagem: error })
        );
  
        const reconciledTempIds = new Set(reconciliations.map((r) => String(r.tempId)));
        const failedTempIds = new Set(failures.map((f) => String(f.tempId)));
        const pendingTempIds = tempIds.filter(
          (tid) => !reconciledTempIds.has(String(tid)) && !failedTempIds.has(String(tid))
        );
  
        if (pendingTempIds.length > 0) {
          const targetId = conversaId;
          scheduleAfterInitialPaint(() => {
            const st = useConversaStore.getState();
            if (String(st.selectedId) !== String(targetId)) return;
            void st.refresh({ silent: true });
          }, 400);
        }
        const knownIds = [
          data?.id,
          ...(Array.isArray(data?.ids) ? data.ids : []),
          ...(Array.isArray(data?.results) ? data.results.map((r) => r?.id) : []),
        ];
        const tempIdsToCheck = tempIds.filter((tid) => !failedTempIds.has(String(tid)));
        if (tempIdsToCheck.length > 0) {
          scheduleArquivoSendConsistencyCheck(conversaId, tempIdsToCheck, { knownIds });
        }
  
        if (failures.length > 0) {
          const okCount = reconciliations.length;
          showToast({
            type: okCount > 0 ? "warning" : "error",
            title: okCount > 0 ? "Envio parcial" : "Falha ao enviar",
            message:
              okCount > 0
                ? resumoEnvioParcial(okCount, failures.length, "foto")
                : failures[0]?.error || "Não foi possível enviar as fotos. Tente novamente.",
          });
        }
        searchResultSendTransition?.afterSendAccepted?.();
      } catch (err) {
        revertModoSimples?.();
        revertOutgoingStatus?.();
        // X do anel: o lote inteiro sai da tela; nada de outbox, erro ou refresh.
        if (envioCanceladoPeloAtendente(uploadJob, err)) {
          tempIds.forEach((tid) => removerMensagemTemp(tid));
          showToast(TOAST_ENVIO_CANCELADO);
          return;
        }
        const is403 = err?.response?.status === 403;
        const apiMsg = err?.response?.data?.error;
        const partialFailures = extractArquivoApiFailures(err?.response?.data, tempIds);
        if (partialFailures.length) {
          const reconciliations = extractArquivoApiReconciliations(err?.response?.data, conversaId, tempIds);
          reconciliations.forEach(({ tempId, realMsg }) => reconciliarMensagem(tempId, realMsg));
          partialFailures.forEach(({ tempId, error }) =>
            marcarMensagemTempErro(tempId, { erro_mensagem: error })
          );
          showToast({
            type: reconciliations.length > 0 ? "warning" : "error",
            title: reconciliations.length > 0 ? "Envio parcial" : is403 ? "Acesso restrito" : "Falha ao enviar",
            message:
              reconciliations.length > 0
                ? resumoEnvioParcial(reconciliations.length, partialFailures.length, "foto")
                : apiMsg || (is403 ? "Assuma a conversa antes de enviar mensagens." : "Não foi possível enviar as fotos. Tente novamente."),
          });
        } else {
          const classified = classifyOutboundAxiosError(err, { media: true });
          tempIds.forEach((tid) => {
            if (classified.uncertain) {
              marcarMensagemEnvioIncerto(tid, { erro_mensagem: classified.message });
            } else {
              marcarMensagemTempErro(tid, { erro_mensagem: classified.message });
            }
          });
          files.forEach((f, i) =>
            persistirMidiaNaOutboxSeRetryavel({
              classified,
              persisted: false,
              tempId: tempIds[i],
              conversaId,
              file: f,
              filename: f?.name || "foto",
              tipoForcado: null,
              caption: "",
              audioMeta: null,
              conversa,
              criadoEm: null,
              replyMeta: i === 0 ? replyMeta : null,
            })
          );
          if (classified.uncertain) void refresh({ silent: true });
          if (shouldShowOutboundToast(`batch-fotos-${conversaId}-${classified.kind}`)) {
            showToast({
              type: classified.uncertain ? "warning" : "error",
              title: classified.uncertain
                ? classified.kind === OUTBOUND_ERROR_KIND.TIMEOUT
                  ? "Demora no envio"
                  : "Sem conexão"
                : is403
                  ? "Acesso restrito"
                  : "Falha ao enviar",
              message: classified.message,
            });
          }
        }
      } finally {
        uploadJob.finish();
        setSendingTracked(false);
        focusMessageInput();
      }
    },
    [
      conversaId,
      conversa,
      debugMessageBoundary,
      podeEnviar,
      showToast,
      handleDropFile,
      garantirConversaAbertaParaEnvio,
      focusMessageInput,
      marcarMensagemTempErro,
      marcarMensagemEnvioIncerto,
      removerMensagemTemp,
      refresh,
      reconciliarMensagem,
      appendOutgoingOptimisticMessage,
      applyOutgoingStatusOptimistic,
      scheduleArquivoSendConsistencyCheck,
      setSendingTracked,
      beginSearchResultSendTransition,
      lerCitacao,
      consumirCitacao,
    ]
  );

  const handleIncomingFiles = useCallback(
    async (incomingFiles) => {
      let files = Array.from(incomingFiles || []).filter(Boolean);
      if (!files.length || !conversaId) return;
  
      const blocked = files.filter((f) => isArquivoBloqueadoWhatsApp(f));
      if (blocked.length) {
        showToast({
          type: "error",
          title: "Arquivo não permitido",
          message: mensagemArquivoBloqueadoWhatsApp(blocked[0]),
        });
        files = files.filter((f) => !isArquivoBloqueadoWhatsApp(f));
        if (!files.length) return;
      }

      // Mesmo motivo da fototeca: um arquivo acima do teto derruba o lote inteiro no backend.
      const grandes = files.filter((f) => arquivoExcedeLimiteUpload(f));
      if (grandes.length) {
        showToast({
          type: "warning",
          title: "Arquivo muito grande",
          message:
            grandes.length === files.length
              ? mensagemArquivoExcedeLimite(grandes[0])
              : `${grandes.length === 1 ? "1 arquivo acima do limite de 32 MB não será enviado" : `${grandes.length} arquivos acima do limite de 32 MB não serão enviados`}. Os demais seguem normalmente.`,
        });
        files = files.filter((f) => !arquivoExcedeLimiteUpload(f));
        if (!files.length) return;
      }
  
      if (files.length > MAX_DOCUMENTOS_LOTE_ENVIO) {
        showToast({
          type: "warning",
          title: "Limite de documentos",
          message: `Selecione no máximo ${MAX_DOCUMENTOS_LOTE_ENVIO} documentos por vez. Apenas os primeiros ${MAX_DOCUMENTOS_LOTE_ENVIO} serão enviados.`,
        });
        files = files.slice(0, MAX_DOCUMENTOS_LOTE_ENVIO);
      }
  
      if (files.length === 1) {
        handleDropFile(files[0]);
        return;
      }

      clearPending();

      if (!podeEnviar) {
        showToast({
          type: "warning",
          title: "Conversa não assumida",
          message: "Clique em Assumir para enviar mensagens.",
        });
        return;
      }
  
      // Lote: a citação vai só no 1.º arquivo (o backend aplica a mesma regra).
      const citacao = lerCitacao?.() ?? null;
      const replyMeta = citacao?.meta || null;
      const searchResultSendTransition = beginSearchResultSendTransition?.();
      const conversaAberta = await garantirConversaAbertaParaEnvio();
      if (!conversaAberta) return;
      searchResultSendTransition?.afterConversationReady?.();
      const tempIds = [];
      shouldStickToBottomRef.current = true;
      const revertOutgoingStatus = applyOutgoingStatusOptimistic();
      let revertModoSimples = null;
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const optimisticMsg = buildOptimisticOutgoingMessage({
          conversaId,
          file: f,
          replyMeta: i === 0 ? replyMeta || undefined : undefined,
        });
        tempIds.push(optimisticMsg.tempId);
        debugMessageBoundary("send_media", {
          conversa_id: conversaId,
          atendimento_id: conversa?.atendimento_id ?? conversa?.atendimento?.id,
          cliente_id: conversa?.cliente_id ?? conversa?.cliente?.id,
          phone: conversa?.phone ?? conversa?.telefone ?? conversa?.cliente_telefone,
          message_id: optimisticMsg.tempId,
        });
        const modoRevert = appendOutgoingOptimisticMessage(optimisticMsg, { bumpList: i === files.length - 1 });
        if (modoRevert) revertModoSimples = modoRevert;
      }
      consumirCitacao?.(citacao);
  
      const formData = new FormData();
      for (let i = 0; i < files.length; i++) {
        formData.append("file", files[i]);
      }
      anexarCitacaoAoFormData(formData, replyMeta);
      formData.append("client_temp_ids", JSON.stringify(tempIds));
      formData.append("conversa_id", String(conversaId));
      if (conversa?.atendimento_id != null) formData.append("atendimento_id", String(conversa.atendimento_id));
      if (conversa?.cliente_id != null) formData.append("cliente_id", String(conversa.cliente_id));
      if (conversa?.telefone != null) formData.append("phone", String(conversa.telefone));
      setSendingTracked(true);
      // Lote = um pedido só: todas as bolhas do lote mostram o mesmo anel e o X cancela o lote.
      const uploadJob = startUploadProgress(tempIds);
      try {
        const batchBytes = files.reduce((sum, f) => sum + (Number(f?.size) || 0), 0);
        const { data } = await api.post(`/chats/${conversaId}/arquivo`, formData, {
          timeout: resolveUploadTimeoutMs(batchBytes),
          skipGlobalNetworkToast: true,
          skipGlobal500Toast: true,
          signal: uploadJob.signal,
          onUploadProgress: uploadJob.onUploadProgress,
        });
        const reconciliations = extractArquivoApiReconciliations(data, conversaId, tempIds);
        reconciliations.forEach(({ tempId, realMsg }) => reconciliarMensagem(tempId, realMsg));
        concluirCitacaoDaMidia({
          replyMeta,
          // Só o 1.º do lote leva a citação; se ele falhou, não há id onde guardá-la.
          mensagemId:
            reconciliations.find((r) => String(r.tempId) === String(tempIds[0]))?.realMsg?.id ?? null,
          data,
          conversaId,
          showToast,
        });
  
        const failures = extractArquivoApiFailures(data, tempIds);
        failures.forEach(({ tempId, error }) =>
          marcarMensagemTempErro(tempId, { erro_mensagem: error })
        );
  
        const reconciledTempIds = new Set(reconciliations.map((r) => String(r.tempId)));
        const failedTempIds = new Set(failures.map((f) => String(f.tempId)));
        const pendingTempIds = tempIds.filter(
          (tid) => !reconciledTempIds.has(String(tid)) && !failedTempIds.has(String(tid))
        );
  
        if (pendingTempIds.length > 0) {
          const targetId = conversaId;
          scheduleAfterInitialPaint(() => {
            const st = useConversaStore.getState();
            if (String(st.selectedId) !== String(targetId)) return;
            void st.refresh({ silent: true });
          }, 400);
        }
        const knownIds = [
          data?.id,
          ...(Array.isArray(data?.ids) ? data.ids : []),
          ...(Array.isArray(data?.results) ? data.results.map((r) => r?.id) : []),
        ];
        const tempIdsToCheck = tempIds.filter((tid) => !failedTempIds.has(String(tid)));
        if (tempIdsToCheck.length > 0) {
          scheduleArquivoSendConsistencyCheck(conversaId, tempIdsToCheck, { knownIds });
        }
  
        if (failures.length > 0) {
          const okCount = reconciliations.length;
          showToast({
            type: okCount > 0 ? "warning" : "error",
            title: okCount > 0 ? "Envio parcial" : "Falha ao enviar",
            message:
              okCount > 0
                ? resumoEnvioParcial(okCount, failures.length, "documento")
                : failures[0]?.error || "Não foi possível enviar os documentos. Tente novamente.",
          });
        }
        searchResultSendTransition?.afterSendAccepted?.();
      } catch (err) {
        revertModoSimples?.();
        revertOutgoingStatus?.();
        // X do anel: o lote inteiro sai da tela; nada de outbox, erro ou refresh.
        if (envioCanceladoPeloAtendente(uploadJob, err)) {
          tempIds.forEach((tid) => removerMensagemTemp(tid));
          showToast(TOAST_ENVIO_CANCELADO);
          return;
        }
        const is403 = err?.response?.status === 403;
        const apiMsg = err?.response?.data?.error;
        const partialFailures = extractArquivoApiFailures(err?.response?.data, tempIds);
        if (partialFailures.length) {
          const reconciliations = extractArquivoApiReconciliations(err?.response?.data, conversaId, tempIds);
          reconciliations.forEach(({ tempId, realMsg }) => reconciliarMensagem(tempId, realMsg));
          partialFailures.forEach(({ tempId, error }) =>
            marcarMensagemTempErro(tempId, { erro_mensagem: error })
          );
          showToast({
            type: reconciliations.length > 0 ? "warning" : "error",
            title: reconciliations.length > 0 ? "Envio parcial" : is403 ? "Acesso restrito" : "Falha ao enviar",
            message:
              reconciliations.length > 0
                ? resumoEnvioParcial(reconciliations.length, partialFailures.length, "documento")
                : apiMsg || (is403 ? "Assuma a conversa antes de enviar mensagens." : "Não foi possível enviar os documentos. Tente novamente."),
          });
        } else {
          const classified = classifyOutboundAxiosError(err, { media: true });
          tempIds.forEach((tid) => {
            if (classified.uncertain) {
              marcarMensagemEnvioIncerto(tid, { erro_mensagem: classified.message });
            } else {
              marcarMensagemTempErro(tid, { erro_mensagem: classified.message });
            }
          });
          files.forEach((f, i) =>
            persistirMidiaNaOutboxSeRetryavel({
              classified,
              persisted: false,
              tempId: tempIds[i],
              conversaId,
              file: f,
              filename: f?.name || "arquivo",
              tipoForcado: null,
              caption: "",
              audioMeta: null,
              conversa,
              criadoEm: null,
              replyMeta: i === 0 ? replyMeta : null,
            })
          );
          if (classified.uncertain) void refresh({ silent: true });
          if (shouldShowOutboundToast(`batch-docs-${conversaId}-${classified.kind}`)) {
            showToast({
              type: classified.uncertain ? "warning" : "error",
              title: classified.uncertain
                ? classified.kind === OUTBOUND_ERROR_KIND.TIMEOUT
                  ? "Demora no envio"
                  : "Sem conexão"
                : is403
                  ? "Acesso restrito"
                  : "Falha ao enviar",
              message: classified.message,
            });
          }
        }
      } finally {
        uploadJob.finish();
        setSendingTracked(false);
        focusMessageInput();
      }
    },
    [
      conversaId,
      conversa,
      debugMessageBoundary,
      podeEnviar,
      showToast,
      handleDropFile,
      clearPending,
      garantirConversaAbertaParaEnvio,
      focusMessageInput,
      marcarMensagemTempErro,
      marcarMensagemEnvioIncerto,
      removerMensagemTemp,
      refresh,
      reconciliarMensagem,
      appendOutgoingOptimisticMessage,
      applyOutgoingStatusOptimistic,
      scheduleArquivoSendConsistencyCheck,
      setSendingTracked,
      beginSearchResultSendTransition,
      lerCitacao,
      consumirCitacao,
    ]
  );

  const handleDocumentInputChange = useCallback(
    async (e) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = "";
      await handleIncomingFiles(files);
    },
    [handleIncomingFiles]
  );
  
  const handleConfirmSendFile = useCallback(async () => {
    if (!pendingFile || confirmSendLockRef.current) return;
    if (pendingConversaIdRef.current && String(pendingConversaIdRef.current) !== String(conversaId)) {
      clearPending();
      return;
    }
    confirmSendLockRef.current = true;
    try {
      const captionToSend = pendingCaption;
      await handleEnviarArquivo(pendingFile, { ...pendingSendOptions, caption: captionToSend });
    } finally {
      confirmSendLockRef.current = false;
    }
  }, [pendingFile, pendingCaption, pendingSendOptions, conversaId, clearPending, handleEnviarArquivo]);
  
  const handleConfirmSendImageMobile = useCallback(
    async ({
      sendAsOriginal,
      unedited,
      croppedAreaPixels,
      fileName,
      mimeType,
      imageSrc,
      filterId,
      strokes,
    }) => {
      if (!pendingFile || !pendingPreview || confirmSendLockRef.current) return;
      if (pendingConversaIdRef.current && String(pendingConversaIdRef.current) !== String(conversaId)) {
        clearPending();
        return;
      }
      confirmSendLockRef.current = true;
      try {
        const captionToSend = pendingCaption;
        const sourceUrl = imageSrc || pendingPreview;
        // "Original" envia o arquivo como veio da câmera/galeria (`pendingFile`,
        // que nunca é trocado); os demais caminhos partem da cópia de trabalho
        // quando ela existe (foto grande da galeria).
        const workFile = pendingWorkFileRef?.current || pendingFile;
        let fileToSend = sendAsOriginal ? pendingFile : workFile;

        if (!sendAsOriginal) {
          const { exportEditedImageFile, getImageSendFilterCss } = await import(
            "../utils/imageCropExport.js"
          );
          const filterCss = getImageSendFilterCss(filterId);
          const hasDraw = Array.isArray(strokes) && strokes.length > 0;
          const hasFilter = filterCss && filterCss !== "none";
          const rotated = sourceUrl !== pendingPreview;
          // Sem corte, filtro, traço ou rotação o arquivo preparado JÁ é o
          // final: reencodar aqui só gastava 0,5–2 s e perdia qualidade. Antes
          // o export rodava sempre, porque `croppedAreaPixels` vem preenchido
          // com o quadro inteiro desde o onLoad da foto.
          const needsExport = unedited === true ? false : hasDraw || hasFilter || rotated || !!croppedAreaPixels;
          if (needsExport) {
            fileToSend = await exportEditedImageFile({
              imageSrc: sourceUrl,
              pixelCrop: croppedAreaPixels,
              filterCss,
              strokes: hasDraw ? strokes : [],
              fileName: fileName || workFile.name,
              mimeType: mimeType || workFile.type,
            });
          }
        }
        await handleEnviarArquivo(fileToSend, { ...pendingSendOptions, caption: captionToSend });
      } finally {
        confirmSendLockRef.current = false;
      }
    },
    [
      pendingFile,
      pendingPreview,
      pendingCaption,
      pendingSendOptions,
      pendingWorkFileRef,
      conversaId,
      clearPending,
      handleEnviarArquivo,
    ]
  );
  
  const persistRecentSticker = useCallback(
    async (file) => {
      try {
        const dataUrl = await toDataUrl(file);
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const item = {
          id,
          name: file.name || "figurinha",
          mimeType: file.type || "image/webp",
          dataUrl,
          ts: Date.now(),
        };
        const current = readRecentStickers(user);
        const next = [item, ...current.filter((x) => x?.dataUrl !== dataUrl)].slice(0, STICKER_RECENTS_LIMIT);
        writeRecentStickers(user, next);
      } catch {
        /* ignore */
      }
    },
    [user]
  );
  
  const sendStickerFile = useCallback(
    async (inputFile) => {
      if (!inputFile || !conversaId) return;
      try {
        let fileToSend = inputFile;
        const type = String(inputFile.type || "").toLowerCase();
        const shouldConvert = type.startsWith("image/") && type !== "image/webp" && !type.includes("gif");
        if (shouldConvert) {
          try {
            fileToSend = await convertImageToWebp(inputFile);
          } catch {
            fileToSend = inputFile;
          }
        }
        await handleEnviarArquivo(fileToSend, { forceStickerType: true, waitSocketOnly: true });
        await persistRecentSticker(fileToSend);
        composerRef.current?.closePanels?.();
      } catch {
        /* toast já tratado no envio */
      }
    },
    [conversaId, handleEnviarArquivo, persistRecentSticker]
  );
  
  const handleStickerInputChange = useCallback(
    async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      await sendStickerFile(file);
    },
    [sendStickerFile]
  );
  
  return {
    handleEnviarArquivo,
    handleFileInputChange,
    handleCameraInputChange,
    handleFototecaInputChange,
    handleIncomingFiles,
    handleDocumentInputChange,
    handleConfirmSendFile,
    handleConfirmSendImageMobile,
    persistRecentSticker,
    sendStickerFile,
    handleStickerInputChange,
  };
}
