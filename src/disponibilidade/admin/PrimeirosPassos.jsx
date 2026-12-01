import { useState } from "react";
import { IconCircleCheck, IconX } from "@tabler/icons-react";

const chave = (companyId) => `zap_disp_passos_${companyId || 0}`;
function lido(companyId) {
  try {
    return localStorage.getItem(chave(companyId)) === "1";
  } catch {
    return false;
  }
}

/**
 * O que falta para o recurso funcionar, com o atalho de cada passo. Some quando está tudo pronto
 * ou quando o gestor fecha (por empresa, neste navegador).
 */
export default function PrimeirosPassos({ itens, companyId, permiteAutomatico, onDefinirHorario, onLigarAviso }) {
  const [fechado, setFechado] = useState(() => lido(companyId));
  const total = itens.length;
  const semHorario = itens.filter((i) => !i.dias_almoco?.length);
  const semAviso = itens.filter((i) => !i.tipos_com_resposta?.length);
  // Servidor anterior a esta tela não manda estes campos: não dá para afirmar o que falta.
  if (fechado || !total || !itens.every((i) => i.dias_almoco && i.tipos_com_resposta)) return null;
  if (!semHorario.length && !semAviso.length) return null;

  const passo = (n, feito, titulo, texto, acao) => (
    <li className={feito ? "is-feito" : undefined}>
      <span className="dspa-passo-n" aria-hidden="true">{feito ? <IconCircleCheck size={22} stroke={1.8} /> : n}</span>
      <div>
        <strong>{titulo}</strong>
        <span>{texto}</span>
      </div>
      {feito ? <span className="dspa-passo-ok">Pronto</span> : acao}
    </li>
  );
  const prontos = (faltam) => `${total - faltam} de ${total} ${total === 1 ? "atendente pronto" : "atendentes prontos"}.`;

  return (
    <section className="dspa-passos" aria-label="Para começar">
      <header>
        <h3>Para começar</h3>
        <button
          type="button"
          className="dsp-fechar dsp-fechar--menor"
          aria-label="Fechar o guia"
          title="Fechar o guia"
          onClick={() => {
            setFechado(true);
            try {
              localStorage.setItem(chave(companyId), "1");
            } catch {
              /* só esta visita */
            }
          }}
        >
          <IconX size={15} stroke={1.9} aria-hidden="true" />
        </button>
      </header>
      <ol>
        {passo(1, true, "Ligar para a empresa", "Os atendentes já veem o botão de disponibilidade no atendimento.")}
        {passo(
          2,
          !semHorario.length,
          "Definir o horário de almoço",
          semHorario.length ? `${prontos(semHorario.length)}${permiteAutomatico ? " Pode começar sozinho no horário." : ""}` : "Todos têm horário definido.",
          <button type="button" className="dsp-btn dsp-btn--pequeno dsp-btn--primario" onClick={() => onDefinirHorario(semHorario.map((i) => i.id))}>Definir para quem falta</button>
        )}
        {passo(
          3,
          !semAviso.length,
          "Avisar o cliente automaticamente",
          semAviso.length ? `${prontos(semAviso.length)} Sem isto, quem escrever durante a ausência fica sem resposta.` : "Todos avisam o cliente em pelo menos um tipo de ausência.",
          <button type="button" className="dsp-btn dsp-btn--pequeno dsp-btn--primario" onClick={() => onLigarAviso(semAviso.map((i) => i.id))}>Ligar para quem falta</button>
        )}
      </ol>
    </section>
  );
}
