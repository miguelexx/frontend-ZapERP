import {
  IconCircleCheck,
  IconCircleMinus,
  IconCoffee,
  IconPresentation,
  IconSchool,
  IconTag,
  IconToolsKitchen2,
  IconUsers,
} from "@tabler/icons-react";

const ICONES = {
  disponivel: IconCircleCheck,
  almoco: IconToolsKitchen2,
  pausa: IconCoffee,
  reuniao: IconUsers,
  treinamento: IconSchool,
  indisponivel: IconCircleMinus,
  personalizada: IconTag,
};

/** Ícone do status (mesma biblioteca do resto do sistema). Decorativo: o texto vai ao lado. */
export function StatusIcone({ tipo, size = 18, stroke = 1.7 }) {
  const Icone = ICONES[tipo] || IconPresentation;
  return <Icone size={size} stroke={stroke} aria-hidden="true" />;
}

/** Selo com ponto de cor + texto: o status nunca depende só da cor. */
export function StatusSelo({ tipo, rotulo, cor, children }) {
  return (
    <span className={`dsp-selo dsp-cor--${cor}`}>
      <span className="dsp-selo-ponto" aria-hidden="true" />
      <span className="dsp-selo-texto">{children || rotulo || tipo}</span>
    </span>
  );
}
