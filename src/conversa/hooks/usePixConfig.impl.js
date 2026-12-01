import { moverParaMinhaFilaSeEnvioVeioDaBusca } from "../conversaOptimisticMessage";
import { getPixConfig, putPixConfig, enviarMensagemPix } from "../conversaService";
import { safeString } from "../utils/conversaViewHelpers";
import { erroChavePix } from "../utils/pixKey";

/**
 * Corpo da configuração/envio de Pix (fora do chunk crítico — ver lazyHookImpl.js).
 * `ctx` é o snapshot do hook casca no momento do clique.
 */

export function applyPixConfigToForm(ctx, cfgData) {
  const next = cfgData && typeof cfgData === "object" ? cfgData : {};
  ctx.setPixTipoChave(safeString(next.tipo_chave).toLowerCase() || "cpf");
  ctx.setPixChave(safeString(next.chave_pix));
  ctx.setPixNomeRecebedor(safeString(next.nome_recebedor));
  ctx.setPixMensagemPadrao(safeString(next.mensagem_padrao));
}

export async function fetchPixConfigIfNeeded(ctx) {
  const { pixConfigLoading, showToast, setPixConfigLoading, setPixConfigLoaded } = ctx;
  if (pixConfigLoading) return null;
  setPixConfigLoading(true);
  try {
    const payload = await getPixConfig();
    const config = payload?.config && typeof payload.config === "object" ? payload.config : null;
    if (config) applyPixConfigToForm(ctx, config);
    setPixConfigLoaded(true);
    return config;
  } catch (err) {
    console.error("Erro ao carregar Pix:", err);
    showToast({
      type: "error",
      title: "Pix",
      message: "Não foi possível carregar a configuração Pix da empresa.",
    });
    // `false` (e não `null`, que é "ainda não configurado"): abrir o formulário vazio aqui
    // convidava a salvar por cima da chave que já existe.
    return false;
  } finally {
    setPixConfigLoading(false);
  }
}

export async function handleSalvarPixConfig(ctx, opts = {}) {
  const {
    pixConfigSaving,
    pixTipoChave,
    pixChave,
    pixNomeRecebedor,
    pixMensagemPadrao,
    showToast,
    setPixConfigSaving,
    setPixConfigLoaded,
    setPixModalOpen,
  } = ctx;
  if (pixConfigSaving) return false;
  const payload = {
    tipo_chave: safeString(pixTipoChave).toLowerCase(),
    chave_pix: safeString(pixChave),
    nome_recebedor: safeString(pixNomeRecebedor),
    mensagem_padrao: safeString(pixMensagemPadrao) || null,
  };
  if (!payload.chave_pix || !payload.nome_recebedor) {
    showToast({
      type: "warning",
      title: "Pix",
      message: "Preencha tipo, chave e nome do recebedor.",
    });
    return false;
  }
  const erroChave = erroChavePix(payload.tipo_chave, payload.chave_pix);
  if (erroChave) {
    showToast({ type: "warning", title: "Pix", message: erroChave });
    return false;
  }
  setPixConfigSaving(true);
  try {
    const data = await putPixConfig(payload);
    const saved = data?.config || payload;
    applyPixConfigToForm(ctx, saved);
    setPixConfigLoaded(true);
    showToast({
      type: "success",
      title: "Pix configurado",
      message: "Os dados Pix foram salvos com sucesso.",
    });
    if (opts?.closeModal !== false) setPixModalOpen(false);
    return true;
  } catch (err) {
    console.error("Erro ao salvar Pix:", err);
    showToast({
      type: "error",
      title: "Pix",
      message: err?.response?.data?.error || "Não foi possível salvar os dados Pix.",
    });
    return false;
  } finally {
    setPixConfigSaving(false);
  }
}

/*
 * Confirmação + trava de reenvio do Pix (27/11/2026). O menu fecha no clique, então o rótulo
 * "Enviando Pix..." nunca aparecia, e o sucesso não dava retorno nenhum (a bolha vem pelo
 * socket). Com o socket atrasado o atendente tocava "Pix" de novo e o cliente recebia a chave
 * duas vezes. Agora: pílula "Chave Pix enviada" e, por alguns segundos, um 2.º toque na MESMA
 * conversa só avisa que já foi.
 */
const PIX_REENVIO_JANELA_MS = 8000;
/** conversaId (string) → instante do último envio de Pix aceito pelo servidor. */
const pixEnviadoEm = new Map();

/** Motivo legível: nunca o texto cru do axios ("timeout of 55000ms exceeded", "Network Error"). */
function motivoFalhaPix(err) {
  const doServidor = err?.response?.data?.error;
  if (doServidor) return doServidor;
  return err?.response
    ? "Não foi possível enviar a chave Pix. Tente de novo."
    : "A conexão falhou. Confira na conversa se a chave foi enviada antes de tentar de novo.";
}

function pixNaoConfigurado(err) {
  const data = err?.response?.data;
  return data?.code === "PIX_NAO_CONFIGURADO" || /pix não configurado/i.test(String(data?.error || ""));
}

export async function handlePixMenuClick(ctx) {
  const { conversaId, sending, pixActionBusy, podeEnviar, showToast, setPixActionBusy, setPixModalOpen } = ctx;
  if (!conversaId || sending || pixActionBusy || !podeEnviar) return;
  // `composerRef.closePanels()` ficou na casca (síncrono no clique).
  setPixActionBusy(true);
  try {
    const chaveConversa = String(conversaId);
    const ultimoEnvio = pixEnviadoEm.get(chaveConversa) || 0;
    if (Date.now() - ultimoEnvio < PIX_REENVIO_JANELA_MS) {
      showToast({ type: "info", variant: "snack", title: "Chave Pix já enviada" });
      return;
    }
    // Backend monta e envia: cartão nativo com "Copiar chave Pix" (Whapi) ou texto (UltraMSG,
    // grupo e contato cujo aparelho não mostra o cartão). A configuração vem do banco — ler antes
    // daqui só custava uma ida ao servidor. A bolha chega via socket, como enquete/produto.
    const data = await enviarMensagemPix(conversaId);
    // Pelo UltraMSG o envio recusado responde `ok: true` com status de erro.
    if (data?.ok === false || ["erro", "blocked"].includes(data?.status)) {
      throw Object.assign(new Error("Falha ao enviar Pix"), {
        response: { status: 422, data: { error: data?.error || data?.motivo } },
      });
    }
    pixEnviadoEm.set(chaveConversa, Date.now());
    if (data?.deduplicated) {
      showToast({ type: "info", variant: "snack", title: "Chave Pix já enviada" });
      return;
    }
    showToast({ type: "success", variant: "snack", title: "Chave Pix enviada" });
    moverParaMinhaFilaSeEnvioVeioDaBusca(conversaId);
  } catch (err) {
    if (pixNaoConfigurado(err)) {
      setPixModalOpen(true);
      return;
    }
    showToast({ type: "error", title: "Pix", message: motivoFalhaPix(err) });
  } finally {
    setPixActionBusy(false);
  }
}
