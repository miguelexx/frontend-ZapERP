/**
 * Validação da chave Pix na tela de configuração. Espelha
 * `backend/services/chat/outbound/pixConfig.js` (o servidor é quem manda; aqui é só o aviso
 * antes do salvar).
 */

export const PIX_TIPOS = [
  { value: "cpf", label: "CPF", placeholder: "000.000.000-00", inputMode: "numeric" },
  { value: "cnpj", label: "CNPJ", placeholder: "00.000.000/0000-00", inputMode: "text" },
  { value: "email", label: "E-mail", placeholder: "financeiro@empresa.com.br", inputMode: "email" },
  { value: "telefone", label: "Telefone", placeholder: "(34) 99999-9999", inputMode: "tel" },
  { value: "aleatoria", label: "Chave aleatória", placeholder: "Cole a chave copiada do app do banco", inputMode: "text" },
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function cpfValido(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digito = (n) => {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(cpf[i]) * (n + 1 - i);
    const r = (soma * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return digito(9) === Number(cpf[9]) && digito(10) === Number(cpf[10]);
}

/** CNPJ numérico ou alfanumérico (vigente desde 07/2026). */
function cnpjValido(cnpj) {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj) || /^(.)\1{13}$/.test(cnpj)) return false;
  const digito = (n) => {
    let soma = 0;
    let peso = 2;
    for (let i = n - 1; i >= 0; i--) {
      soma += (cnpj.charCodeAt(i) - 48) * peso;
      peso = peso === 9 ? 2 : peso + 1;
    }
    const r = soma % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return digito(12) === Number(cnpj[12]) && digito(13) === Number(cnpj[13]);
}

/** A forma em que o banco registra a chave — o que o cliente recebe ao tocar em "Copiar". */
export function canonizarChavePix(tipo, chave) {
  const t = String(tipo || "").trim().toLowerCase();
  const bruta = String(chave || "").trim();
  if (t === "cpf") return bruta.replace(/[.\-/\s]/g, "");
  if (t === "cnpj") return bruta.replace(/[.\-/\s]/g, "").toUpperCase();
  if (t === "email" || t === "aleatoria") return bruta.toLowerCase();
  if (t === "telefone") {
    const d = bruta.replace(/[+()\-.\s]/g, "").replace(/^0+(?=\d{10,11}$)/, "");
    if (!/^\d+$/.test(d)) return bruta;
    if (d.length === 10 || d.length === 11) return `+55${d}`;
    if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return `+${d}`;
  }
  return bruta;
}

/** Aviso para o usuário, ou "" quando a chave combina com o tipo escolhido. */
export function erroChavePix(tipo, chave) {
  const c = canonizarChavePix(tipo, chave);
  if (!c) return "Informe a chave Pix.";
  if (tipo === "cpf" && !cpfValido(c)) return "CPF inválido. Confira os 11 números.";
  if (tipo === "cnpj" && !cnpjValido(c)) return "CNPJ inválido. Confira os 14 caracteres.";
  if (tipo === "email" && !EMAIL_RE.test(c)) return "E-mail inválido.";
  if (tipo === "telefone" && !/^\+55[1-9]{2}\d{8,9}$/.test(c)) return "Telefone inválido. Informe com DDD.";
  if (tipo === "aleatoria" && !UUID_RE.test(c)) return "Chave incompleta. São 36 caracteres, com os traços.";
  return "";
}
