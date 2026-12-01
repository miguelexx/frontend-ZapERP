import { useCallback, useMemo, useRef, useState } from "react";
import { diffConfig, formDaConfig, rebasearForm } from "./disponibilidadeUtils";

/**
 * Formulário da disponibilidade que sobrevive a atualizações do servidor enquanto é editado.
 * `novaLeitura()` devolve o aplicador daquela requisição: resposta atrasada (mais antiga que a
 * última aplicada) é descartada, então um GET lento nunca desfaz um estado mais novo.
 */
export function useFormAtendente() {
  const [dados, setDados] = useState(null);
  const [base, setBase] = useState(null);
  const [form, setFormState] = useState(null);
  const baseRef = useRef(null);
  const formRef = useRef(null);
  const seq = useRef({ pedido: 0, aplicado: 0 });

  const gravar = useCallback((b, f) => {
    baseRef.current = b;
    formRef.current = f;
    setBase(b);
    setFormState(f);
  }, []);

  /** @param {object|null} enviado formulário no instante do salvar: só o que mudou DEPOIS fica */
  const novaLeitura = useCallback(() => {
    const meu = ++seq.current.pedido;
    return (d, enviado = null) => {
      if (meu < seq.current.aplicado) return;
      seq.current.aplicado = meu;
      setDados(d);
      if (!d?.config) {
        gravar(null, null);
        return;
      }
      const novo = formDaConfig(d);
      gravar(novo, rebasearForm(enviado || baseRef.current, formRef.current, novo));
    };
  }, [gravar]);

  const set = useCallback((patch) => {
    const atual = formRef.current;
    if (!atual) return;
    const f = { ...atual, ...patch };
    formRef.current = f;
    setFormState(f);
  }, []);

  const padroes = dados?.textos_padrao;
  const diff = useMemo(() => diffConfig(base, form, padroes), [base, form, padroes]);
  return { dados, form, set, diff, novaLeitura, formRef };
}
