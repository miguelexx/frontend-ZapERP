import { useSyncExternalStore } from "react";
import { companyDayKey } from "../utils/companyTimezone.js";
import { rotuloDiaRelativo } from "./utils/conversaViewHelpers";

/*
 * Dia de HOJE no fuso da empresa, compartilhado por todos os separadores (27/11/2026, A1-15).
 * O rótulo relativo ("Hoje"/"Ontem"/"Segunda-feira") é calculado na renderização — e a linha
 * do dia é memoizada (threadRowCompare só olha id/label). Sem isto, uma aba aberta de um dia
 * para o outro continuaria dizendo "Hoje" sobre as mensagens de ontem. Um único relógio de
 * minuto, ligado só enquanto houver separador montado, avisa quando a chave do dia muda.
 */
const ouvintes = new Set();
let chaveHoje = "";
let relogio = null;

function lerChaveHoje() {
  try {
    return companyDayKey(new Date()) || "";
  } catch {
    return "";
  }
}

function conferirVirada() {
  const k = lerChaveHoje();
  if (k === chaveHoje) return;
  chaveHoje = k;
  ouvintes.forEach((fn) => fn());
}

function onVisibilidade() {
  if (document.visibilityState === "visible") conferirVirada();
}

function assinarDia(fn) {
  ouvintes.add(fn);
  if (ouvintes.size === 1) {
    chaveHoje = lerChaveHoje();
    relogio = setInterval(conferirVirada, 60_000);
    document.addEventListener("visibilitychange", onVisibilidade);
  }
  return () => {
    ouvintes.delete(fn);
    if (ouvintes.size === 0) {
      clearInterval(relogio);
      relogio = null;
      document.removeEventListener("visibilitychange", onVisibilidade);
    }
  };
}

function chaveDiaAtual() {
  if (!relogio) chaveHoje = lerChaveHoje();
  return chaveHoje;
}

/**
 * Separador de dia no thread de mensagens (estilo WhatsApp Web): "Hoje", "Ontem", o dia da
 * semana até 6 dias atrás e, antes disso, a data. O rótulo chega pronto como "27/11/2026"
 * (formatDia em buildMensagensComSeparadores — também a chave da linha virtual); a forma
 * relativa só existe aqui, e o passar do mouse mostra a data exata.
 */
export default function DaySeparator({ label }) {
  // A chave do dia só entra para re-renderizar na virada; o cálculo usa o relógio de agora.
  useSyncExternalStore(assinarDia, chaveDiaAtual, chaveDiaAtual);
  const texto = String(label ?? "");
  const relativo = rotuloDiaRelativo(texto) || texto;
  const mudou = relativo !== texto;
  return (
    <div
      className="wa-daySep"
      role="separator"
      aria-label={mudou ? `Mensagens de ${relativo.toLowerCase()}` : `Mensagens do dia ${texto}`}
    >
      <span className="wa-daySep-pill" title={mudou ? texto : undefined}>
        {relativo}
      </span>
    </div>
  );
}
