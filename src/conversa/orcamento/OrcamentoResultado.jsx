/**
 * Resultado do orçamento — a tela de sucesso depois da criação no ERP.
 *
 * Plano: `backend/docs/ai-handoff/36-ORCAMENTO-WM-INTEGRACAO.md` (Sessão 5B).
 * Contrato: `backend/docs/wm/Integracao-ZapERP-API-WM-Atualizacao-2026-10-20` §10 e §11.1.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * O NÚMERO É `codigo_pedido_erp`
 * ────────────────────────────────────────────────────────────────────────────
 * É a única coisa que o cliente final leva do atendimento ("Orçamento: 12345") e é por ela que
 * o vendedor acha o pedido no Icthus. Sai de `resultado_sanitizado.codigo_pedido_erp` e de
 * lugar nenhum mais — o backend recusa o resultado sem esse campo
 * (`resultado_sem_codigo_pedido`) em vez de inventar um número, e aqui, sem ele, a tela diz que
 * não pode confirmar o resultado em vez de mostrar um identificador nosso parecendo número de
 * orçamento.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * "JÁ ESTAVA CRIADO" VEM DO NOSSO ESTADO, NUNCA DA RESPOSTA
 * ────────────────────────────────────────────────────────────────────────────
 * §11.1 é explícito: o `200` de `/orcamentos/criar` **não distingue** "criado agora" de
 * "resultado idempotente já concluído", os dois são sucesso da mesma ação de negócio, e inferir
 * a diferença por `meta.criado_em` é PROIBIDO. Então a prop é `jaEstavaCriado` e quem a decide
 * é o chamador, olhando o estado da operação **antes** da chamada (ela já estava `CRIADO`?).
 * Nada aqui lê `resultado.meta.criado_em`.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * O ENVIO AO CLIENTE É UMA AÇÃO SEPARADA E EXPLÍCITA
 * ────────────────────────────────────────────────────────────────────────────
 * Criar o orçamento e mandar mensagem são duas decisões. Esta tela nunca envia nada sozinha:
 * "Enviar ao cliente" é um botão, e o que ele entrega é o TEXTO do resumo
 * (`montarResumoOrcamento`) para o caminho normal de envio da conversa, onde o atendente ainda
 * revisa antes de sair. Não há `useEffect` que envie, não há envio no sucesso.
 *
 * O que `onEnviarAoCliente(texto)` recebe é o TEXTO pronto; o que ele faz com isso é do
 * chamador — hoje, colocá-lo no composer da conversa. Sem esse callback o botão aparece
 * desabilitado com frase honesta, e "Copiar resumo" continua valendo.
 *
 * Falha no envio do WhatsApp **não** recria orçamento: esta tela não conhece a criação, e o
 * texto fica disponível para tentar de novo quantas vezes for preciso.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * O PDF SEGUE EXATAMENTE A MESMA REGRA (02/12/2026)
 * ────────────────────────────────────────────────────────────────────────────
 * "Enviar PDF" baixa o arquivo do NOSSO backend (`GET /orcamentos/:id/pdf`, que o remonta do
 * que ficou gravado) e o entrega ao composer como anexo pendente. Nada é enviado aqui: o
 * atendente vê a pré-visualização e aperta enviar, como em qualquer outro arquivo.
 *
 * Por que o arquivo não é montado no navegador: o papel que vai ao cliente tem de bater com o
 * que o ERP confirmou, e isso está gravado no servidor — não no estado desta tela, que morre
 * num F5. Gerando lá, o mesmo orçamento imprime igual hoje, depois do F5 e no mês que vem,
 * inclusive a partir do histórico.
 *
 * No AVULSO (balcão, sem conversa) não há composer para receber anexo: ali o mesmo arquivo é
 * oferecido para BAIXAR. É a mesma régua do "Enviar ao cliente", que também vira "Copiar
 * resumo" quando não há para onde enviar.
 *
 * ⚠️ Nunca exibir aqui: `comando_id`, `operacao_id`, `preparacao_id`, `RESULTADO_INCERTO`,
 * `requestId` ou status HTTP. O `operacaoId` entra como PROP porque o PDF é pedido por ele —
 * ele é usado na URL e nunca impresso na tela.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  avisoItensSemPreco,
  montarResultadoView,
  montarResumoOrcamento,
} from "./orcamentoViewModel";
import { SEM_VALOR } from "./orcamentoFormat";
import { baixarPdfOrcamento, extrairErroOrcamento } from "../../api/wmOrcamentosService";

export default function OrcamentoResultado({
  resultado,
  previa = null,
  /** Id da operação — entra só na URL do PDF; nunca aparece na tela (ver cabeçalho). */
  operacaoId = null,
  jaEstavaCriado = false,
  onEnviarAoCliente,
  /** Recebe o PDF como `File` para o composer. Ausente = não há conversa; a tela oferece baixar. */
  onEnviarArquivo,
  onFechar,
  enviando = false,
  /**
   * Orçamento avulso (balcão): não há conversa para onde enviar. Em vez do botão "Enviar ao
   * cliente" desabilitado — que aqui seria um botão morto e uma promessa ("próxima atualização")
   * que não se aplica —, o "Copiar resumo" vira a ação principal. Fora do avulso nada muda.
   */
  avulso = false,
}) {
  const view = useMemo(
    () => montarResultadoView(resultado, { jaEstavaCriado }),
    [resultado, jaEstavaCriado]
  );
  // A prévia entra só para o resumo ganhar as linhas de item: o `200` da criação traz número,
  // cliente, vendedor e total, nunca os itens (§10). Sem ela o resumo cai para a forma curta.
  const resumo = useMemo(() => montarResumoOrcamento(resultado, { previa }), [resultado, previa]);
  /*
    Os itens só existem na prévia confirmada (§10 — o `200` da criação não os traz), então é
    dela que sai o aviso. Sem prévia (depois de um F5, quando só há a operação lida do servidor)
    não há item para examinar e o aviso simplesmente não aparece: calar é melhor que afirmar
    sobre preço que esta tela não tem em mãos.
  */
  const avisoSemPreco = useMemo(
    () => avisoItensSemPreco(previa, { momento: "envio" }),
    [previa]
  );

  const [copiado, setCopiado] = useState(false);
  const timerRef = useRef(null);

  /*
    O PDF: um pedido por vez, e o erro fica NESTA tela.
    `pdfEmCurso` serve de trava de duplo toque — o arquivo é barato, mas dois toques abririam
    dois downloads e o segundo chegaria depois do drawer já ter fechado.
  */
  const [pdfEmCurso, setPdfEmCurso] = useState(false);
  const [erroPdf, setErroPdf] = useState("");
  const montadoRef = useRef(true);
  useEffect(
    () => () => {
      montadoRef.current = false;
    },
    []
  );

  const pedirPdf = useCallback(async () => {
    if (!operacaoId) return null;
    const { blob, nome } = await baixarPdfOrcamento(operacaoId);
    return { blob, nome };
  }, [operacaoId]);

  /** Entrega o PDF ao composer, como anexo pendente. Quem envia é o atendente. */
  const enviarPdf = useCallback(async () => {
    if (pdfEmCurso || typeof onEnviarArquivo !== "function") return;
    setPdfEmCurso(true);
    setErroPdf("");
    try {
      const arquivo = await pedirPdf();
      if (!arquivo) return;
      // `File` e não `Blob`: o composer mostra o NOME do anexo, e é esse nome que o cliente vê
      // no WhatsApp. Um Blob viraria "blob" na bolha.
      onEnviarArquivo(
        new File([arquivo.blob], arquivo.nome, { type: "application/pdf" })
      );
    } catch (err) {
      const { mensagem, cancelado } = extrairErroOrcamento(err);
      if (cancelado) return;
      if (montadoRef.current) setErroPdf(mensagem || "Não foi possível gerar o arquivo agora.");
    } finally {
      if (montadoRef.current) setPdfEmCurso(false);
    }
  }, [pdfEmCurso, onEnviarArquivo, pedirPdf]);

  /** Avulso: sem conversa para receber anexo, o arquivo vai para o computador do atendente. */
  const baixarPdf = useCallback(async () => {
    if (pdfEmCurso) return;
    setPdfEmCurso(true);
    setErroPdf("");
    let url = "";
    try {
      const arquivo = await pedirPdf();
      if (!arquivo) return;
      url = URL.createObjectURL(arquivo.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = arquivo.nome;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      const { mensagem, cancelado } = extrairErroOrcamento(err);
      if (cancelado) return;
      if (montadoRef.current) setErroPdf(mensagem || "Não foi possível gerar o arquivo agora.");
    } finally {
      // O download já começou quando o clique sintético retorna; soltar a URL depois de um
      // quadro evita cancelá-lo em navegador que lê o href de forma assíncrona.
      if (url) setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (montadoRef.current) setPdfEmCurso(false);
    }
  }, [pdfEmCurso, pedirPdf]);

  const pdfIndisponivel = !operacaoId;

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    []
  );

  const copiarResumo = useCallback(async () => {
    if (!resumo) return;
    try {
      await navigator.clipboard.writeText(resumo);
      setCopiado(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopiado(false), 2000);
    } catch {
      // Área de transferência negada (permissão, http, navegador antigo): o resumo continua
      // visível na tela para seleção manual, então não há erro a mostrar.
      setCopiado(false);
    }
  }, [resumo]);

  if (!view) {
    return (
      <>
        <div className="wa-orc-body">
          <section className="wa-orc-section" aria-label="Resultado do orçamento">
            <div className="wa-orc-alert wa-orc-alert--aviso" role="status">
              <span>
                Não deu para confirmar o número deste orçamento. Não crie outro: procure o suporte
                para conferir se ele foi gravado no sistema da empresa.
              </span>
            </div>
          </section>
        </div>
        <footer className="wa-orc-foot">
          <button type="button" className="wa-btn wa-btn-primary wa-orc-btnPrincipal" onClick={onFechar}>
            Fechar
          </button>
        </footer>
      </>
    );
  }

  const envioIndisponivel = typeof onEnviarAoCliente !== "function";

  return (
    <>
      <div className="wa-orc-body">
        <section className="wa-orc-section" aria-label="Resultado do orçamento">
          <h4 className="wa-orc-sectionTitle">{view.titulo}</h4>

          <div className="wa-orc-numeroBox">
            <span className="wa-orc-totalLabel">Número do orçamento</span>
            <strong className="wa-orc-numero">{view.numero}</strong>
            {view.documento ? <span className="wa-orc-item-codigo">{view.documento}</span> : null}
          </div>

          <div className="wa-orc-resumo">
            <div className="wa-orc-resumo-linha">
              <span>Cliente</span>
              <strong>{view.cliente.nome}</strong>
            </div>
            {view.vendedor.nome !== SEM_VALOR ? (
              <div className="wa-orc-resumo-linha">
                <span>Vendedor</span>
                <strong>{view.vendedor.nome}</strong>
              </div>
            ) : null}
            <div className="wa-orc-resumo-linha wa-orc-resumo-linha--forte">
              <span>Total</span>
              <strong>{view.valorTotal}</strong>
            </div>
          </div>

          {view.protecao ? <p className="wa-orc-hint">{view.protecao}</p> : null}
          {view.fonte ? <p className="wa-orc-origem">{view.fonte.texto}</p> : null}

          <h4 className="wa-orc-sectionTitle">Resumo para o cliente</h4>
          {/*
            ÚLTIMO PORTÃO. Daqui o texto vai para o campo de mensagem e, de lá, para o cliente —
            e é só nesse ponto que um preço que não existe deixa de ser detalhe de tela e vira
            um valor que o cliente leu. O aviso fica ACIMA do texto, para ser lido antes dele, e
            fala do que acontece a seguir (tirar a linha, ou cadastrar o preço e refazer) em vez
            de repetir a frase da prévia, que falava de corrigir antes de criar.
          */}
          {avisoSemPreco ? (
            <div className="wa-orc-alert wa-orc-alert--aviso" role="alert">
              <span>{avisoSemPreco.texto}</span>
            </div>
          ) : null}
          <pre className="wa-orc-resumoTexto">{resumo}</pre>
          {avulso ? (
            <p className="wa-orc-hint">
              Copie o resumo e cole no campo de mensagem da conversa com o cliente.
            </p>
          ) : envioIndisponivel ? (
            <p className="wa-orc-hint wa-orc-hint--aviso">
              O envio direto pela conversa será liberado na próxima atualização. Você pode copiar o
              resumo e enviar pelo campo de mensagem.
            </p>
          ) : (
            <p className="wa-orc-hint">
              Você revisa o texto no campo de mensagem antes de ele sair.
            </p>
          )}
        </section>
      </div>
      {/*
        O erro do PDF vive no rodapé, colado nos botões que o produzem — e não no corpo, que
        rola e pode estar longe do dedo que acabou de tocar.
      */}
      {erroPdf ? (
        <p className="wa-orc-item-erro wa-orc-erroRodape" role="alert">
          {erroPdf}
        </p>
      ) : null}

      {avulso ? (
        <footer className="wa-orc-foot">
          <div className="wa-orc-acoes">
            <button type="button" className="wa-btn wa-btn-ghost wa-orc-btnSm" onClick={onFechar}>
              Fechar
            </button>
            {/*
              Sem conversa não há anexo a entregar — o arquivo vai para o computador, e de lá o
              atendente faz o que precisar (imprimir, anexar num e-mail, mandar por outro canal).
            */}
            <button
              type="button"
              className="wa-btn wa-btn-ghost wa-orc-btnSm"
              disabled={pdfIndisponivel || pdfEmCurso}
              onClick={baixarPdf}
            >
              {pdfEmCurso ? "Gerando…" : "Baixar PDF"}
            </button>
          </div>
          <button
            type="button"
            className="wa-btn wa-btn-primary wa-orc-btnPrincipal"
            disabled={!resumo}
            onClick={copiarResumo}
          >
            {copiado ? "Copiado!" : "Copiar resumo"}
          </button>
        </footer>
      ) : (
        <footer className="wa-orc-foot">
          <div className="wa-orc-acoes">
            <button
              type="button"
              className="wa-btn wa-btn-ghost wa-orc-btnSm"
              disabled={!resumo}
              onClick={copiarResumo}
            >
              {copiado ? "Copiado!" : "Copiar resumo"}
            </button>
            <button type="button" className="wa-btn wa-btn-ghost wa-orc-btnSm" onClick={onFechar}>
              Fechar
            </button>
          </div>
          {/*
            Duas saídas, lado a lado, porque são escolhas diferentes do atendente — e não dois
            passos do mesmo caminho: tem cliente que quer o resumo na conversa (lê no próprio
            WhatsApp, responde na hora) e tem cliente que quer o papel (encaminha para o chefe,
            imprime na obra). O PDF é o secundário de contorno; o texto continua sendo a ação
            principal porque é a que serve ao caso mais comum.
          */}
          {typeof onEnviarArquivo === "function" ? (
            <button
              type="button"
              className="wa-btn wa-btn-ghost wa-orc-btnArquivo"
              disabled={pdfIndisponivel || pdfEmCurso || enviando}
              onClick={enviarPdf}
            >
              {pdfEmCurso ? "Gerando…" : "Enviar PDF"}
            </button>
          ) : null}
          <button
            type="button"
            className="wa-btn wa-btn-primary wa-orc-btnPrincipal"
            disabled={envioIndisponivel || enviando || !resumo}
            onClick={() => onEnviarAoCliente?.(resumo)}
          >
            {enviando ? "Enviando…" : "Enviar resumo"}
          </button>
        </footer>
      )}
    </>
  );
}
