const roleNames = {
  ESTUDIANTE: "Estudiante",
  DOCENTE: "Docente",
  EMPLEADO: "Empleado",
  ADMINISTRADOR: "Administrador",
};

const conversationList = document.querySelector("#conversation-list");
const conversationEmpty = document.querySelector("#conversation-empty");
const chatSidebar = document.querySelector("#chat-sidebar");
const chatPlaceholder = document.querySelector("#chat-placeholder");
const chatPanel = document.querySelector("#chat-panel");
const chatHistory = document.querySelector("#chat-history");
const chatMessages = document.querySelector("#chat-messages");
const chatForm = document.querySelector("#chat-form");
const chatInput = document.querySelector("#chat-input");
const sendButton = document.querySelector("#send-chat-message");
const chatError = document.querySelector("#chat-error");
const olderButton = document.querySelector("#load-older-messages");
const chatToast = document.querySelector("#chat-toast");

let currentUserId;
let conversations = [];
let currentConversation;
let conversationId;
let messages = [];
let hasOlderMessages = false;
let historyRequestId = 0;
let listRequestId = 0;
let toastTimer;
let sending = false;
let socketConnected = Boolean(window.mensajeriaRealtimeConnected);
let relayConnected = Boolean(window.mensajeriaChatRelayConnected);

function initials(value) {
  return String(value ?? "Chat")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "C";
}

function formatTime(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("es-SV", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function showToast(message) {
  chatToast.textContent = message;
  chatToast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => chatToast.classList.add("hidden"), 2800);
}

function setError(message) {
  chatError.textContent = message;
  chatError.classList.toggle("hidden", !message);
}

function setRealtimeStatus() {
  const connected = socketConnected && relayConnected;
  document.querySelector("#chat-connection-label").textContent = !socketConnected
    ? "Reconectando…"
    : relayConnected ? "En línea" : "Sin sincronización";
  document.querySelector("#chat-connection-dot").className = connected
    ? "size-1.5 rounded-full bg-[#2b8a45]"
    : "size-1.5 rounded-full bg-[#d5a900]";
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: options.body ? { "Content-Type": "application/json", ...options.headers } : options.headers,
  });
  if (response.status === 401) {
    window.location.replace("/");
    throw new Error("La sesión expiró. Inicia sesión nuevamente.");
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message ?? "No se pudo completar la operación.");
  return result;
}

function conversationSubtitle(item) {
  if (item.tipo === "DIRECTA") return item.correo ?? "Chat directo";
  return `${item.participantes ?? 0} participantes`;
}

function renderConversations() {
  const query = document.querySelector("#chat-search").value.trim().toLocaleLowerCase("es-SV");
  const visible = conversations.filter((item) => `${item.nombre} ${item.ultimo_mensaje ?? ""}`.toLocaleLowerCase("es-SV").includes(query));
  conversationList.replaceChildren();
  conversationEmpty.classList.toggle("hidden", conversations.length > 0);
  if (conversations.length > 0 && visible.length === 0) {
    const empty = document.createElement("p");
    empty.className = "px-3 py-8 text-center text-xs text-[#697386]";
    empty.textContent = "No se encontraron conversaciones.";
    conversationList.append(empty);
  }

  for (const item of visible) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.conversationId = item.id_conversacion;
    button.setAttribute("aria-current", String(item.id_conversacion === conversationId));
    button.className = item.id_conversacion === conversationId
      ? "flex w-full items-center gap-3 rounded-xl bg-[#fff0f0] px-3 py-3 text-left transition"
      : "flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition hover:bg-[#f7f8fa]";
    const avatar = document.createElement("span");
    avatar.className = item.tipo === "GRUPO"
      ? "grid size-10 shrink-0 place-items-center rounded-full bg-[#e9ecf0] text-[10px] font-bold text-[#596273]"
      : "grid size-10 shrink-0 place-items-center rounded-full bg-[#f1f3f6] text-[10px] font-bold text-[#596273]";
    avatar.textContent = initials(item.nombre);
    const details = document.createElement("span");
    details.className = "min-w-0 flex-1";
    const titleRow = document.createElement("span");
    titleRow.className = "flex items-center justify-between gap-2";
    const name = document.createElement("span");
    name.className = "truncate text-xs font-semibold text-[#343b48]";
    name.textContent = item.nombre ?? "Conversación";
    const date = document.createElement("span");
    date.className = "shrink-0 text-[9px] text-[#87909e]";
    date.textContent = formatTime(item.fecha_envio);
    titleRow.append(name, date);
    const previewRow = document.createElement("span");
    previewRow.className = "mt-1 flex items-center justify-between gap-2";
    const preview = document.createElement("span");
    preview.className = "truncate text-[10px] text-[#778092]";
    preview.textContent = item.ultimo_mensaje ?? (item.tipo === "GRUPO" ? "Grupo creado · inicia el chat" : "Inicia la conversación");
    previewRow.append(preview);
    if (Number(item.no_leidos) > 0) {
      const unread = document.createElement("span");
      unread.className = "grid min-w-5 shrink-0 place-items-center rounded-full bg-[#870000] px-1.5 py-0.5 text-[9px] font-bold text-white";
      unread.textContent = String(item.no_leidos);
      previewRow.append(unread);
    }
    details.append(titleRow, previewRow);
    button.append(avatar, details);
    button.addEventListener("click", () => openConversation(item.id_conversacion));
    conversationList.append(button);
  }
}

async function loadConversations() {
  const requestId = ++listRequestId;
  document.querySelector("#chat-list-status").textContent = "Cargando…";
  try {
    const data = await apiRequest("/api/v1/chat/conversaciones");
    if (requestId !== listRequestId) return;
    conversations = data.items;
    renderConversations();
    document.querySelector("#chat-list-status").textContent = "";
  } catch (error) {
    if (requestId !== listRequestId) return;
    document.querySelector("#chat-list-status").textContent = error.message ?? "No se pudieron cargar los chats.";
  }
}

function showSelectedConversation() {
  chatSidebar.classList.add("hidden", "lg:flex");
  chatPlaceholder.classList.add("hidden");
  chatPlaceholder.classList.remove("lg:flex");
  chatPanel.classList.remove("hidden");
  chatPanel.classList.add("flex");
}

function showConversationList() {
  if (conversationId) {
    conversationId = undefined;
    currentConversation = undefined;
    messages = [];
    historyRequestId += 1;
    history.replaceState({}, "", "/chat");
    renderConversations();
  }
  chatSidebar.classList.remove("hidden", "lg:flex");
  chatPanel.classList.add("hidden");
  chatPanel.classList.remove("flex");
  chatPlaceholder.classList.add("lg:flex");
}

function renderConversationHeader(conversation) {
  document.querySelector("#conversation-title").textContent = conversation.nombre ?? "Conversación";
  document.querySelector("#conversation-avatar").textContent = initials(conversation.nombre);
  document.querySelector("#conversation-subtitle").textContent = conversation.tipo === "GRUPO"
    ? `${conversation.participantes.length} participantes`
    : conversation.correo ?? "Chat directo";
  document.querySelector("#conversation-kind").textContent = conversation.tipo === "GRUPO" ? "Grupo" : "Directo";
}

function createMessage(message) {
  const ownMessage = String(message.id_remitente) === String(currentUserId);
  const row = document.createElement("div");
  row.className = ownMessage ? "flex justify-end" : "flex justify-start";
  row.dataset.messageId = message.id_mensaje_chat;
  const bubble = document.createElement("article");
  bubble.className = ownMessage
    ? "max-w-[min(82%,640px)] rounded-2xl rounded-br-md bg-[#870000] px-3.5 py-2.5 text-white shadow-sm sm:px-4"
    : "max-w-[min(82%,640px)] rounded-2xl rounded-bl-md border border-[#e4e7ec] bg-white px-3.5 py-2.5 text-[#343b48] shadow-sm sm:px-4";
  if (conversationId && currentConversation?.tipo === "GRUPO" && !ownMessage) {
    const sender = document.createElement("p");
    sender.className = "mb-1 text-[10px] font-bold text-[#870000]";
    sender.textContent = message.remitente;
    bubble.append(sender);
  }
  const content = document.createElement("p");
  content.className = "whitespace-pre-wrap break-words text-sm leading-5";
  content.textContent = message.contenido;
  const time = document.createElement("p");
  time.className = ownMessage ? "mt-1 text-right text-[9px] text-white/70" : "mt-1 text-right text-[9px] text-[#87909e]";
  time.textContent = formatTime(message.fecha_envio);
  bubble.append(content, time);
  row.append(bubble);
  return row;
}

function renderMessages(items, { prepend = false } = {}) {
  const fresh = items.filter((item) => !messages.some((current) => current.id_mensaje_chat === item.id_mensaje_chat));
  if (prepend) messages = [...fresh, ...messages];
  else messages = [...messages, ...fresh];
  chatMessages.replaceChildren(...messages.map(createMessage));
  document.querySelector("#chat-history-empty").classList.toggle("hidden", messages.length > 0);
  olderButton.classList.toggle("hidden", !hasOlderMessages || messages.length === 0);
}

async function openConversation(id, { updateUrl = true } = {}) {
  const requestId = ++historyRequestId;
  conversationId = String(id);
  currentConversation = conversations.find((item) => item.id_conversacion === conversationId);
  messages = [];
  hasOlderMessages = false;
  renderConversations();
  showSelectedConversation();
  chatMessages.replaceChildren();
  document.querySelector("#chat-history-empty").classList.add("hidden");
  olderButton.classList.add("hidden");
  setError("");
  if (updateUrl) history.replaceState({}, "", `/chat?conversacion=${encodeURIComponent(conversationId)}`);

  try {
    const [conversation, history] = await Promise.all([
      apiRequest(`/api/v1/chat/conversaciones/${encodeURIComponent(conversationId)}`),
      apiRequest(`/api/v1/chat/conversaciones/${encodeURIComponent(conversationId)}/mensajes?limit=100`),
    ]);
    if (requestId !== historyRequestId) return;
    currentConversation = conversation;
    renderConversationHeader(conversation);
    const liveMessagesDuringLoad = messages;
    messages = history.items;
    hasOlderMessages = history.items.length === 100;
    renderMessages([...history.items, ...liveMessagesDuringLoad]);
    chatHistory.scrollTop = chatHistory.scrollHeight;
    renderConversations();
    await loadConversations();
    chatInput.focus();
  } catch (error) {
    if (requestId !== historyRequestId) return;
    setError(error.message ?? "No se pudo abrir la conversación.");
    showToast(error.message ?? "No se pudo abrir la conversación.");
  }
}

async function openTarget(type, id) {
  const route = type === "contact"
    ? `/api/v1/chat/contactos/${encodeURIComponent(id)}/abrir`
    : `/api/v1/chat/grupos/${encodeURIComponent(id)}/abrir`;
  try {
    const result = await apiRequest(route, { method: "POST", body: JSON.stringify({}) });
    await loadConversations();
    await openConversation(result.id_conversacion);
  } catch (error) {
    showToast(error.message ?? "No se pudo iniciar el chat.");
    history.replaceState({}, "", "/chat");
  }
}

async function loadOlderMessages() {
  if (!conversationId || !messages.length || !hasOlderMessages) return;
  const oldHeight = chatHistory.scrollHeight;
  const requestId = historyRequestId;
  olderButton.disabled = true;
  try {
    const before = messages[0].id_mensaje_chat;
    const result = await apiRequest(`/api/v1/chat/conversaciones/${encodeURIComponent(conversationId)}/mensajes?before=${encodeURIComponent(before)}&limit=100`);
    if (requestId !== historyRequestId) return;
    hasOlderMessages = result.items.length === 100;
    renderMessages(result.items, { prepend: true });
    chatHistory.scrollTop = chatHistory.scrollHeight - oldHeight;
  } catch (error) {
    showToast(error.message ?? "No se pudieron cargar mensajes anteriores.");
  } finally {
    olderButton.disabled = false;
  }
}

function appendLiveMessage(message) {
  if (message.id_conversacion !== conversationId) return false;
  const nearBottom = chatHistory.scrollHeight - chatHistory.scrollTop - chatHistory.clientHeight < 90;
  renderMessages([message]);
  if (nearBottom) chatHistory.scrollTop = chatHistory.scrollHeight;
  return true;
}

async function loadCurrentUser() {
  const result = await apiRequest("/api/v1/auth/session");
  currentUserId = result.user.id;
  document.querySelector("#user-name").textContent = result.user.name;
  document.querySelector("#user-role").textContent = roleNames[result.user.role] ?? result.user.role;
  document.querySelector("#user-avatar").textContent = initials(result.user.name);
}

async function initialize() {
  try {
    await loadCurrentUser();
    await loadConversations();
    const params = new URLSearchParams(window.location.search);
    if (params.has("contact")) {
      await openTarget("contact", params.get("contact"));
      return;
    }
    if (params.has("grupo")) {
      await openTarget("group", params.get("grupo"));
      return;
    }
    if (params.has("conversacion")) {
      await openConversation(params.get("conversacion"), { updateUrl: false });
      return;
    }
    if (conversations.length > 0) await openConversation(conversations[0].id_conversacion);
    else showConversationList();
  } catch {
    window.location.replace("/");
  }
}

document.querySelector("#chat-search").addEventListener("input", renderConversations);
document.querySelector("#refresh-chats").addEventListener("click", loadConversations);
document.querySelector("#back-to-chat-list").addEventListener("click", showConversationList);
olderButton.addEventListener("click", loadOlderMessages);
chatInput.addEventListener("input", () => setError(""));
chatInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    chatForm.requestSubmit();
  }
});

chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const contenido = chatInput.value.trim();
  if (!conversationId || !contenido || sending) return;
  sending = true;
  sendButton.disabled = true;
  setError("");
  try {
    const result = await apiRequest(`/api/v1/chat/conversaciones/${encodeURIComponent(conversationId)}/mensajes`, {
      method: "POST",
      body: JSON.stringify({ contenido }),
    });
    if (result.id_conversacion !== conversationId) return;
    chatInput.value = "";
    renderMessages([result]);
    chatHistory.scrollTop = chatHistory.scrollHeight;
    if (result.terminos_enmascarados) {
      showToast("Se enmascararon términos restringidos en tu mensaje.");
    }
    await loadConversations();
  } catch (error) {
    setError(error.message ?? "No se pudo enviar el mensaje.");
  } finally {
    sending = false;
    sendButton.disabled = false;
    chatInput.focus();
  }
});

window.addEventListener("chat-mensaje-nuevo", (event) => {
  const message = event.detail;
  if (appendLiveMessage(message)) {
    apiRequest(`/api/v1/chat/conversaciones/${encodeURIComponent(conversationId)}/leido`, { method: "POST" })
      .then(loadConversations)
      .catch(() => {});
    return;
  }
  loadConversations();
  if (String(message.id_remitente) !== String(currentUserId)) {
    showToast(`Nuevo mensaje de ${message.remitente}.`);
  }
});

window.addEventListener("realtime-connected", () => {
  socketConnected = true;
  setRealtimeStatus();
  loadConversations();
  if (conversationId) openConversation(conversationId, { updateUrl: false });
});

window.addEventListener("realtime-disconnected", () => {
  socketConnected = false;
  setRealtimeStatus();
});

window.addEventListener("realtime-relay-status", (event) => {
  relayConnected = Boolean(event.detail?.connected);
  setRealtimeStatus();
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  window.mensajeriaSocket?.disconnect();
  try {
    const response = await fetch("/api/v1/auth/logout", { method: "POST", credentials: "same-origin" });
    if (!response.ok) throw new Error("No se pudo cerrar la sesión.");
    window.location.assign("/");
  } catch (error) {
    window.mensajeriaSocket?.connect();
    showToast(error.message ?? "No se pudo cerrar la sesión.");
  }
});

initialize();
socketConnected = Boolean(window.mensajeriaSocket?.connected);
setRealtimeStatus();
