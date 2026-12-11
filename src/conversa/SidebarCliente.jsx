import "./sidebarCliente.css";
import { useMemo, useState, useCallback, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { vincularClienteConversa, atualizarNomeContatoConversa, apagarConversaCompleta } from "./conversaService";
import { resultadoExclusaoNoWhatsapp } from "../chats/conversationActionsService";
import { useConversaStore } from "./conversaStore";
import { useChatStore } from "../chats/chatsStore";
import { useAuthStore } from "../auth/authStore";
import { useNotificationStore } from "../notifications/notificationStore";
import { getDisplayName } from "../chats/chatList";
import { formatPhoneForDisplay } from "../chats/chatListDisplay";
import * as cfg from "../api/configService";
import { getStatusAtendimentoEffective } from "../utils/conversaUtils";
import { pickLoadedMediaSrcFromEvent } from "./utils/conversaViewHelpers";
import { IconClipboard, IconClose, IconLinkOut, IconPencil, IconPhone, IconTrash } from "./conversaViewIcons";
import SidebarGrupo from "./SidebarGrupo";
import { removeChatIdFromFilterRowCaches } from "../chats/chatListSidebarCache";
import { getAvatarImageSrc } from "../utils/avatarProxyUrl";
import { avatarInitials, getAvatarColor } from "../utils/avatarColor";
import { useMobileOverlayBack } from "../atendimento/useMobileOverlayBack";
import { consumirEntradaDaConversaFechada } from "../atendimento/closeSelectedConversation";
import ConfirmDialog from "../components/feedback/ConfirmDialog";
import { friendlyErrorMessage } from "../utils/friendlyApiError";
import { User } from "lucide-react";

/** true se o texto tem ao menos uma letra (nome de verdade, não um telefone formatado). */
function temLetra(s) {
  try {
    return /\p{L}/u.test(String(s || ""));
  } catch {
    return /[a-zA-ZÀ-ÿ]/.test(String(s || ""));
  }
}

/*
 * Iniciais só de LETRAS (26/11/2026): um contato só com número virava "(1" (ou "#"/"Z") no
 * avatar grande. Sem nenhuma letra devolve "" e o avatar mostra o boneco na cor do contato.
 * 27/11: a regra mora num helper só (`avatarInitials`, utils/avatarColor.js), o mesmo do
 * visualizador de mídia, do cartão de contato e dos participantes do grupo.
 */
const initials = avatarInitials;

function digitsOnly(v) {
  return String(v || "").replace(/\D/g, "");
}

/** Abre o discador do aparelho sem sair da SPA (`location.href` pode desmontar o atendimento). */
function openDeviceCall(digits) {
  const d = String(digits || "").replace(/\D/g, "");
  if (!d) return false;
  try {
    const a = document.createElement("a");
    a.href = `tel:${d}`;
    a.setAttribute("aria-hidden", "true");
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    return true;
  } catch {
    return false;
  }
}

function getSidebarStatusKey(conversa) {
  const s = getStatusAtendimentoEffective(conversa);
  if (
    s === "em_atendimento" &&
    conversa?.atendente_id != null &&
    conversa?.aguardando_cliente_desde != null
  ) {
    return "aguardando_cliente";
  }
  return s;
}

async function copyText(text) {
  const t = String(text || "");
  if (!t) return false;
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(t);
      return true;
    }
  } catch (_) {}

  // fallback (ambientes / permissões)
  try {
    const el = document.createElement("textarea");
    el.value = t;
    el.setAttribute("readonly", "true");
    el.style.position = "fixed";
    el.style.left = "-9999px";
    el.style.top = "-9999px";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return !!ok;
  } catch (_) {
    return false;
  }
}

const NEXT_CONTACT_MARKER = "[NEXT_CONTACT]";

function parseNextContactFromObservacoes(raw) {
  const s = String(raw || "");
  const lines = s.split(/\r?\n/);
  let found = null;
  const kept = [];

  for (const line of lines) {
    const m = String(line || "").match(
      /^\s*\[NEXT_CONTACT\]\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})(?:\s*\|\s*(.*))?\s*$/
    );
    if (!found && m) {
      found = { date: m[1], time: m[2], note: (m[3] || "").trim() };
      continue;
    }
    kept.push(line);
  }

  const text = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { meta: found, text };
}

function buildObservacoesWithNextContact(text, meta) {
  const t = String(text || "").trim();
  const lines = [];
  if (meta?.date && meta?.time) {
    const note = String(meta?.note || "").replace(/\r?\n/g, " ").trim();
    lines.push(`${NEXT_CONTACT_MARKER} ${meta.date} ${meta.time}${note ? ` | ${note}` : ""}`);
  }
  if (t) lines.push(t);
  const out = lines.join("\n\n").trim();
  return out ? out : null;
}

function diffObject(before, after) {
  const b = before || {};
  const a = after || {};
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  const out = {};
  for (const k of keys) {
    const bv = b[k];
    const av = a[k];
    const nb = bv == null ? null : String(bv);
    const na = av == null ? null : String(av);
    if (nb !== na) out[k] = { before: bv ?? null, after: av ?? null };
  }
  return out;
}

/** Remove etiquetas duplicadas por nome (cai para id quando não há nome). Mantém a 1ª ocorrência. */
function dedupeTagsSidebar(tags) {
  if (!Array.isArray(tags) || tags.length <= 1) return Array.isArray(tags) ? tags : [];
  const seen = new Set();
  const out = [];
  for (const t of tags) {
    if (!t) continue;
    const nome = String(t.nome ?? "").trim().toLowerCase();
    const key = nome ? `n:${nome}` : t.id != null ? `i:${String(t.id)}` : "";
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(t);
  }
  return out;
}

function ProfilePhotoButton({
  photoUrl,
  photoError,
  initialsLabel,
  canZoom,
  name,
  tint = null,
  onError,
  onOpen,
}) {
  const label = canZoom
    ? `Ver foto de ${name || "contato"}`
    : (name ? `Foto de ${name}` : "Foto do contato");
  // Sem foto: a mesma cor OKLCH do card da lista e do cabeçalho (26/11/2026), não o cinza.
  const semFoto = !photoUrl || photoError;
  return (
    <button
      type="button"
      className={`wa-sideCliente-photoBtn${canZoom ? " isZoomable" : ""}`}
      onClick={onOpen}
      disabled={!canZoom}
      title={canZoom ? "Ver foto ampliada" : undefined}
      aria-label={label}
    >
      <span
        className={`wa-sideCliente-photo${semFoto && tint ? " wa-sideCliente-photo--tint" : ""}`}
        style={semFoto && tint ? { "--wa-avatar-tint": tint } : undefined}
        aria-hidden="true"
      >
        <span className="wa-sideCliente-avatarFallback">
          {initialsLabel || <User className="wa-sideCliente-avatarIcon" strokeWidth={1.75} aria-hidden="true" />}
        </span>
        {photoUrl && !photoError ? (
          <img
            className="wa-sideCliente-avatarImg"
            src={photoUrl}
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            onError={onError}
          />
        ) : null}
      </span>
    </button>
  );
}

function ProfileInfoRow({ label, children }) {
  if (children == null || children === false || children === "") return null;
  return (
    <div className="wa-sideCliente-kv">
      <span className="wa-sideCliente-kvLabel">{label}</span>
      <div className="wa-sideCliente-kvValue">{children}</div>
    </div>
  );
}

export default function SidebarCliente({
  open,
  onClose,
  onOpenAvatar,
  onStartWhatsappCall,
  callSending = false,
  whatsappInstanceProvider = null,
  conversa,
  tags,
  tempoSemResponder,
  onObservacaoSaved,
  isGroup,
}) {
  const user = useAuthStore((s) => s.user);
  const showToast = useNotificationStore((s) => s.showToast);
  const panelRef = useRef(null);
  const nomeInputRef = useRef(null);
  const skipNomeBlurSaveRef = useRef(false);
  const savingNomeLockRef = useRef(false);
  const [avatarImgError, setAvatarImgError] = useState(false);

  /*
   * A2-04 (27/11/2026): no celular o "voltar" fecha o painel "Dados do contato" (e o do grupo,
   * que sai daqui também), não a conversa. Autocontido: o ConversaView não precisa saber.
   * A foto ampliada por cima empilha a própria entrada — o voltar fecha só ela.
   */
  useMobileOverlayBack(Boolean(open), onClose, "sideCliente");

  useEffect(() => {
    if (!open) return undefined;
    const closeIfOutside = (event) => {
      const panel = panelRef.current;
      const target = event?.target;
      if (!panel || !(target instanceof Node)) return;
      if (panel.contains(target)) return;
      if (typeof target.closest === "function") {
        if (target.closest(".wa-sideCliente")) return;
        if (target.closest(".wa-header-left")) return;
        if (target.closest(".wa-mediaViewerOverlay")) return;
        /* Camadas que o próprio painel abre e que vão para o <body> (portal): a confirmação de
           excluir/sair do grupo e o "Adicionar em massa". Sem isto, no celular o touchstart no
           diálogo fechava o painel — e desmontava o diálogo antes de o toque virar clique. */
        if (target.closest(".ds-confirm-overlay")) return;
        if (target.closest(".wa-modalOverlay")) return;
      }
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement &&
        panel.contains(active) &&
        (active.type === "date" || active.type === "time")
      ) {
        return;
      }
      if (
        active instanceof HTMLInputElement &&
        panel.contains(active) &&
        active.id === "side-cliente-nome"
      ) {
        active.blur();
      }
      onClose?.();
    };
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", closeIfOutside);
      document.addEventListener("touchstart", closeIfOutside, { passive: true });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", closeIfOutside);
      document.removeEventListener("touchstart", closeIfOutside);
    };
  }, [open, onClose]);

  const clienteId = useMemo(() => {
    const id = conversa?.cliente_id ?? conversa?.cliente?.id ?? null;
    return id != null && id !== "" ? String(id) : null;
  }, [conversa]);
  // Cliente exibido AGORA — o painel continua aberto ao trocar de conversa, então uma
  // resposta de salvar que chega depois da troca não pode reidratar o formulário do
  // cliente seguinte com os dados do anterior (salvaria no cadastro errado).
  const clienteIdAtualRef = useRef(clienteId);
  useEffect(() => {
    clienteIdAtualRef.current = clienteId;
  }, [clienteId]);

  const canEdit = useMemo(() => {
    if (isGroup) return false;
    if (user?.id == null) return false;
    const perfil = String(user?.perfil || "").toLowerCase();
    if (perfil === "admin" || perfil === "supervisor") return true;
    if (conversa?.atendente_id == null || conversa?.atendente_id === "") return false;
    return String(conversa.atendente_id) === String(user.id);
  }, [isGroup, user?.id, user?.perfil, conversa?.atendente_id]);

  // Observação do atendimento: liberada para TODOS os perfis, mesmo sem assumir a conversa.
  // Exige cadastro existente — criar/vincular cadastro continua exigindo `canEdit`.
  // O PUT /clientes/:id não tem gate de perfil/atendente (só company_id do JWT).
  const canEditObs = useMemo(() => {
    if (canEdit) return true;
    if (isGroup) return false;
    if (user?.id == null) return false;
    return Boolean(clienteId);
  }, [canEdit, isGroup, user?.id, clienteId]);

  const [cliente, setCliente] = useState(null);
  const [clienteLoading, setClienteLoading] = useState(false);
  const [savingCliente, setSavingCliente] = useState(false);
  const [creatingCliente, setCreatingCliente] = useState(false);

  const [cliNome, setCliNome] = useState("");
  const [cliEmail, setCliEmail] = useState("");
  const [cliEmpresa, setCliEmpresa] = useState("");
  const [cliObsText, setCliObsText] = useState("");

  const [nextDate, setNextDate] = useState("");
  const [nextTime, setNextTime] = useState("");
  const [nextNote, setNextNote] = useState("");

  const [clienteBase, setClienteBase] = useState({
    nome: "",
    email: "",
    empresa: "",
    observacoes: "",
    nextDate: "",
    nextTime: "",
    nextNote: "",
  });
  const [nomeContatoBase, setNomeContatoBase] = useState("");
  const [nomeFieldFocused, setNomeFieldFocused] = useState(false);
  const [savingNomeContato, setSavingNomeContato] = useState(false);
  const [deletingContact, setDeletingContact] = useState(false);
  /* A3-03 (27/11/2026): a confirmação de "Excluir contato" era o window.confirm cinza do
     navegador — sem botão de perigo, sem foco preso. Agora é o ConfirmDialog do sistema. */
  const [confirmExcluirOpen, setConfirmExcluirOpen] = useState(false);
  const excluirBtnRef = useRef(null);
  const skipClienteHydrateRef = useRef(false);
  /* Nome gravado SEM letras (o telefone salvo como nome, bug antigo): a tela mostra o campo vazio
     com "Adicionar nome", mas salvar outros campos não pode apagar o que está no banco. */
  const nomeGravadoSemLetrasRef = useRef("");

  const hydrateFromCliente = useCallback((c) => {
    if (skipClienteHydrateRef.current) return;
    const fromCliente = c?.nome != null ? String(c.nome).trim() : "";
    const liveConv = useConversaStore.getState().conversa;
    const fromConversa = String(getDisplayName(liveConv) || getDisplayName(conversa) || "").trim();
    const nomeBruto = fromCliente || (fromConversa && fromConversa !== "Contato" ? fromConversa : "");
    // Sem nenhuma letra não é nome (é o telefone formatado do getDisplayName ou o número gravado).
    const nome = temLetra(nomeBruto) ? nomeBruto : "";
    nomeGravadoSemLetrasRef.current = fromCliente && !temLetra(fromCliente) ? fromCliente : "";
    const email = c?.email != null ? String(c.email) : "";
    const empresa = c?.empresa != null ? String(c.empresa) : "";
    const obsRaw = c?.observacoes != null ? String(c.observacoes) : "";

    const parsed = parseNextContactFromObservacoes(obsRaw);
    const meta = parsed.meta || {};

    setCliNome(nome);
    setCliEmail(email);
    setCliEmpresa(empresa);
    setCliObsText(parsed.text || "");
    setNextDate(meta.date || "");
    setNextTime(meta.time || "");
    setNextNote(meta.note || "");

    setClienteBase({
      nome,
      email,
      empresa,
      observacoes: parsed.text || "",
      nextDate: meta.date || "",
      nextTime: meta.time || "",
      nextNote: meta.note || "",
    });
    setNomeContatoBase(nome);
  }, [conversa?.id]);

  // Semente imediata da observação/próximo contato a partir do que já veio na conversa
  // (mesma coluna `clientes.observacoes` que `loadCliente` buscará em seguida). Evita o "flash"
  // em branco ao abrir e garante que o marcador [NEXT_CONTACT] nunca apareça no textarea.
  useEffect(() => {
    if (!open || isGroup) return;
    const raw = conversa?.observacao != null ? String(conversa.observacao) : "";
    const parsed = parseNextContactFromObservacoes(raw);
    const meta = parsed.meta || {};
    setCliObsText(parsed.text || "");
    setNextDate(meta.date || "");
    setNextTime(meta.time || "");
    setNextNote(meta.note || "");
    setClienteBase((prev) => ({
      ...prev,
      observacoes: parsed.text || "",
      nextDate: meta.date || "",
      nextTime: meta.time || "",
      nextNote: meta.note || "",
    }));
    // Só semeia ao abrir/trocar de conversa — não a cada tecla digitada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, conversa?.id, isGroup]);

  const loadClienteSeqRef = useRef(0);
  const loadCliente = useCallback(async () => {
    if (!open || isGroup) return;
    // Guard de corrida: trocar de conversa com o painel aberto podia deixar a resposta
    // ANTIGA chegar depois da nova e preencher o formulário com o cliente errado
    // (risco de salvar observações/nome no cadastro errado, não só de render).
    const reqId = ++loadClienteSeqRef.current;
    if (!clienteId) {
      setCliente(null);
      return;
    }

    setClienteLoading(true);
    try {
      // 1) tenta endpoint direto /clientes/:id (se existir)
      let c = null;
      try {
        c = await cfg.getCliente(clienteId);
      } catch (_) {
        c = null;
      }

      // 2) fallback: busca por palavra (telefone) e encontra pelo id
      if (!c) {
        const tel = digitsOnly(conversa?.cliente_telefone || conversa?.cliente?.telefone || conversa?.telefone || "");
        const list = await cfg.getClientes(tel ? { palavra: tel } : {});
        const arr = Array.isArray(list) ? list : [];
        c = arr.find((x) => String(x?.id) === String(clienteId)) || null;
      }

      if (reqId !== loadClienteSeqRef.current) return;
      setCliente(c);
      hydrateFromCliente(c || {});
    } catch (e) {
      if (reqId !== loadClienteSeqRef.current) return;
      console.error("Erro ao carregar cliente:", e);
      setCliente(null);
      // mantém valores atuais (não quebra a UI)
    } finally {
      if (reqId === loadClienteSeqRef.current) setClienteLoading(false);
    }
  }, [open, isGroup, clienteId, conversa?.id, conversa?.cliente_telefone, conversa?.telefone, conversa?.cliente?.telefone, hydrateFromCliente]);

  useEffect(() => {
    loadCliente();
  }, [loadCliente]);

  const responsavelNome = useMemo(() => {
    // hoje só temos o id do atendente; mostramos “Você” quando for o próprio usuário logado
    if (conversa?.atendente_id == null || conversa?.atendente_id === "") return "Nenhum responsável";
    const nome = conversa?.atendente_nome;
    if (nome) return user && Number(user.id) === Number(conversa.atendente_id) ? "Você" : nome;
    if (user && Number(user.id) === Number(conversa.atendente_id)) return "Você";
    return "Responsável (ID #" + conversa.atendente_id + ")";
  }, [conversa?.atendente_id, conversa?.atendente_nome, user]);

  /** Nome alinhado com lista e cabeçalho: contato_nome (WhatsApp) primeiro, evitando trocar para cliente.nome ao enviar msg */
  const clienteNome = useMemo(() => getDisplayName(conversa), [conversa]);
  const nomesVinculados = useMemo(() => {
    const list = Array.isArray(cliente?.nomes_vinculados)
      ? cliente.nomes_vinculados
      : Array.isArray(conversa?.nomes_vinculados)
        ? conversa.nomes_vinculados
        : [];
    const principal = String(clienteNome || cliente?.nome || "").replace(/\s+/g, " ").trim().toLowerCase();
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const nome = String(item?.nome || item || "").replace(/\s+/g, " ").trim();
      if (!nome) continue;
      const key = nome.toLowerCase();
      if (principal && key === principal) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      const serie = String(item?.serie || "").trim();
      out.push({ nome, serie: serie || null });
    }
    return out;
  }, [cliente, conversa, clienteNome]);

  // Nunca exibir LID (lid:xxx) como telefone — é identificador interno do WhatsApp
  const telefone = useMemo(() => {
    const raw =
      conversa?.cliente_telefone ||
      conversa?.telefone_exibivel ||
      conversa?.cliente?.telefone ||
      conversa?.telefone ||
      "";
    const s = String(raw || "").trim();
    if (s.toLowerCase().startsWith("lid:")) return "";
    return s;
  }, [conversa]);

  const telDigits = useMemo(() => digitsOnly(telefone), [telefone]);
  const telefoneCadastro = useMemo(() => {
    const raw = String(telefone || "").trim();
    if (raw.startsWith("+")) return raw;
    if (telDigits) return `+${telDigits}`;
    return "";
  }, [telefone, telDigits]);

  const isWhapiInstance =
    String(conversa?.whatsapp_instance_provider || whatsappInstanceProvider || "").toLowerCase() === "whapi";
  const rawCallDest = String(
    conversa?.telefone ||
      conversa?.cliente_telefone ||
      conversa?.cliente?.telefone ||
      conversa?.chat_lid ||
      ""
  ).trim();
  const hasLidDest =
    /@lid/i.test(rawCallDest) ||
    /^lid:/i.test(rawCallDest) ||
    Boolean(String(conversa?.chat_lid || "").trim());
  const canWhatsappCall = Boolean(onStartWhatsappCall) && isWhapiInstance && (Boolean(telDigits) || hasLidDest);
  const canCall = Boolean(telDigits) || canWhatsappCall;

  const handleLigar = useCallback(() => {
    if (callSending) return;
    const deviceCallOpened = telDigits ? openDeviceCall(telDigits) : false;
    if (canWhatsappCall) {
      onStartWhatsappCall?.({ deviceCallOpened });
    }
  }, [callSending, telDigits, canWhatsappCall, onStartWhatsappCall]);

  const canDeleteContact = useMemo(() => {
    if (isGroup) return false;
    const role = String(user?.perfil || user?.role || "").toLowerCase();
    return role === "admin";
  }, [isGroup, user?.perfil, user?.role]);

  const nomeParaExcluir = useMemo(
    () => String(cliNome || clienteNome || telefone || "").trim(),
    [cliNome, clienteNome, telefone]
  );

  const pedirConfirmacaoExcluir = useCallback(() => {
    if (!conversa?.id || deletingContact) return;
    setConfirmExcluirOpen(true);
  }, [conversa?.id, deletingContact]);

  const cancelarExcluirContato = useCallback(() => setConfirmExcluirOpen(false), []);

  /* O window.confirm travava a tela; o diálogo não. Se o painel fechar ou a conversa mudar com
     ele aberto, a pergunta some — nunca confirma a exclusão de OUTRO contato, nem reaparece
     sozinha ao reabrir o painel. */
  useEffect(() => {
    setConfirmExcluirOpen(false);
  }, [open, conversa?.id]);

  /** Só roda depois do "Excluir contato" no ConfirmDialog. */
  const handleExcluirContato = useCallback(async () => {
    setConfirmExcluirOpen(false);
    const convId = conversa?.id;
    if (!convId || deletingContact) return;

    setDeletingContact(true);
    try {
      const resp = await apagarConversaCompleta(convId);
      const noWhatsapp = resultadoExclusaoNoWhatsapp(resp);
      useChatStore.getState().removeChat(convId);
      try {
        removeChatIdFromFilterRowCaches(undefined, convId);
      } catch (_) {}
      /* A exclusão demora (passa pelo WhatsApp): nesse tempo o atendente pode ter voltado à lista
         e aberto OUTRA conversa. Só limpa a tela se a excluída ainda for a aberta (29/11/2026:
         limpava a que estivesse aberta, no celular e no computador). */
      const abertaAgora = useConversaStore.getState().selectedId;
      const nenhumaAberta = abertaAgora == null || abertaAgora === "";
      if (nenhumaAberta || String(abertaAgora) === String(convId)) {
        useConversaStore.getState().setSelectedId?.(null);
        useConversaStore.setState({
          conversa: null,
          mensagens: [],
          tags: [],
        });
        onClose?.();
        consumirEntradaDaConversaFechada();
      }
      showToast?.(
        noWhatsapp.ok
          ? { type: "success", title: "Contato excluído", message: "Conversa, mensagens e cadastro foram removidos, também no WhatsApp do celular." }
          : { type: "warning", title: "Contato excluído do sistema", message: noWhatsapp.aviso }
      );
    } catch (err) {
      showToast?.({
        type: "error",
        title: "Não foi possível excluir o contato",
        message: friendlyErrorMessage(err, "Tente novamente."),
      });
    } finally {
      setDeletingContact(false);
    }
  }, [conversa?.id, deletingContact, onClose, showToast]);

  const syncNomeContatoFromConversa = useCallback(() => {
    const dn = String(getDisplayName(conversa) || "").trim();
    const fallbackPhone = String(telefone || "").trim();
    const isPhoneLabel =
      !dn ||
      dn === "Contato" ||
      !temLetra(dn) ||
      (fallbackPhone && (dn === fallbackPhone || dn === telefoneCadastro));
    const initial = isPhoneLabel ? "" : dn;
    setCliNome(initial);
    setNomeContatoBase(initial);
  }, [conversa, telefone, telefoneCadastro]);

  useEffect(() => {
    if (!open || isGroup) return;
    if (clienteId && clienteLoading) return;
    if (!clienteId) syncNomeContatoFromConversa();
  }, [open, isGroup, clienteId, clienteLoading, syncNomeContatoFromConversa]);

  const empresaDisplay = useMemo(() => {
    const v =
      String(cliEmpresa || "").trim() ||
      String(cliente?.empresa || "").trim() ||
      String(conversa?.cliente?.empresa || "").trim() ||
      String(conversa?.cliente_empresa || "").trim() ||
      String(conversa?.empresa || "").trim();
    return v || "";
  }, [cliEmpresa, cliente?.empresa, conversa?.cliente?.empresa, conversa?.cliente_empresa, conversa?.empresa]);

  const fotoPerfil = useMemo(() => {
    const url = isGroup
      ? (conversa?.foto_grupo ?? null)
      : (conversa?.foto_perfil ?? conversa?.foto_perfil_contato_cache ?? conversa?.cliente?.foto_perfil ?? conversa?.clientes?.foto_perfil ?? null);
    const s = url ? String(url).trim() : "";
    // Foto de host de terceiros vai pelo /media/proxy — ver utils/avatarProxyUrl.js.
    return s && s.startsWith("http") ? getAvatarImageSrc(s) || s : null;
  }, [conversa, isGroup]);

  useEffect(() => {
    setAvatarImgError(false);
  }, [fotoPerfil]);

  const canZoomPhoto = Boolean(fotoPerfil && !avatarImgError && typeof onOpenAvatar === "function");

  const handleOpenProfilePhoto = useCallback(
    (e) => {
      if (!canZoomPhoto) return;
      const loaded = pickLoadedMediaSrcFromEvent(e) || fotoPerfil;
      const label = isGroup
        ? String(conversa?.nome_grupo || "Grupo")
        : String(clienteNome || cliNome || "Contato");
      onOpenAvatar(loaded, "imagem", label);
    },
    [canZoomPhoto, fotoPerfil, onOpenAvatar, isGroup, conversa?.nome_grupo, clienteNome, cliNome]
  );

  const setorAtual = useMemo(() => {
    if (conversa?.departamento_id == null) return "";
    return String(
      conversa?.setor || conversa?.departamento?.nome || conversa?.departamentos?.nome || ""
    ).trim();
  }, [
    conversa?.departamento_id,
    conversa?.setor,
    conversa?.departamento?.nome,
    conversa?.departamentos?.nome,
  ]);

  const instanceLabel = useMemo(() => {
    return String(
      conversa?.whatsapp_instance_nome ||
        conversa?.whatsappInstanceNome ||
        conversa?.whatsapp_instance_display_phone ||
        conversa?.whatsappInstanceDisplayPhone ||
        ""
    ).trim();
  }, [
    conversa?.whatsapp_instance_nome,
    conversa?.whatsappInstanceNome,
    conversa?.whatsapp_instance_display_phone,
    conversa?.whatsappInstanceDisplayPhone,
  ]);

  const handleCopyPhone = useCallback(async () => {
    if (!telefone) return;
    const ok = await copyText(telefone);
    showToast?.({
      type: ok ? "success" : "error",
      title: ok ? "Copiado" : "Falha",
      message: ok ? "Telefone copiado." : "Não foi possível copiar.",
    });
  }, [telefone, showToast]);

  const statusLabel = useMemo(() => {
    const s = getSidebarStatusKey(conversa);
    if (s === "em_atendimento") return "Em atendimento";
    if (s === "aguardando_cliente") return "Aguardando cliente";
    if (s === "pagamento_pendente") return "Pagamento pendente";
    if (s === "em_atraso") return "Em atraso";
    if (s === "mensagem_disparada") return "Mensagem disparada";
    if (s === "fechada") return "Finalizada";
    if (!s) return "Aberta";
    return s;
  }, [
    conversa?.status_atendimento,
    conversa?.status_atendimento_real,
    conversa?.atendente_id,
    conversa?.aguardando_cliente_desde,
  ]);

  const statusTone = useMemo(() => {
    const s = getSidebarStatusKey(conversa);
    if (s === "fechada") return "closed";
    if (s === "aguardando_cliente") return "awaiting";
    if (s === "em_atendimento" || s === "pagamento_pendente" || s === "em_atraso") return "active";
    return "open";
  }, [
    conversa?.status_atendimento,
    conversa?.status_atendimento_real,
    conversa?.atendente_id,
    conversa?.aguardando_cliente_desde,
  ]);

  const createdAt = useMemo(() => {
    if (!conversa?.criado_em) return "";
    try {
      return new Date(conversa.criado_em).toLocaleString();
    } catch {
      return "";
    }
  }, [conversa]);

  const crmHref = useMemo(() => {
    const base = import.meta.env?.VITE_CRM_URL ? String(import.meta.env.VITE_CRM_URL).trim() : "";
    if (!base || base === "#") return "";
    try {
      // suporta base com ou sem query
      const u = new URL(base, window.location.origin);
      if (telDigits) u.searchParams.set("telefone", telDigits);
      if (conversa?.cliente_id != null) u.searchParams.set("cliente_id", String(conversa.cliente_id));
      if (conversa?.id != null) u.searchParams.set("conversa_id", String(conversa.id));
      return u.toString();
    } catch {
      // fallback: concat simples
      const q = [];
      if (telDigits) q.push(`telefone=${encodeURIComponent(telDigits)}`);
      if (conversa?.cliente_id != null) q.push(`cliente_id=${encodeURIComponent(String(conversa.cliente_id))}`);
      if (conversa?.id != null) q.push(`conversa_id=${encodeURIComponent(String(conversa.id))}`);
      if (q.length === 0) return base;
      return base.includes("?") ? `${base}&${q.join("&")}` : `${base}?${q.join("&")}`;
    }
  }, [conversa?.cliente_id, conversa?.id, telDigits]);

  const safeAudit = useCallback(async (payload) => {
    try {
      await cfg.registrarAuditoria(payload);
    } catch (_) {
      // se o backend não suportar POST /config/auditoria, ignora (não quebra UX)
    }
  }, []);

  const isoFromDate = useCallback((d) => {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }, []);

  const todayISO = useMemo(() => isoFromDate(new Date()), [isoFromDate, open]);
  const tomorrowISO = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return isoFromDate(d);
  }, [isoFromDate, open]);

  const setDateToday = useCallback(() => {
    setNextDate(todayISO);
  }, [todayISO]);

  const setDateTomorrow = useCallback(() => {
    setNextDate(tomorrowISO);
  }, [tomorrowISO]);

  const handleLimparProximoContato = useCallback(() => {
    setNextDate("");
    setNextTime("");
    setNextNote("");
    showToast?.({ type: "info", title: "Limpo", message: "Próximo contato removido (não esqueça de salvar)." });
  }, [showToast]);

  const applyNomeContatoPatch = useCallback(
    (nomeTrim) => {
      if (!conversa?.id || !nomeTrim) return;
      const nomeOk = String(nomeTrim).trim();
      if (!nomeOk) return;
      const openConv = useConversaStore.getState().conversa;
      const sameOpen = openConv && String(openConv.id) === String(conversa.id);
      const patch = {
        id: conversa.id,
        contato_nome: nomeOk,
        nome_contato_cache: nomeOk,
        cliente_nome: nomeOk,
      };
      if (sameOpen && openConv?.cliente) {
        patch.cliente = { ...openConv.cliente, nome: nomeOk };
      }
      if (sameOpen && openConv?.clientes) {
        patch.clientes = { ...openConv.clientes, nome: nomeOk };
      }
      const apply = () => {
        useConversaStore.getState().patchConversa(patch);
        useChatStore.getState().renameChatContact(conversa.id, nomeOk);
      };
      if (typeof flushSync === "function") {
        try {
          flushSync(apply);
          return;
        } catch (_) {}
      }
      apply();
    },
    [conversa?.id]
  );

  const handleCriarEVincularCliente = useCallback(async () => {
    if (!canEdit) {
      showToast?.({ type: "error", title: "Somente leitura", message: "Assuma a conversa para cadastrar o cliente." });
      return false;
    }
    if (creatingCliente) return false;
    if (!conversa?.id) return false;
    if (!telefoneCadastro) {
      showToast?.({ type: "error", title: "Telefone obrigatório", message: "Não foi possível identificar o telefone deste contato para criar o cadastro." });
      return false;
    }

    const date = String(nextDate || "").trim();
    const time = String(nextTime || "").trim();
    const note = String(nextNote || "").trim();
    const hasAny = Boolean(date || time || note);
    const hasDt = Boolean(date && time);
    if (hasAny && !hasDt && (date || time)) {
      showToast?.({
        type: "error",
        title: "Preencha dia e hora",
        message: "Para agendar o próximo contato, informe o dia e o horário (ou limpe os campos).",
      });
      return false;
    }

    const observacoes = buildObservacoesWithNextContact(cliObsText, hasDt ? { date, time, note } : null);

    setCreatingCliente(true);
    try {
      const payload = {
        telefone: telefoneCadastro,
        nome: String(cliNome || "").trim() || null,
        email: String(cliEmail || "").trim() || null,
        empresa: String(cliEmpresa || "").trim() || null,
        observacoes,
      };

      const createdRes = await cfg.criarCliente(payload);
      const created =
        createdRes?.cliente ||
        createdRes?.data?.cliente ||
        createdRes?.data ||
        createdRes;
      const newId =
        created?.id ??
        createdRes?.id ??
        createdRes?.cliente_id ??
        createdRes?.cliente?.id ??
        null;

      if (!newId) throw new Error("Cadastro criado, mas sem ID retornado pelo servidor.");

      await vincularClienteConversa(conversa.id, newId);

      safeAudit({
        acao: "detalhes_cliente_criar_e_vincular",
        conversa_id: conversa.id,
        cliente_id: newId,
        usuario_id: user?.id ?? null,
        usuario: user?.nome || user?.email || null,
        diff: diffObject(
          { cliente_id: null },
          {
            cliente_id: String(newId),
            telefone: telefoneCadastro,
            nome: payload.nome || "",
            email: payload.email || "",
            empresa: payload.empresa || "",
            proximo_contato_dia: hasDt ? date : "",
            proximo_contato_hora: hasDt ? time : "",
            proximo_contato_lembrete: hasDt ? note : "",
          }
        ),
        criado_em: new Date().toISOString(),
      });

      const nomeTrim = String(payload.nome || "").trim();
      if (nomeTrim) {
        try {
          const dataNome = await atualizarNomeContatoConversa(conversa.id, nomeTrim);
          const nomeOk = String(dataNome?.conversa?.contato_nome || nomeTrim).trim();
          applyNomeContatoPatch(nomeOk);
          setNomeContatoBase(nomeOk);
          setCliNome(nomeOk);
        } catch (_) {
          applyNomeContatoPatch(nomeTrim);
        }
      }
      showToast?.({ type: "success", title: "Cadastro criado", message: "Cliente cadastrado e vinculado à conversa." });
      onObservacaoSaved?.();
      return true;
    } catch (e) {
      console.error("Erro ao criar/vincular cliente:", e);
      showToast?.({
        type: "error",
        title: "Falha ao cadastrar",
        message: friendlyErrorMessage(e, "Não foi possível criar e vincular o cliente."),
      });
      return false;
    } finally {
      setCreatingCliente(false);
    }
  }, [
    canEdit,
    creatingCliente,
    conversa?.id,
    telefoneCadastro,
    cliNome,
    cliEmail,
    cliEmpresa,
    cliObsText,
    nextDate,
    nextTime,
    nextNote,
    showToast,
    safeAudit,
    user?.id,
    user?.nome,
    user?.email,
    onObservacaoSaved,
    applyNomeContatoPatch,
  ]);

  const handleSalvarNomeContato = useCallback(async (nomeOverride) => {
    if (!conversa?.id || savingNomeContato || savingNomeLockRef.current) return false;
    if (!canEdit) {
      showToast?.({
        type: "error",
        title: "Somente leitura",
        message: "Assuma a conversa para editar o nome.",
      });
      return false;
    }
    const nomeTrim = String(nomeOverride != null ? nomeOverride : cliNome || "").trim();
    const prevNome = String(nomeContatoBase || "").trim();
    if (nomeTrim === prevNome) return true;
    if (!nomeTrim) {
      if (prevNome) setCliNome(prevNome);
      showToast?.({ type: "error", title: "Nome obrigatório", message: "Informe o nome do contato." });
      return false;
    }
    savingNomeLockRef.current = true;
    setSavingNomeContato(true);
    skipClienteHydrateRef.current = true;
    setCliNome(nomeTrim);
    setNomeContatoBase(nomeTrim);
    applyNomeContatoPatch(nomeTrim);
    const confirmarNomeSalvo = (nomeOk, clienteRow = null) => {
      const finalNome = String(nomeOk || nomeTrim).trim();
      setCliNome(finalNome);
      setNomeContatoBase(finalNome);
      applyNomeContatoPatch(finalNome);
      if (clienteRow) {
        setCliente(clienteRow);
        const parsed = parseNextContactFromObservacoes(
          clienteRow?.observacoes != null ? String(clienteRow.observacoes) : ""
        );
        setClienteBase((prev) => ({
          ...prev,
          nome: finalNome,
          email: clienteRow?.email != null ? String(clienteRow.email) : prev.email,
          empresa: clienteRow?.empresa != null ? String(clienteRow.empresa) : prev.empresa,
          observacoes: parsed.text || prev.observacoes,
        }));
      } else {
        setClienteBase((prev) => ({ ...prev, nome: finalNome }));
      }
      showToast?.({ type: "success", title: "Nome atualizado", message: "O nome do contato foi salvo." });
      return true;
    };

    try {
      const data = await atualizarNomeContatoConversa(conversa.id, nomeTrim);
      const nomeOk = String(data?.conversa?.nome_contato_cache || data?.conversa?.contato_nome || nomeTrim).trim();
      return confirmarNomeSalvo(nomeOk, data?.cliente || null);
    } catch (e) {
      const status = Number(e?.response?.status) || 0;
      if (status !== 400 && status !== 403 && status !== 404 && clienteId) {
        try {
          const updated = await cfg.atualizarCliente(clienteId, { nome: nomeTrim });
          const clienteRow = updated?.id ? updated : { ...(updated || {}), id: clienteId, nome: nomeTrim };
          return confirmarNomeSalvo(nomeTrim, clienteRow);
        } catch (fallbackErr) {
          console.error("Erro ao salvar nome do contato (fallback cliente):", fallbackErr);
        }
      }
      console.error("Erro ao salvar nome do contato:", e);
      if (prevNome) applyNomeContatoPatch(prevNome);
      setNomeContatoBase(prevNome);
      setCliNome(nomeTrim);
      showToast?.({
        type: "error",
        title: "Falha ao salvar nome",
        message: friendlyErrorMessage(e, "Tente novamente."),
      });
      return false;
    } finally {
      savingNomeLockRef.current = false;
      skipClienteHydrateRef.current = false;
      setSavingNomeContato(false);
    }
  }, [
    conversa?.id,
    savingNomeContato,
    canEdit,
    cliNome,
    clienteId,
    nomeContatoBase,
    showToast,
    applyNomeContatoPatch,
  ]);

  const hasNomeContatoChanges = useMemo(() => {
    return String(cliNome || "").trim() !== String(nomeContatoBase || "").trim();
  }, [cliNome, nomeContatoBase]);

  const hasClienteChanges = useMemo(() => {
    const norm = (v) => String(v || "");
    const nomeChanged = norm(cliNome).trim() !== norm(clienteBase.nome).trim();
    return (
      (!hasNomeContatoChanges && nomeChanged) ||
      norm(cliEmail).trim() !== norm(clienteBase.email).trim() ||
      norm(cliEmpresa).trim() !== norm(clienteBase.empresa).trim() ||
      norm(cliObsText).trim() !== norm(clienteBase.observacoes).trim() ||
      norm(nextDate) !== norm(clienteBase.nextDate) ||
      norm(nextTime) !== norm(clienteBase.nextTime) ||
      norm(nextNote).trim() !== norm(clienteBase.nextNote).trim()
    );
  }, [cliNome, cliEmail, cliEmpresa, cliObsText, nextDate, nextTime, nextNote, clienteBase, hasNomeContatoChanges]);

  const handleSalvarCliente = useCallback(async () => {
    if (!clienteId || savingCliente) return false;
    if (!canEdit) {
      showToast?.({
        type: "error",
        title: "Somente leitura",
        message: "Assuma a conversa para editar/salvar detalhes.",
      });
      return false;
    }

    const date = String(nextDate || "").trim();
    const time = String(nextTime || "").trim();
    const note = String(nextNote || "").trim();

    // validação: se um dos dois foi preenchido, exige ambos
    const hasAny = Boolean(date || time || note);
    const hasDt = Boolean(date && time);
    if (hasAny && !hasDt && (date || time)) {
      showToast?.({
        type: "error",
        title: "Preencha dia e hora",
        message: "Para agendar o próximo contato, informe o dia e o horário (ou limpe os campos).",
      });
      return false;
    }

    const observacoes = buildObservacoesWithNextContact(cliObsText, hasDt ? { date, time, note } : null);

    setSavingCliente(true);
    try {
      const before = {
        nome: clienteBase.nome,
        email: clienteBase.email,
        empresa: clienteBase.empresa,
        observacoes: clienteBase.observacoes,
        proximo_contato_dia: clienteBase.nextDate,
        proximo_contato_hora: clienteBase.nextTime,
        proximo_contato_lembrete: clienteBase.nextNote,
      };
      const payload = {
        nome: String(cliNome || "").trim() || nomeGravadoSemLetrasRef.current || null,
        email: String(cliEmail || "").trim() || null,
        empresa: String(cliEmpresa || "").trim() || null,
        observacoes,
      };
      const updated = await cfg.atualizarCliente(clienteId, payload);
      if (clienteIdAtualRef.current === clienteId) {
        setCliente(updated || { ...(cliente || {}), ...payload, id: clienteId });
        hydrateFromCliente(updated || { ...(cliente || {}), ...payload, id: clienteId });
      }
      const nomeTrim = String(cliNome || "").trim();
      if (nomeTrim && String(nomeTrim) !== String(nomeContatoBase || "").trim()) {
        applyNomeContatoPatch(nomeTrim);
        try {
          const dataNome = await atualizarNomeContatoConversa(conversa.id, nomeTrim);
          const nomeOk = String(dataNome?.conversa?.contato_nome || dataNome?.conversa?.nome_contato_cache || nomeTrim).trim();
          applyNomeContatoPatch(nomeOk);
          setNomeContatoBase(nomeOk);
          setCliNome(nomeOk);
        } catch (nomeErr) {
          console.error("Erro ao sincronizar nome do contato após salvar cliente:", nomeErr);
          applyNomeContatoPatch(nomeTrim);
          setNomeContatoBase(nomeTrim);
        }
      } else if (nomeTrim) {
        applyNomeContatoPatch(nomeTrim);
      }
      showToast?.({ type: "success", title: "Cliente salvo", message: "Dados do cliente atualizados com sucesso." });
      const after = {
        nome: String(cliNome || "").trim() || "",
        email: String(cliEmail || "").trim() || "",
        empresa: String(cliEmpresa || "").trim() || "",
        observacoes: String(cliObsText || "").trim() || "",
        proximo_contato_dia: date || "",
        proximo_contato_hora: time || "",
        proximo_contato_lembrete: note || "",
      };
      safeAudit({
        acao: "detalhes_cliente_salvar_cadastro",
        conversa_id: conversa?.id ?? null,
        cliente_id: clienteId,
        usuario_id: user?.id ?? null,
        usuario: user?.nome || user?.email || null,
        diff: diffObject(before, after),
        criado_em: new Date().toISOString(),
      });
      onObservacaoSaved?.(); // reaproveita refresh da tela (se necessário)
      return true;
    } catch (e) {
      console.error("Erro ao salvar cliente:", e);
      showToast?.({
        type: "error",
        title: "Falha ao salvar cliente",
        message: friendlyErrorMessage(e, "Não foi possível salvar."),
      });
      return false;
    } finally {
      setSavingCliente(false);
    }
  }, [
    clienteId,
    savingCliente,
    canEdit,
    cliNome,
    cliEmail,
    cliEmpresa,
    cliObsText,
    nextDate,
    nextTime,
    nextNote,
    showToast,
    onObservacaoSaved,
    hydrateFromCliente,
    cliente,
    clienteBase,
    safeAudit,
    conversa?.id,
    user?.id,
    user?.nome,
    user?.email,
    nomeContatoBase,
    applyNomeContatoPatch,
  ]);

  const savingAny = Boolean(savingCliente || creatingCliente || savingNomeContato || deletingContact);
  const hasAnyChanges = Boolean(hasClienteChanges || hasNomeContatoChanges);

  const hasObsChanges = useMemo(
    () => String(cliObsText || "").trim() !== String(clienteBase.observacoes || "").trim(),
    [cliObsText, clienteBase.observacoes]
  );

  /**
   * Salva SÓ a observação — caminho de quem não assumiu a conversa (canEditObs sem canEdit).
   * Preserva o "próximo contato" da base (campos travados para este usuário) e não envia
   * nome/e-mail/empresa.
   */
  const handleSalvarObservacao = useCallback(async () => {
    if (!clienteId || !canEditObs || savingCliente) return false;
    const base = clienteBase;
    const hasDt = Boolean(String(base.nextDate || "").trim() && String(base.nextTime || "").trim());
    const observacoes = buildObservacoesWithNextContact(
      cliObsText,
      hasDt ? { date: base.nextDate, time: base.nextTime, note: String(base.nextNote || "").trim() } : null
    );
    setSavingCliente(true);
    try {
      const updated = await cfg.atualizarCliente(clienteId, { observacoes });
      const row = updated?.id ? updated : { ...(cliente || {}), observacoes, id: clienteId };
      if (clienteIdAtualRef.current === clienteId) {
        setCliente(row);
        hydrateFromCliente(row);
      }
      showToast?.({ type: "success", title: "Observação salva", message: "A nota ficou salva no cadastro do cliente." });
      safeAudit({
        acao: "detalhes_cliente_salvar_observacao",
        conversa_id: conversa?.id ?? null,
        cliente_id: clienteId,
        usuario_id: user?.id ?? null,
        usuario: user?.nome || user?.email || null,
        diff: diffObject(
          { observacoes: base.observacoes || "" },
          { observacoes: String(cliObsText || "").trim() }
        ),
        criado_em: new Date().toISOString(),
      });
      onObservacaoSaved?.();
      return true;
    } catch (e) {
      console.error("Erro ao salvar observação:", e);
      showToast?.({
        type: "error",
        title: "Falha ao salvar observação",
        message: friendlyErrorMessage(e, "Não foi possível salvar."),
      });
      return false;
    } finally {
      setSavingCliente(false);
    }
  }, [
    clienteId,
    canEditObs,
    savingCliente,
    clienteBase,
    cliObsText,
    cliente,
    hydrateFromCliente,
    showToast,
    safeAudit,
    conversa?.id,
    user?.id,
    user?.nome,
    user?.email,
    onObservacaoSaved,
  ]);

  const handleSalvarTudo = useCallback(async () => {
    if (!canEdit) {
      if (canEditObs && !savingAny) {
        if (hasObsChanges) {
          await handleSalvarObservacao();
        } else {
          showToast?.({ type: "info", title: "Tudo certo", message: "Não há alterações pendentes." });
        }
        return;
      }
      showToast?.({
        type: "error",
        title: "Somente leitura",
        message: "Assuma a conversa para salvar alterações.",
      });
      return;
    }
    if (savingAny) return;

    let did = false;

    if (hasNomeContatoChanges) {
      did = true;
      await handleSalvarNomeContato();
    }

    if (clienteId) {
      if (hasClienteChanges) {
        did = true;
        await handleSalvarCliente();
      }
    } else if (hasClienteChanges) {
      did = true;
      await handleCriarEVincularCliente();
    }

    if (!did) {
      showToast?.({ type: "info", title: "Tudo certo", message: "Não há alterações pendentes." });
    }
  }, [
    canEdit,
    canEditObs,
    savingAny,
    hasClienteChanges,
    hasNomeContatoChanges,
    hasObsChanges,
    clienteId,
    handleSalvarNomeContato,
    handleSalvarCliente,
    handleSalvarObservacao,
    handleCriarEVincularCliente,
    showToast,
  ]);

  if (!open) return null;

  if (isGroup) {
    return (
      <SidebarGrupo
        open={open}
        onClose={onClose}
        onOpenAvatar={onOpenAvatar}
        conversa={conversa}
        panelRef={panelRef}
        statusTone={statusTone}
        statusLabel={statusLabel}
        createdAt={createdAt}
      />
    );
  }

  return (
    <div ref={panelRef} className="wa-sideCliente" role="dialog" aria-label="Dados do contato">
      <div className="wa-sideCliente-head">
        <div className="wa-sideCliente-titleBlock">
          <span className="wa-sideCliente-title">Dados do contato</span>
        </div>
        <button
          type="button"
          className="wa-iconBtn"
          onClick={onClose}
          title="Fechar"
          aria-label="Fechar"
        >
          <IconClose />
        </button>
      </div>

      <div className="wa-sideCliente-body">
        <section className="wa-sideCliente-profile" aria-label="Perfil do contato">
          <ProfilePhotoButton
            photoUrl={fotoPerfil}
            photoError={avatarImgError}
            initialsLabel={initials(cliNome || clienteNome)}
            tint={getAvatarColor(getDisplayName(conversa) || telefone || conversa?.id || "")}
            canZoom={canZoomPhoto}
            name={cliNome || clienteNome}
            onError={() => setAvatarImgError(true)}
            onOpen={handleOpenProfilePhoto}
          />
          <div className="wa-sideCliente-nameEdit">
            <span className="wa-sideCliente-nameEditLabel" id="side-cliente-nome-label">
              Nome do contato
            </span>
            <div className="wa-sideCliente-nameEditBox">
              {canEdit ? (
                <input
                  id="side-cliente-nome"
                  ref={nomeInputRef}
                  type="text"
                  className="wa-sideCliente-profileNameInput"
                  value={cliNome}
                  onChange={(e) => setCliNome(e.target.value)}
                  onFocus={() => setNomeFieldFocused(true)}
                  onBlur={(e) => {
                    setNomeFieldFocused(false);
                    if (skipNomeBlurSaveRef.current) {
                      skipNomeBlurSaveRef.current = false;
                      return;
                    }
                    void handleSalvarNomeContato(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.blur();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      skipNomeBlurSaveRef.current = true;
                      setCliNome(nomeContatoBase);
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="Adicionar nome"
                  disabled={savingAny}
                  aria-labelledby="side-cliente-nome-label"
                  title="Editar nome do contato"
                  maxLength={120}
                  autoComplete="off"
                  enterKeyHint="done"
                />
              ) : (
                <h2 className="wa-sideCliente-profileName" title={temLetra(clienteNome) ? clienteNome : "Sem nome"}>
                  {temLetra(clienteNome) ? clienteNome : "Sem nome"}
                </h2>
              )}
              <button
                type="button"
                className="wa-sideCliente-nameEditBtn"
                aria-label="Editar nome do contato"
                title={canEdit ? "Editar nome" : "Assuma a conversa para editar o nome"}
                disabled={savingAny}
                onMouseDown={(e) => {
                  if (canEdit) e.preventDefault();
                }}
                onClick={() => {
                  if (!canEdit) {
                    showToast?.({
                      type: "error",
                      title: "Somente leitura",
                      message: "Assuma a conversa para editar o nome.",
                    });
                    return;
                  }
                  const el = nomeInputRef.current;
                  if (!el) return;
                  el.focus();
                  const len = el.value.length;
                  try {
                    el.setSelectionRange(len, len);
                  } catch (_) {}
                }}
              >
                <IconPencil />
              </button>
            </div>
            <p className="wa-sideCliente-nameHint">
              {canEdit
                ? nomeFieldFocused
                  ? "Enter salva o nome"
                  : "Clique para editar o nome"
                : "Assuma a conversa para editar o nome"}
            </p>
          </div>
          <p className="wa-sideCliente-profilePhone">
            {telefone ? (
              <span className="wa-sideCliente-mono">{formatPhoneForDisplay(telefone) || telefone}</span>
            ) : (
              <span className="wa-sideCliente-muted">Sem telefone</span>
            )}
          </p>
          {empresaDisplay ? (
            <p className="wa-sideCliente-profileMeta" title={`Empresa: ${empresaDisplay}`}>{empresaDisplay}</p>
          ) : null}
          <span className={`wa-sideCliente-pill wa-sideCliente-pill--${statusTone}`}>{statusLabel}</span>
          <div className="wa-sideCliente-quickRow" aria-label="Ações rápidas">
            {canCall ? (
              <button
                type="button"
                className="wa-sideCliente-quickBtn"
                title={
                  canWhatsappCall && telDigits
                    ? "Ligar no telefone e tocar o WhatsApp do cliente"
                    : canWhatsappCall
                      ? "Tocar o WhatsApp do cliente"
                      : "Ligar"
                }
                aria-label="Ligar"
                disabled={callSending}
                onClick={handleLigar}
              >
                <IconPhone />
                <span>{callSending ? "Ligando…" : "Ligar"}</span>
              </button>
            ) : (
              <button type="button" className="wa-sideCliente-quickBtn" title="Sem telefone" disabled>
                <IconPhone />
                <span>Ligar</span>
              </button>
            )}
            <button
              type="button"
              className="wa-sideCliente-quickBtn"
              title="Copiar telefone"
              disabled={!telefone}
              onClick={handleCopyPhone}
            >
              <IconClipboard />
              <span>Copiar</span>
            </button>
            {crmHref ? (
              <a
                href={crmHref}
                target="_blank"
                rel="noopener noreferrer"
                className="wa-sideCliente-quickBtn"
                title="Abrir CRM"
                aria-label="Abrir CRM"
              >
                <IconLinkOut />
                <span>CRM</span>
              </a>
            ) : (
              <button type="button" className="wa-sideCliente-quickBtn" title="CRM não configurado" disabled>
                <IconLinkOut />
                <span>CRM</span>
              </button>
            )}
          </div>
        </section>

        <section className="wa-sideCliente-card" aria-label="Informações do contato">
          <ProfileInfoRow label="Telefone">
            {telefone ? <span className="wa-sideCliente-mono">{formatPhoneForDisplay(telefone) || telefone}</span> : "—"}
          </ProfileInfoRow>
          <ProfileInfoRow label="Setor">{setorAtual || "Sem setor"}</ProfileInfoRow>
          <ProfileInfoRow label="WhatsApp">{instanceLabel}</ProfileInfoRow>
          <ProfileInfoRow label="Responsável">{responsavelNome}</ProfileInfoRow>
          {tempoSemResponder != null ? (
            <ProfileInfoRow label="Sem responder">
              <span className="wa-sideCliente-slaValue">{tempoSemResponder}</span>
            </ProfileInfoRow>
          ) : null}
          <ProfileInfoRow label="Criado em">{createdAt}</ProfileInfoRow>
          {nomesVinculados.length > 0 ? (
            <ProfileInfoRow label="Também vinculado">
              {nomesVinculados.map((v) => (
                <div key={v.nome}>{v.serie ? `${v.nome} — ${v.serie}` : v.nome}</div>
              ))}
            </ProfileInfoRow>
          ) : null}
        </section>

        <section className="wa-sideCliente-section" aria-label="Cadastro do cliente">
          <div className="wa-sideCliente-sectionHead">
            <h3 className="wa-sideCliente-sectionTitle">Cliente</h3>
            <span className={`wa-sideCliente-miniPill ${canEdit ? "isEdit" : "isRead"}`}>
              {canEdit ? "Editando" : "Somente leitura"}
            </span>
          </div>
          {!canEdit ? (
            <div className="wa-sideCliente-lockHint">
              Para editar/salvar, você precisa <strong>assumir esta conversa</strong>.
              {canEditObs ? " A observação do atendimento, mais abaixo, continua liberada." : null}
            </div>
          ) : null}
          {!clienteId ? (
            <div className="wa-sideCliente-lockHint">
              Este contato ainda está <strong>sem cadastro</strong>. Você pode criar e vincular o cadastro aqui mesmo.
            </div>
          ) : null}
          {clienteLoading ? (
            <div className="wa-sideCliente-hint">Carregando cadastro do cliente…</div>
          ) : null}

          <div className="wa-sideCliente-schedule">
            <h4 className="wa-sideCliente-subTitle">Próximo contato</h4>
            <div className="wa-sideCliente-grid2">
              <div className="wa-sideCliente-field">
                <span className="wa-sideCliente-label">Dia</span>
                <input
                  type="date"
                  className="wa-sideCliente-input"
                  value={nextDate}
                  onChange={(e) => setNextDate(e.target.value)}
                  disabled={!canEdit || savingCliente || creatingCliente}
                />
                <div className="wa-sideCliente-miniActions">
                  <button type="button" className={`wa-miniBtn${nextDate === todayISO ? " isActive" : ""}`} onClick={setDateToday} disabled={!canEdit || savingCliente || creatingCliente}>
                    Hoje
                  </button>
                  <button type="button" className={`wa-miniBtn${nextDate === tomorrowISO ? " isActive" : ""}`} onClick={setDateTomorrow} disabled={!canEdit || savingCliente || creatingCliente}>
                    Amanhã
                  </button>
                </div>
              </div>
              <div className="wa-sideCliente-field">
                <span className="wa-sideCliente-label">Horário</span>
                <input
                  type="time"
                  className="wa-sideCliente-input"
                  value={nextTime}
                  onChange={(e) => setNextTime(e.target.value)}
                  disabled={!canEdit || savingCliente || creatingCliente}
                />
              </div>
            </div>
            <div className="wa-sideCliente-field">
              <span className="wa-sideCliente-label">Lembrete (opcional)</span>
              <input
                className="wa-sideCliente-input"
                value={nextNote}
                onChange={(e) => setNextNote(e.target.value)}
                placeholder='Ex.: "confirmar pagamento" / "retornar com proposta"'
                disabled={!canEdit || savingCliente || creatingCliente}
                maxLength={160}
              />
            </div>
          </div>

          <details className="wa-sideCliente-details">
            <summary>Cadastro completo</summary>
            <div className="wa-sideCliente-field">
              <span className="wa-sideCliente-label">Nome</span>
              <input
                className="wa-sideCliente-input"
                value={cliNome}
                onChange={(e) => setCliNome(e.target.value)}
                placeholder="Nome do cliente"
                disabled={!canEdit || savingCliente || creatingCliente}
              />
            </div>
            <div className="wa-sideCliente-grid2">
              <div className="wa-sideCliente-field">
                <span className="wa-sideCliente-label">Email</span>
                <input
                  className="wa-sideCliente-input"
                  value={cliEmail}
                  onChange={(e) => setCliEmail(e.target.value)}
                  placeholder="email@empresa.com"
                  inputMode="email"
                  autoComplete="email"
                  disabled={!canEdit || savingCliente || creatingCliente}
                />
              </div>
            <div className="wa-sideCliente-field">
              <span className="wa-sideCliente-label">Empresa</span>
                <input
                  className="wa-sideCliente-input"
                  value={cliEmpresa}
                  onChange={(e) => setCliEmpresa(e.target.value)}
                  placeholder="Empresa (opcional)"
                  disabled={!canEdit || savingCliente || creatingCliente}
                />
              </div>
            </div>
          </details>
        </section>

        {Array.isArray(tags) && tags.length > 0 ? (
          <details className="wa-sideCliente-details wa-sideCliente-details--tags">
            <summary>Tags</summary>
            <div className="wa-sideCliente-tags" style={{ marginTop: 10 }}>
              {/* Rede de segurança contra etiqueta duplicada (mesmo nome vindo de duas fontes). */}
              {dedupeTagsSidebar(tags).map((t) => (
                <span key={t.id ?? t.nome} className="wa-tagChip isSelected">
                  <span className="wa-tagChip-label">{t.nome}</span>
                </span>
              ))}
            </div>
          </details>
        ) : null}

        <section className="wa-sideCliente-section">
          <div className="wa-sideCliente-sectionHead">
            <h3 className="wa-sideCliente-sectionTitle">Observação do atendimento</h3>
            {!canEditObs ? <span className="wa-sideCliente-miniPill isRead">Somente leitura</span> : null}
          </div>
          <p className="wa-sideCliente-fieldHint">
            Fica salva no cadastro do cliente — qualquer atendente que abrir esta conversa verá estas notas.
          </p>
          <textarea
            className="wa-sideCliente-textarea"
            value={cliObsText}
            onChange={(e) => setCliObsText(e.target.value)}
            placeholder="Ex.: Cliente VIP, prefere contato à tarde, combinou retorno amanhã..."
            disabled={!canEditObs || savingCliente || creatingCliente}
            maxLength={2000}
          />
          <div className="wa-sideCliente-fieldFoot">
            <span className="wa-sideCliente-charCount">{String(cliObsText || "").length}/2000</span>
          </div>
        </section>

        {/* Ação destrutiva no FIM do painel, como linha de texto (26/11/2026). Era o botão
            vermelho de largura total logo abaixo de Ligar/Copiar/CRM — a ação mais visível do
            painel depois da foto. 27/11: confirma no ConfirmDialog (era window.confirm). */}
        {canDeleteContact ? (
          <section className="wa-sideCliente-dangerZone" aria-label="Ações irreversíveis">
            <button
              ref={excluirBtnRef}
              type="button"
              className="wa-sideCliente-dangerBtn wa-sideCliente-dangerBtn--row"
              title="Excluir conversa, mensagens e cadastro do cliente"
              disabled={deletingContact || savingAny}
              onClick={pedirConfirmacaoExcluir}
              aria-haspopup="dialog"
            >
              <IconTrash />
              <span>{deletingContact ? "Excluindo…" : "Excluir contato"}</span>
            </button>
            <p className="wa-sideCliente-dangerHint">Apaga a conversa, as mensagens e o cadastro deste cliente.</p>
          </section>
        ) : null}

        <ConfirmDialog
          open={confirmExcluirOpen && canDeleteContact}
          title="Excluir contato?"
          confirmLabel="Excluir contato"
          danger
          onConfirm={handleExcluirContato}
          onCancel={cancelarExcluirContato}
          returnFocusRef={excluirBtnRef}
        >
          <p className="wa-sideCliente-confirmLead">
            {nomeParaExcluir ? (
              <>
                O contato <strong>{nomeParaExcluir}</strong> será excluído de vez.
              </>
            ) : (
              "Este contato será excluído de vez."
            )}
          </p>
          <p className="wa-sideCliente-confirmText">
            Isso apaga a conversa, todas as mensagens e o cadastro do cliente. A conversa também sai
            do WhatsApp conectado, mas continua no aparelho do cliente. Não dá para desfazer.
          </p>
        </ConfirmDialog>

        <div className="wa-sideCliente-saveBar" role="region" aria-label="Salvar alterações">
          <div className="wa-sideCliente-saveLeft">
            {!canEdit && !canEditObs ? (
              <span className="wa-sideCliente-saveStatus">Somente leitura</span>
            ) : !canEdit ? (
              savingAny ? (
                <span className="wa-sideCliente-saveStatus">Salvando…</span>
              ) : hasObsChanges ? (
                <span className="wa-sideCliente-saveStatus isWarn">Observação não salva</span>
              ) : (
                <span className="wa-sideCliente-saveStatus">Só a observação é editável</span>
              )
            ) : savingAny ? (
              <span className="wa-sideCliente-saveStatus">Salvando…</span>
            ) : !clienteId ? (
              <span className="wa-sideCliente-saveStatus">Cadastro pendente</span>
            ) : hasAnyChanges ? (
              <span className="wa-sideCliente-saveStatus isWarn">Alterações pendentes</span>
            ) : (
              <span className="wa-sideCliente-saveStatus isOk">Tudo salvo</span>
            )}
          </div>
          <div className="wa-sideCliente-saveRight">
            {(nextDate || nextTime || nextNote) ? (
              <button
                type="button"
                className="wa-btn wa-btn-ghost"
                onClick={handleLimparProximoContato}
                disabled={!canEdit || savingAny}
                title="Limpar próximo contato (não salva automaticamente)"
              >
                Limpar
              </button>
            ) : null}
            <button
              type="button"
              className="wa-btn wa-btn-primary"
              onClick={handleSalvarTudo}
              disabled={
                !canEdit
                  ? !canEditObs || savingAny || !hasObsChanges
                  : savingAny ||
                    (!clienteId && !telefoneCadastro) ||
                    (!clienteId && !hasAnyChanges) ||
                    (clienteId && !hasAnyChanges)
              }
              aria-busy={savingAny}
              title={!clienteId ? "Criar e vincular" : !canEdit ? "Salvar observação" : "Salvar alterações"}
            >
              {!clienteId ? (creatingCliente ? "Criando..." : "Criar e vincular") : (savingAny ? "Salvando..." : "Salvar")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
