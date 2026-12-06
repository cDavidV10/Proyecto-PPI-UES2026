const currentMailbox = new URLSearchParams(window.location.search).get("buzon") === "salida"
  ? "salida"
  : "entrada";
const messageId = decodeURIComponent(window.location.pathname.split("/").filter(Boolean).at(-1) ?? "");
let currentMessage;
let toastTimer;

const messageCard = document.querySelector("#message-card");
const loadingState = document.querySelector("#detail-loading");
const errorState = document.querySelector("#detail-error");
const toast = document.querySelector("#toast");
const replyButton = document.querySelector("#reply-button");
const deleteButton = document.querySelector("#delete-message-button");

function initials(value) {
  return String(value ?? "Usuario")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "U";
}

function formatDate(value) {
  return new Intl.DateTimeFormat("es-SV", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function roleLabel(role) {
  return {
    ESTUDIANTE: "Estudiante",
    DOCENTE: "Docente",
    EMPLEADO: "Empleado",
    ADMINISTRADOR: "Administrador",
  }[role] ?? role;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 3000);
}

function setMailboxNavigation() {
  const sent = currentMailbox === "salida";
  const backPath = sent ? "/salida" : "/bandeja";
  document.querySelector("#page-heading").textContent = sent ? "Mensaje enviado" : "Mensaje recibido";
  document.querySelector("#breadcrumb-link").textContent = sent ? "Bandeja de salida" : "Bandeja de entrada";
  document.querySelector("#breadcrumb-link").href = backPath;
  document.querySelector("#back-button").href = backPath;
  const navigationItems = [
    [document.querySelector("#entry-link"), !sent],
    [document.querySelector("#sent-link"), sent],
    [document.querySelector("#mobile-entry-link"), !sent],
    [document.querySelector("#mobile-sent-link"), sent],
  ];
  for (const [item, active] of navigationItems) {
    item.classList.toggle("bg-[#fff0f0]", active);
    item.classList.toggle("text-[#870000]", active);
    item.classList.toggle("font-semibold", active);
    item.classList.toggle("text-[#697386]", !active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
    const dot = item.querySelector("span.size-1\\.5");
    if (dot) {
      dot.classList.toggle("bg-[#870000]", active);
      dot.classList.toggle("bg-[#bdc4ce]", !active);
    }
  }
}

function renderRecipients(recipients, role) {
  return recipients
    .filter((recipient) => recipient.rol === role)
    .map((recipient) => `${recipient.nombre}${recipient.correo ? ` (${recipient.correo})` : ""}`)
    .join(", ") || "—";
}

function renderAttachment(attachment) {
  const item = document.createElement("li");
  item.className = "flex w-full max-w-[280px] items-center gap-3 rounded-xl border border-[#e1e5eb] bg-[#f8f9fb] px-3 py-3";

  const badge = document.createElement("span");
  badge.className = "grid size-10 shrink-0 place-items-center rounded-lg bg-[#e9ecf0] text-[9px] font-bold uppercase text-[#596273]";
  badge.textContent = attachment.extension.replace(/^\./, "").slice(0, 4) || "FILE";

  const info = document.createElement("span");
  info.className = "min-w-0 flex-1";
  const name = document.createElement("span");
  name.className = "block truncate text-xs font-semibold text-[#343b48]";
  name.textContent = attachment.nombre_original;
  name.title = attachment.nombre_original;
  const metadata = document.createElement("span");
  metadata.className = "mt-0.5 block text-[10px] text-[#778092]";
  metadata.textContent = formatBytes(attachment.tamano_bytes);
  info.append(name, metadata);

  if (attachment.estado_seguridad === "APROBADO") {
    const download = document.createElement("a");
    download.className = "grid size-9 shrink-0 place-items-center rounded-lg text-[#343b48] transition hover:bg-white hover:text-[#870000]";
    download.href = `/api/v1/mensajes/${currentMailbox}/${encodeURIComponent(messageId)}/anexos/${encodeURIComponent(attachment.id_adjunto)}`;
    download.setAttribute("aria-label", `Descargar ${attachment.nombre_original}`);
    download.title = "Descargar archivo";
    download.innerHTML = '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" class="size-4"><path d="M10 2.5v9m0 0 3.5-3.5M10 11.5 6.5 8M3 14v2.5h14V14" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>';
    item.append(badge, info, download);
  } else {
    const state = document.createElement("span");
    state.className = "max-w-16 text-right text-[9px] font-semibold uppercase leading-3 text-[#8a929e]";
    state.textContent = attachment.estado_seguridad === "RECHAZADO" ? "No disponible" : "Pendiente";
    item.append(badge, info, state);
  }
  return item;
}

function renderMessage(message) {
  currentMessage = message;
  const sent = currentMailbox === "salida";
  document.title = `${message.asunto} · Mensajería UES`;
  document.querySelector("#detail-subject").textContent = message.asunto;
  document.querySelector("#detail-sender").textContent = message.remitente;
  document.querySelector("#detail-sender-email").textContent = message.correo_remitente ?? "";
  document.querySelector("#sender-avatar").textContent = initials(message.remitente);
  document.querySelector("#detail-date").textContent = formatDate(message.fecha_envio);
  document.querySelector("#detail-date").dateTime = new Date(message.fecha_envio).toISOString();
  document.querySelector("#detail-to").textContent = renderRecipients(message.destinatarios, "PARA");
  const ccRecipients = renderRecipients(message.destinatarios, "CC");
  document.querySelector("#detail-cc").textContent = ccRecipients;
  document.querySelector("#detail-cc-row").classList.toggle("hidden", ccRecipients === "—");
  document.querySelector("#detail-body").textContent = message.cuerpo;
  document.querySelector("#message-state-label").textContent = sent
    ? "Enviado"
    : message.estado_lectura === "NO_LEIDO" ? "Recibido · No leído" : "Recibido · Leído";

  const attachments = document.querySelector("#detail-attachments");
  attachments.replaceChildren(...message.adjuntos.map(renderAttachment));
  document.querySelector("#attachments-section").classList.toggle("hidden", message.adjuntos.length === 0);
  document.querySelector("#no-attachments").classList.toggle("hidden", message.adjuntos.length > 0);
  const replyAvailable = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(message.correo_remitente ?? "");
  replyButton.classList.toggle("hidden", sent || !replyAvailable);
  loadingState.classList.add("hidden");
  messageCard.classList.remove("hidden");
}

async function loadCurrentUser() {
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
}

async function loadMessage() {
  if (!/^\d{1,19}$/.test(messageId)) {
    throw new Error("El identificador del mensaje no es válido.");
  }

  const response = await fetch(`/api/v1/mensajes/${currentMailbox}/${encodeURIComponent(messageId)}`, {
    credentials: "same-origin",
  });
  if (response.status === 401) {
    window.location.replace("/");
    return;
  }
  const message = await response.json();
  if (!response.ok) throw new Error(message.message ?? "No se pudo cargar el detalle del mensaje.");
  renderMessage(message);

  if (currentMailbox === "entrada" && message.estado_lectura === "NO_LEIDO") {
    const readResponse = await fetch(`/api/v1/mensajes/entrada/${encodeURIComponent(messageId)}/leer`, {
      method: "POST",
      credentials: "same-origin",
    });
    if (readResponse.status === 401) {
      window.location.replace("/");
      return;
    }
    if (readResponse.ok) {
      message.estado_lectura = "LEIDO";
      document.querySelector("#message-state-label").textContent = "Recibido · Leído";
      window.dispatchEvent(new Event("notifications-updated"));
    } else {
      showToast("El mensaje se abrió, pero no se pudo actualizar su estado de lectura.");
    }
  }
}

replyButton.addEventListener("click", () => {
  if (!currentMessage?.correo_remitente) return;
  sessionStorage.setItem("mensajeria-reply-draft", JSON.stringify({
    email: currentMessage.correo_remitente,
    subject: currentMessage.asunto.startsWith("Re:") ? currentMessage.asunto : `Re: ${currentMessage.asunto}`,
  }));
  window.location.assign("/bandeja?responder=1");
});

deleteButton.addEventListener("click", async () => {
  if (!window.confirm("¿Eliminar este mensaje de tu bandeja?")) return;
  deleteButton.disabled = true;
  deleteButton.textContent = "Eliminando…";
  try {
    const response = await fetch(`/api/v1/mensajes/${currentMailbox}/${encodeURIComponent(messageId)}`, {
      method: "DELETE",
      credentials: "same-origin",
    });
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.message ?? "No se pudo eliminar el mensaje.");
    }
    window.location.assign(currentMailbox === "salida" ? "/salida" : "/bandeja");
  } catch (error) {
    showToast(error.message ?? "No se pudo eliminar el mensaje.");
  } finally {
    deleteButton.disabled = false;
    deleteButton.textContent = "Eliminar";
  }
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

document.querySelectorAll("[data-info]").forEach((button) => {
  button.addEventListener("click", () => showToast(button.dataset.info));
});

setMailboxNavigation();
loadCurrentUser()
  .then((authenticated) => authenticated ? loadMessage() : null)
  .catch((error) => {
    loadingState.classList.add("hidden");
    errorState.textContent = error.message ?? "No se pudo abrir el mensaje.";
    errorState.classList.remove("hidden");
  });
