/**
 * Prévia de mídia com resposta aberta: diz QUAL mensagem o arquivo vai citar. A barra de resposta
 * do composer fica atrás da prévia, então sem esta linha o atendente envia sem ver a citação.
 */
export default function MediaReplyNote({ replyPreview }) {
  if (!replyPreview) return null;
  const autor = String(replyPreview.title || "").trim();
  const trecho = String(replyPreview.text || "").trim();
  return (
    <p className="wa-mediaPreview-replyNote" role="note">
      <span className="wa-mediaPreview-replyNote-autor">
        {autor === "Você" ? "Respondendo à sua mensagem" : `Respondendo a ${autor || "Contato"}`}
      </span>
      {trecho ? <span className="wa-mediaPreview-replyNote-trecho">{trecho}</span> : null}
    </p>
  );
}
