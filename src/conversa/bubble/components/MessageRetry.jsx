import { buildAudioRetryPayload, buildRetryPayload } from "../utils/bubbleRetry";

/**
 * `aceitoPeloProvedor`: o WhatsApp já havia aceitado e identificado a mensagem (há
 * whatsapp_id) e o erro veio de NÓS desistirmos de esperar a confirmação, não de uma recusa.
 * Nesse caso a mensagem provavelmente FOI entregue — anunciar "não foi possível enviar" leva
 * o atendente a reenviar e duplicar no cliente. O botão continua disponível (às vezes ela
 * realmente não chegou), mas o texto deixa o risco explícito.
 *
 * `hint` (27/11/2026, R1-06): troca a frase padrão por uma linha mais precisa — a mídia local
 * recusada passa "Não foi possível enviar: {motivo}", numa linha só, acima do botão (antes eram
 * duas linhas: o motivo e, embaixo, a frase genérica). `hideHint` esconde a linha de aviso.
 * No áudio (variant="audio", só o botão), o `hint` — quando vier — entra numa linha acima dele.
 */
export default function MessageRetry({
  variant = "default",
  isRetrying,
  onRetry,
  payload,
  aceitoPeloProvedor = false,
  hint = "",
  hideHint = false,
}) {
  const label = isRetrying
    ? "Reenviando…"
    : aceitoPeloProvedor
      ? "Reenviar mesmo assim"
      : "Tentar novamente";
  const aviso = aceitoPeloProvedor
    ? "Enviada — o WhatsApp não confirmou a entrega"
    : String(hint || "").trim() || "Não foi possível enviar";
  const tituloBotao = aceitoPeloProvedor
    ? "O WhatsApp aceitou esta mensagem; reenviar pode duplicá-la para o cliente"
    : label;
  if (variant === "audio") {
    const avisoAudio = !hideHint && !aceitoPeloProvedor ? String(hint || "").trim() : "";
    const botao = (
      <button
        type="button"
        className="wa-msgRetryBtn wa-audioRetryBtn"
        disabled={isRetrying}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (isRetrying) return;
          onRetry?.(payload);
        }}
        title={tituloBotao}
        aria-label={isRetrying ? "Reenviando mensagem" : tituloBotao}
      >
        <span aria-hidden="true">↻</span> {label}
      </button>
    );
    if (!avisoAudio) return botao;
    return (
      <div className="wa-msgRetryWrap wa-msgRetryWrap--audio">
        <div className="wa-msgRetryHint" role="status">
          {avisoAudio}
        </div>
        {botao}
      </div>
    );
  }

  return (
    <div className="wa-msgRetryWrap">
      {hideHint ? null : (
        <div
          className={`wa-msgRetryHint ${aceitoPeloProvedor ? "wa-msgRetryHint--naoConfirmada" : ""}`}
          role="status"
        >
          {aviso}
        </div>
      )}
      <button
        type="button"
        className="wa-msgRetryBtn"
        disabled={isRetrying}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (isRetrying) return;
          onRetry?.(payload);
        }}
        title={tituloBotao}
        aria-label={isRetrying ? "Reenviando mensagem" : tituloBotao}
      >
        <span aria-hidden="true">↻</span> {label}
      </button>
    </div>
  );
}

export { buildAudioRetryPayload, buildRetryPayload };
