import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { IconMessageCheck, IconX } from "@tabler/icons-react";
import { useConversaStore } from "../../conversa/conversaStore";
import { marcarAvisosVistos } from "../../api/followupService";
import { formatMoeda } from "../integracoesFormat";
import { useFollowupStore } from "./followupStore";
import "./followupAvisos.css";

const MAX_VISIVEIS = 2;

/**
 * "O cliente respondeu ao orçamento" — fica até o vendedor abrir ou dispensar. É o que garante que
 * "Sim", "OK" e "Fechado" não se percam: essas respostas não reabrem uma conversa encerrada.
 */
export default function FollowupAvisos() {
  const avisos = useFollowupStore((s) => s.avisos);
  const remover = useFollowupStore((s) => s.removerAvisos);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const abertaId = useConversaStore((s) => s.selectedId);
  const [olhando, setOlhando] = useState(() => document.visibilityState === "visible" && document.hasFocus());
  // Aba escondida ou janela sem foco: a conversa está "aberta", mas ninguém está vendo.
  useEffect(() => {
    const medir = () => setOlhando(document.visibilityState === "visible" && document.hasFocus());
    document.addEventListener("visibilitychange", medir);
    window.addEventListener("focus", medir);
    window.addEventListener("blur", medir);
    return () => {
      document.removeEventListener("visibilitychange", medir);
      window.removeEventListener("focus", medir);
      window.removeEventListener("blur", medir);
    };
  }, []);
  const naConversa = olhando && pathname.startsWith("/atendimento") && abertaId != null ? String(abertaId) : null;

  const visto = (ids) => {
    remover(ids);
    // Se a gravação falhar, o aviso reaparece na próxima abertura — inofensivo.
    marcarAvisosVistos(ids).catch(() => {});
  };

  // Já está olhando a conversa: o aviso cumpriu o papel.
  useEffect(() => {
    if (!naConversa) return;
    const ids = avisos.filter((a) => String(a.conversa_id) === naConversa).map((a) => a.acompanhamento_id);
    if (!ids.length) return;
    remover(ids);
    marcarAvisosVistos(ids).catch(() => {});
  }, [avisos, naConversa, remover]);

  const lista = avisos.filter((a) => String(a.conversa_id) !== naConversa);
  if (!lista.length) return null;
  const extras = lista.length - MAX_VISIVEIS;

  return createPortal(
    <div className="fupa" role="region" aria-label="Respostas de orçamentos">
      {lista.slice(0, MAX_VISIVEIS).map((a) => (
        <section key={a.acompanhamento_id} className="fupa-card" role="status">
          <span className="fupa-icone" aria-hidden="true">
            <IconMessageCheck size={20} stroke={1.8} />
          </span>
          <div className="fupa-corpo">
            <strong>{a.cliente || "Cliente"} respondeu ao orçamento</strong>
            {a.previa ? <q>{a.previa}</q> : null}
            <small>
              Nº {String(a.numero_orcamento || "").replace(/^0+(?=\d)/, "")}
              {a.valor != null ? ` · ${formatMoeda(a.valor)}` : ""}
              {a.conversa_encerrada ? " · conversa encerrada" : ""}
            </small>
            <div className="fupa-acoes">
              {a.conversa_id ? (
                <button
                  type="button"
                  className="fupa-btn"
                  onClick={() => {
                    visto([a.acompanhamento_id]);
                    navigate(`/atendimento?conversa=${encodeURIComponent(a.conversa_id)}`);
                  }}
                >
                  Abrir conversa
                </button>
              ) : null}
            </div>
          </div>
          <button type="button" className="fupa-fechar" onClick={() => visto([a.acompanhamento_id])} aria-label={`Dispensar aviso de ${a.cliente || "cliente"}`} title="Dispensar">
            <IconX size={15} stroke={1.9} aria-hidden="true" />
          </button>
        </section>
      ))}
      {extras > 0 ? (
        <button type="button" className="fupa-mais" onClick={() => visto(lista.map((a) => a.acompanhamento_id))}>
          {extras === 1 ? "Mais 1 resposta" : `Mais ${extras} respostas`} · dispensar todas
        </button>
      ) : null}
    </div>,
    document.body
  );
}
