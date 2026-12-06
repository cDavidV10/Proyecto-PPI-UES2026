const pageSize = 10;
let currentPage = 1;
let totalPages = 0;
let toastTimer;
let searchTimer;
let listRequestId = 0;

const logoutButton = document.querySelector("#logout-button");
const globalSearch = document.querySelector("#global-search");
const messageSearch = document.querySelector("#message-search");
const filterToggle = document.querySelector("#filter-toggle");
const filterMenu = document.querySelector("#filter-menu");
const unreadFilter = document.querySelector("#unread-filter");
const attachmentFilter = document.querySelector("#attachment-filter");
const messageList = document.querySelector("#message-list");
const resultsCount = document.querySelector("#results-count");
const paginationSummary = document.querySelector("#pagination-summary");
const pageIndicator = document.querySelector("#page-indicator");
const previousPageButton = document.querySelector("#previous-page");
const nextPageButton = document.querySelector("#next-page");
const emptyState = document.querySelector("#empty-state");
const toast = document.querySelector("#toast");
const messageDialog = document.querySelector("#message-dialog");

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 2800);
}

function roleLabel(role) {
  return {
    ESTUDIANTE: "Estudiante",
    DOCENTE: "Docente",
    EMPLEADO: "Empleado",
    ADMINISTRADOR: "Administrador",
  }[role] ?? role;
}

function formatDate(value) {
  return new Intl.DateTimeFormat("es-SV", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "U";
}

function createCell(className, content) {
  const cell = document.createElement("td");
  cell.className = className;
  if (content instanceof Node) cell.append(content);
  else cell.textContent = content ?? "";
  return cell;
}

function renderMessageRow(message) {
  const row = document.createElement("tr");
  const unread = message.estado_lectura === "NO_LEIDO";
  row.className = unread
    ? "bg-[#fffafa] transition hover:bg-[#fff3f3]"
    : "transition hover:bg-[#fafbfc]";

  const senderContent = document.createElement("div");
  senderContent.className = "flex items-center gap-3";
  const avatar = document.createElement("span");
  avatar.className = unread
    ? "grid size-9 shrink-0 place-items-center rounded-full bg-[#e7e9ed] text-[10px] font-bold text-[#4b5563]"
    : "grid size-9 shrink-0 place-items-center rounded-full bg-[#eef0f2] text-[10px] font-bold text-[#687181]";
  avatar.textContent = initials(message.remitente ?? "Sistema");
  const senderName = document.createElement("span");
  senderName.className = unread ? "whitespace-nowrap font-semibold text-[#343b48]" : "whitespace-nowrap text-[#343b48]";
  senderName.textContent = message.remitente ?? "Sistema";
  senderContent.append(avatar, senderName);

  const subjectContent = document.createElement("div");
  const subjectButton = document.createElement("button");
  subjectButton.type = "button";
  subjectButton.dataset.messageId = message.id_mensaje;
  subjectButton.className = unread
    ? "text-left font-semibold text-[#252932] hover:text-[#870000]"
    : "text-left text-[#343b48] hover:text-[#870000]";
  subjectButton.textContent = message.asunto;
  subjectContent.append(subjectButton);
  if (message.tiene_adjuntos) {
    const attachmentBadge = document.createElement("span");
    attachmentBadge.className = "mt-1 block w-fit rounded-full bg-[#f1f2f4] px-2.5 py-0.5 text-[10px] font-semibold text-[#596273]";
    attachmentBadge.textContent = `${message.cantidad_adjuntos} ${message.cantidad_adjuntos === 1 ? "anexo" : "anexos"}`;
    subjectContent.append(attachmentBadge);
  }

  const state = document.createElement("span");
  state.className = unread
    ? "inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-[#343b48]"
    : "inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-[#697386]";
  const stateDot = document.createElement("span");
  stateDot.className = unread ? "size-2 rounded-full bg-[#565d68]" : "size-2 rounded-full bg-[#c2c7cf]";
  const stateText = document.createElement("span");
  stateText.textContent = unread ? "No leído" : "Leído";
  state.append(stateDot, stateText);

  row.append(
    createCell("px-4 py-3.5", senderContent),
    createCell("px-4 py-3.5", subjectContent),
    createCell("whitespace-nowrap px-4 py-3.5 text-xs text-[#697386]", formatDate(message.fecha_envio)),
    createCell("px-4 py-3.5", state),
    createCell("px-4 py-3.5 text-right text-xs text-[#697386]", message.tiene_adjuntos ? `${message.cantidad_adjuntos} archivo(s)` : "—"),
  );
  return row;
}

function renderInbox(data) {
  messageList.replaceChildren(...data.items.map(renderMessageRow));
  const filtered = Boolean(messageSearch.value.trim() || unreadFilter.checked || attachmentFilter.checked);
  emptyState.querySelector("p:first-child").textContent = "No encontramos mensajes";
  emptyState.querySelector("p:last-child").textContent = filtered
    ? "Prueba con otra búsqueda o cambia los filtros."
    : "Tu bandeja todavía no tiene mensajes.";
  emptyState.classList.toggle("hidden", data.items.length > 0);

  document.querySelector("#total-messages").textContent = data.stats.total;
  document.querySelector("#unread-count").textContent = data.stats.no_leidos;
  document.querySelector("#attachment-count").textContent = data.stats.con_adjuntos;
  document.querySelector("#inbox-tab-count").textContent = data.stats.total;

  currentPage = data.pagination.page;
  totalPages = data.pagination.totalPages;
  pageIndicator.textContent = currentPage;
  previousPageButton.disabled = currentPage <= 1;
  nextPageButton.disabled = totalPages === 0 || currentPage >= totalPages;
  previousPageButton.classList.toggle("cursor-not-allowed", previousPageButton.disabled);
  previousPageButton.classList.toggle("text-[#bdc4ce]", previousPageButton.disabled);
  nextPageButton.classList.toggle("cursor-not-allowed", nextPageButton.disabled);
  nextPageButton.classList.toggle("text-[#bdc4ce]", nextPageButton.disabled);

  const total = data.pagination.total;
  const first = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const last = Math.min(currentPage * pageSize, total);
  paginationSummary.textContent = `${first}–${last} de ${total} mensajes`;
  resultsCount.textContent = filtered
    ? `Mostrando ${total} resultado(s)`
    : "Mostrando los mensajes más recientes";
}

function showListLoading() {
  const row = document.createElement("tr");
  const cell = document.createElement("td");
  cell.colSpan = 5;
  cell.className = "px-4 py-12 text-center text-sm text-[#697386]";
  cell.textContent = "Cargando mensajes…";
  row.append(cell);
  messageList.replaceChildren(row);
  emptyState.classList.add("hidden");
}

async function loadInbox(page = currentPage) {
  const requestId = ++listRequestId;
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  const query = messageSearch.value.trim();
  if (query) params.set("q", query);
  if (unreadFilter.checked) params.set("unreadOnly", "true");
  if (attachmentFilter.checked) params.set("withAttachments", "true");

  showListLoading();
  try {
    const response = await fetch(`/api/v1/mensajes/entrada?${params}`, { credentials: "same-origin" });
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    const data = await response.json();
    if (requestId !== listRequestId) return;
    if (!response.ok) throw new Error(data.message ?? "No se pudo cargar la bandeja.");
    if (data.pagination.totalPages > 0 && page > data.pagination.totalPages) {
      loadInbox(data.pagination.totalPages);
      return;
    }
    renderInbox(data);
  } catch (error) {
    if (requestId !== listRequestId) return;
    messageList.replaceChildren();
    emptyState.classList.remove("hidden");
    emptyState.querySelector("p:first-child").textContent = "No se pudo cargar la bandeja";
    emptyState.querySelector("p:last-child").textContent = error.message ?? "Intenta de nuevo.";
    showToast(error.message ?? "No se pudo cargar la bandeja.");
  }
}

function closeMessage() {
  messageDialog.classList.add("hidden");
  messageDialog.classList.remove("flex");
  document.body.classList.remove("overflow-hidden");
}

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function openMessage(id) {
  try {
    const response = await fetch(`/api/v1/mensajes/entrada/${encodeURIComponent(id)}`, { credentials: "same-origin" });
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    const message = await response.json();
    if (!response.ok) throw new Error(message.message ?? "No se pudo abrir el mensaje.");

    document.querySelector("#detail-subject").textContent = message.asunto;
    document.querySelector("#detail-sender").textContent = `${message.remitente} (${message.correo_remitente})`;
    document.querySelector("#detail-date").textContent = formatDate(message.fecha_envio);
    document.querySelector("#detail-body").textContent = message.cuerpo;
    document.querySelector("#detail-recipients").textContent = message.destinatarios
      .map((recipient) => `${recipient.rol}: ${recipient.nombre}${recipient.correo ? ` (${recipient.correo})` : ""}`)
      .join(" · ");

    const attachmentList = document.querySelector("#detail-attachments");
    attachmentList.replaceChildren();
    document.querySelector("#no-attachments").classList.toggle("hidden", message.adjuntos.length > 0);
    for (const attachment of message.adjuntos) {
      const item = document.createElement("li");
      item.className = "flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e1e5eb] px-3 py-2";
      const name = document.createElement("span");
      name.textContent = attachment.nombre_original;
      const metadata = document.createElement("span");
      metadata.className = "text-xs text-[#697386]";
      metadata.textContent = `${formatBytes(attachment.tamano_bytes)} · ${attachment.estado_seguridad}`;
      item.append(name, metadata);
      attachmentList.append(item);
    }

    messageDialog.classList.remove("hidden");
    messageDialog.classList.add("flex");
    document.body.classList.add("overflow-hidden");

    if (message.estado_lectura === "NO_LEIDO") {
      const readResponse = await fetch(`/api/v1/mensajes/entrada/${encodeURIComponent(id)}/leer`, {
        method: "POST",
        credentials: "same-origin",
      });
      if (readResponse.status === 401) {
        window.location.replace("/");
        return;
      }
      if (!readResponse.ok) {
        const error = await readResponse.json();
        throw new Error(error.message ?? "No se pudo marcar el mensaje como leído.");
      }
      await loadInbox(currentPage);
    }
  } catch (error) {
    showToast(error.message ?? "No se pudo abrir el mensaje.");
  }
}

for (const input of [globalSearch, messageSearch]) {
  input?.addEventListener("input", () => {
    if (input === globalSearch && messageSearch) messageSearch.value = input.value;
    if (input === messageSearch && globalSearch) globalSearch.value = input.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadInbox(1), 250);
  });
}

filterToggle.addEventListener("click", () => {
  const isOpen = !filterMenu.classList.contains("hidden");
  filterMenu.classList.toggle("hidden", isOpen);
  filterToggle.setAttribute("aria-expanded", String(!isOpen));
});

unreadFilter.addEventListener("change", () => loadInbox(1));
attachmentFilter.addEventListener("change", () => loadInbox(1));
previousPageButton.addEventListener("click", () => {
  if (currentPage > 1) loadInbox(currentPage - 1);
});
nextPageButton.addEventListener("click", () => {
  if (currentPage < totalPages) loadInbox(currentPage + 1);
});
messageList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-message-id]");
  if (button) openMessage(button.dataset.messageId);
});

document.querySelector("#close-message").addEventListener("click", closeMessage);
messageDialog.addEventListener("click", (event) => {
  if (event.target === messageDialog) closeMessage();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !messageDialog.classList.contains("hidden")) closeMessage();
});

document.querySelectorAll("[data-coming-soon]").forEach((button) => {
  button.addEventListener("click", () => showToast(button.dataset.comingSoon));
});

logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  try {
    const response = await fetch("/api/v1/auth/logout", { method: "POST", credentials: "same-origin" });
    if (!response.ok) throw new Error("No se pudo cerrar la sesión.");
    window.location.assign("/");
  } catch (error) {
    showToast(error.message ?? "No se pudo cerrar la sesión.");
  } finally {
    logoutButton.disabled = false;
  }
});

async function loadCurrentUser() {
  try {
    const response = await fetch("/api/v1/auth/session", { credentials: "same-origin" });
    if (!response.ok) {
      window.location.replace("/");
      return false;
    }

    const { user } = await response.json();
    document.querySelector("#user-name").textContent = user.name;
    document.querySelector("#user-role").textContent = roleLabel(user.role);
    document.querySelector("#user-avatar").textContent = initials(user.name);
    return true;
  } catch {
    window.location.replace("/");
    return false;
  }
}

loadCurrentUser().then((authenticated) => {
  if (authenticated) loadInbox(1);
});
