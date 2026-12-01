import { useCallback, useEffect, useState } from "react";
import { friendlyApiError } from "../../utils/friendlyApiError";
import { getAuditoria } from "../../api/disponibilidadeService";
import Dialogo from "../Dialogo";
import { TIPO_POR_ID, formatarDataHora, formatarHora, formatarMinutos } from "../disponibilidadeUtils";

const ACOES = {
  ausencia_iniciada: "Ausência iniciada",
  ausencia_encerrada: "Ausência encerrada",
  ausencia_prorrogada: "Ausência prorrogada",
  retorno_alterado: "Horário de retorno alterado",
  almoco_adiado: "Almoço adiado",
  configuracao_propria: "Configuração alterada pelo atendente",
  configuracao_gestor: "Configuração alterada pelo gestor",
  configuracao_lote: "Configuração aplicada em massa",
};
const MOTIVOS = {
  retorno_manual: "Retorno do atendente",
  retorno_automatico: "Retorno automático",
  encerrada_gestor: "Finalizada pelo gestor",
  troca_status: "Troca de status",
  funcionalidade_desativada: "Funcionalidade desativada",
  usuario_desativado: "Usuário desativado",
};
const CAMPOS = {
  automacao_ativa: "automações",
  modo: "modo de ativação",
  retorno_automatico: "retorno automático",
  lembrete_ativo: "lembrete",
  lembrete_antecedencia_min: "antecedência do lembrete",
  permite_prorrogar: "prorrogação",
  expor_motivo: "revelar motivo",
  personalizado_rotulo: "nome da ausência personalizada",
  personalizado_cor: "cor da ausência personalizada",
  bloqueado_gestor: "trava do gestor",
  horarios: "horários",
  mensagens: "mensagens",
};

function detalhe(i, tz) {
  const d = i.detalhes || {};
  if (i.acao === "ausencia_iniciada") {
    return [TIPO_POR_ID[d.tipo]?.rotulo, d.origem === "automatica" ? "automática" : d.origem === "gestor" ? "pelo gestor" : "manual", d.retorno_previsto ? `retorno ${formatarHora(d.retorno_previsto, tz)}` : "sem retorno previsto"].filter(Boolean).join(" · ");
  }
  if (i.acao === "ausencia_encerrada") {
    return `${MOTIVOS[d.motivo] || d.motivo} · ${d.clientes_mensagens} cliente(s) · ${d.respostas_enviadas} resposta(s) automática(s)`;
  }
  if (i.acao === "ausencia_prorrogada") return `+${formatarMinutos(d.minutos)} · retorno ${formatarHora(d.para, tz)}`;
  if (i.acao === "retorno_alterado") return d.para ? `Novo retorno: ${formatarHora(d.para, tz)}` : "Sem retorno previsto";
  if (i.acao === "almoco_adiado") return `Início adiado para ${formatarHora(d.ate, tz)}`;
  const campos = Object.keys(d).map((k) => CAMPOS[k]).filter(Boolean);
  return campos.length ? `Alterou: ${campos.join(", ")}` : "";
}

export default function AuditoriaDrawer({ atendente, tz, onClose }) {
  const [itens, setItens] = useState(null);
  const [erro, setErro] = useState("");
  const carregar = useCallback(async () => {
    setErro("");
    try {
      setItens((await getAuditoria(atendente.id))?.itens || []);
    } catch (e) {
      setErro(friendlyApiError(e, "Não foi possível carregar a auditoria."));
    }
  }, [atendente.id]);
  useEffect(() => {
    void carregar();
  }, [carregar]);

  return (
    <Dialogo titulo={atendente.nome} subtitulo="Alterações e ausências registradas" lateral chave="disp-auditoria" onClose={onClose}>
      {erro ? (
        <div className="dsp-vazio" role="alert">
          <strong>{erro}</strong>
          <button type="button" className="dsp-btn" onClick={() => void carregar()}>Tentar novamente</button>
        </div>
      ) : !itens ? (
        <div className="dsp-esqueleto" aria-busy="true" aria-label="Carregando">
          {[0, 1, 2, 3].map((i) => <span key={i} className="dsp-sk dsp-sk--opcao" />)}
        </div>
      ) : itens.length === 0 ? (
        <div className="dsp-vazio" role="status"><strong>Nenhum registro ainda</strong></div>
      ) : (
        <ol className="dspa-linha-tempo">
          {itens.map((i) => (
            <li key={i.id}>
              <time dateTime={i.criado_em}>{formatarDataHora(i.criado_em, tz)}</time>
              <strong>{ACOES[i.acao] || i.acao}</strong>
              <span>{detalhe(i, tz)}</span>
              <small>Por {i.autor_nome}</small>
            </li>
          ))}
        </ol>
      )}
    </Dialogo>
  );
}
