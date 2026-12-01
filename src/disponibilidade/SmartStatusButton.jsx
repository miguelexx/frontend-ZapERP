import { memo, useLayoutEffect, useRef, useState } from "react";
import { IconClock } from "@tabler/icons-react";
import { useCompanyTimezone } from "../utils/useCompanyTimezone";
import { useDisponibilidadeStore } from "./disponibilidadeStore";
import { formatarRetorno, statusDe } from "./disponibilidadeUtils";
import { StatusIcone } from "./StatusIcone";
import "./smartStatus.css";

/** Largura do botão com o horário ("02/12 13:00" é o pior caso e simplesmente não aparece). */
const LARGURA_COM_HORA = 96;
const FOLGA = 12;

/**
 * Cabe o horário sem cortar a logo nem empurrar os outros botões? Mede a barra real (a largura
 * da lista é ajustável e o nº de botões varia com as permissões). Só observa enquanto ausente.
 */
function useCabeHora(ref, ligado) {
  const [cabe, setCabe] = useState(false);
  useLayoutEffect(() => {
    if (!ligado) return undefined;
    const botao = ref.current;
    const barra = botao?.closest(".chat-list-header");
    const acoes = botao?.parentElement;
    if (!barra || !acoes || typeof ResizeObserver === "undefined") return undefined;
    const medir = () => {
      const logo = barra.querySelector(".chat-list-header-left")?.firstElementChild;
      const cs = getComputedStyle(barra);
      const util = barra.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
      let outros = 0;
      for (const el of acoes.children) if (el !== botao) outros += el.offsetWidth + (parseFloat(getComputedStyle(acoes).columnGap) || 0);
      setCabe(util - (logo?.scrollWidth || 0) - outros >= LARGURA_COM_HORA + FOLGA);
    };
    medir();
    const ro = new ResizeObserver(medir);
    ro.observe(barra);
    return () => ro.disconnect();
  }, [ref, ligado]);
  return ligado && cabe;
}

/**
 * Botão "Minha disponibilidade" da barra da lista de conversas. Assina só o resumo do Smart
 * Status (nunca a lista), então não re-renderiza com mensagens. Invisível quando a
 * funcionalidade está desligada para a empresa ou para a pessoa.
 */
function SmartStatusButton() {
  const resumo = useDisponibilidadeStore((s) => s.resumo);
  const abrirModal = useDisponibilidadeStore((s) => s.abrirModal);
  const aberto = useDisponibilidadeStore((s) => s.modalAberto);
  const tz = useCompanyTimezone();
  const ref = useRef(null);
  const sessao = resumo?.ativo ? resumo.sessao : null;
  const cabeHora = useCabeHora(ref, !!sessao?.retorno_previsto);
  if (!resumo?.ativo) return null;

  const st = statusDe(sessao);
  const retorno = sessao?.retorno_previsto ? formatarRetorno(sessao.retorno_previsto, tz) : "";
  const mostraHora = !!retorno && retorno.length <= 5 && cabeHora;
  const descricao = `Minha disponibilidade: ${st.rotulo}${retorno ? `, retorno previsto ${retorno}` : ""}`;

  return (
    <button
      ref={ref}
      type="button"
      className={`chat-list-header-btn dsp-botao dsp-cor--${st.cor}${sessao ? " is-ausente" : ""}${sessao && !mostraHora ? " sem-hora" : ""}`}
      title={sessao ? `Minha disponibilidade · ${st.rotulo}${retorno ? ` até ${retorno}` : ""}` : "Minha disponibilidade"}
      aria-label={descricao}
      aria-haspopup="dialog"
      aria-expanded={aberto}
      onClick={abrirModal}
    >
      <span className="dsp-botao-miolo">
        {sessao ? <StatusIcone tipo={st.tipo} size={17} /> : <IconClock size={17} stroke={1.7} aria-hidden="true" />}
        {mostraHora ? <span className="dsp-botao-hora" aria-hidden="true">{retorno}</span> : null}
        <span className="dsp-botao-ponto" aria-hidden="true" />
      </span>
    </button>
  );
}

export default memo(SmartStatusButton);

/** Ícone discreto no card da conversa que espera o retorno deste atendente. */
export const AguardandoRetornoIndicador = memo(function AguardandoRetornoIndicador({ conversaId }) {
  const aguardando = useDisponibilidadeStore((s) => conversaId != null && s.pendentesIds.has(String(conversaId)));
  if (!aguardando) return null;
  return (
    <span className="chat-list-inline-indicator dsp-indicador" role="img" title="Aguardando seu retorno" aria-label="Aguardando seu retorno">
      <IconClock size={13} stroke={2.2} aria-hidden="true" />
    </span>
  );
});
