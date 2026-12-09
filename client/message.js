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
  }
}

function renderRecipients(recipients, role) {
  return recipients
    .filter((recipient) => recipient.rol === role)
    .map((recipient) => `${recipient.nombre}${recipient.correo ? ` (${recipient.correo})` : ""}`)
    .join(", ") || "—";
}

const IMAGE_PREVIEW_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const DOCUMENT_PREVIEW_EXTENSIONS = new Set([".pdf", ".txt", ".csv"]);
let activePreviewDialog = null;

function isPreviewableExtension(extension) {
  const normalized = String(extension ?? "").toLowerCase();
  return IMAGE_PREVIEW_EXTENSIONS.has(normalized) || DOCUMENT_PREVIEW_EXTENSIONS.has(normalized);
}

function closeAttachmentPreview() {
  if (!activePreviewDialog) return;
  const { overlay, objectUrl, keyHandler } = activePreviewDialog;
  document.removeEventListener("keydown", keyHandler);
  overlay.remove();
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  activePreviewDialog = null;
}

async function readErrorMessage(response, fallback) {
  try {
    const payload = await response.json();
    if (payload?.message) return payload.message;
  } catch {
    // Ignore non-JSON error responses and fall back to default message.
  }
  return fallback;
}

async function fetchAttachmentBlob(url, fallbackError) {
  const response = await fetch(url, { credentials: "same-origin" });
  if (response.status === 401) {
    window.location.replace("/");
    return null;
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, fallbackError));
  }
  return response.blob();
}

function triggerBlobDownload(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  link.className = "hidden";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

async function openAttachmentPreview(attachment, baseUrl) {
  closeAttachmentPreview();
  const blob = await fetchAttachmentBlob(`${baseUrl}?disposicion=inline`, "No se pudo abrir el anexo.");
  if (!blob) return;

  const normalizedExt = String(attachment.extension ?? "").toLowerCase();
  const objectUrl = URL.createObjectURL(blob);

  const overlay = document.createElement("div");
  overlay.className = "fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-label", `Vista previa de ${attachment.nombre_original}`);

  const panel = document.createElement("div");
  panel.className = "flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#e1e5eb] bg-white shadow-2xl";

  const header = document.createElement("div");
  header.className = "flex flex-wrap items-center justify-between gap-3 border-b border-[#e1e5eb] bg-[#f8f9fb] px-4 py-3";

  const title = document.createElement("h3");
  title.className = "min-w-0 flex-1 truncate text-sm font-semibold text-[#252932]";
  title.textContent = attachment.nombre_original;
  title.title = attachment.nombre_original;

  const actions = document.createElement("div");
  actions.className = "flex shrink-0 items-center gap-2";

  const openTabLink = document.createElement("a");
  openTabLink.href = `${baseUrl}?disposicion=inline`;
  openTabLink.target = "_blank";
  openTabLink.rel = "noopener noreferrer";
  openTabLink.className = "rounded-lg border border-[#d6dce5] bg-white px-3 py-1.5 text-xs font-medium text-[#343b48] transition hover:border-[#870000] hover:text-[#870000]";
  openTabLink.textContent = "Abrir en pestaña";

  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "rounded-lg bg-[#870000] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#6d0000]";
  downloadBtn.textContent = "Descargar";
  downloadBtn.addEventListener("click", () => triggerBlobDownload(blob, attachment.nombre_original));

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "grid size-8 place-items-center rounded-lg text-[#596273] transition hover:bg-[#e9ecf0] hover:text-[#252932]";
  closeBtn.setAttribute("aria-label", "Cerrar vista previa");
  closeBtn.textContent = "✕";
  closeBtn.addEventListener("click", closeAttachmentPreview);

  actions.append(openTabLink, downloadBtn, closeBtn);
  header.append(title, actions);

  const body = document.createElement("div");
  body.className = "flex-1 overflow-auto bg-[#f4f5f7] p-4";

  if (IMAGE_PREVIEW_EXTENSIONS.has(normalizedExt)) {
    const img = document.createElement("img");
    img.src = objectUrl;
    img.alt = attachment.nombre_original;
    img.className = "mx-auto max-h-[72vh] max-w-full rounded-lg bg-white object-contain shadow-sm";
    body.append(img);
  } else if (normalizedExt === ".pdf") {
    const frame = document.createElement("iframe");
    frame.src = objectUrl;
    frame.title = attachment.nombre_original;
    frame.className = "h-[72vh] w-full rounded-lg border border-[#e1e5eb] bg-white";
    body.append(frame);
  } else {
    const textPreview = document.createElement("pre");
    textPreview.className = "max-h-[72vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[#e1e5eb] bg-white p-4 text-xs text-[#252932]";
    textPreview.textContent = await blob.text();
    body.append(textPreview);
  }

  const keyHandler = (event) => {
    if (event.key === "Escape") closeAttachmentPreview();
  };
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeAttachmentPreview();
  });
  document.addEventListener("keydown", keyHandler);

  panel.append(header, body);
  overlay.append(panel);
  document.body.append(overlay);
  activePreviewDialog = { overlay, objectUrl, keyHandler };
}

async function handleDownloadAttachment(attachment, baseUrl) {
  const blob = await fetchAttachmentBlob(baseUrl, "No se pudo descargar el anexo.");
  if (!blob) return;
  triggerBlobDownload(blob, attachment.nombre_original);
}

function renderAttachment(attachment) {
  const item = document.createElement("li");
  item.className = "flex w-full max-w-[340px] items-center gap-3 rounded-xl border border-[#e1e5eb] bg-[#f8f9fb] px-3 py-3";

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
    const baseUrl = `/api/v1/mensajes/${currentMailbox}/${encodeURIComponent(messageId)}/anexos/${encodeURIComponent(attachment.id_adjunto)}`;
    const previewable = isPreviewableExtension(attachment.extension);

    const openPrimary = async () => {
      try {
        if (previewable) await openAttachmentPreview(attachment, baseUrl);
        else await handleDownloadAttachment(attachment, baseUrl);
      } catch (error) {
        showToast(error.message ?? "No se pudo abrir el anexo.");
      }
    };

    const cardButton = document.createElement("button");
    cardButton.type = "button";
    cardButton.className = "flex min-w-0 flex-1 items-center gap-3 text-left transition hover:text-[#870000]";
    cardButton.title = previewable ? `Abrir ${attachment.nombre_original}` : `Descargar ${attachment.nombre_original}`;
    cardButton.addEventListener("click", openPrimary);
    cardButton.append(badge, info);

    const actions = document.createElement("div");
    actions.className = "flex shrink-0 items-center gap-1";

    if (previewable) {
      const openButton = document.createElement("button");
      openButton.type = "button";
      openButton.className = "grid size-8 place-items-center rounded-lg text-[#343b48] transition hover:bg-white hover:text-[#870000]";
      openButton.setAttribute("aria-label", `Abrir ${attachment.nombre_original}`);
      openButton.title = "Abrir archivo";
      openButton.innerHTML = '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" class="size-4"><path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /><circle cx="10" cy="10" r="2.2" stroke="currentColor" stroke-width="1.6" /></svg>';
      openButton.addEventListener("click", openPrimary);
      actions.append(openButton);
    }

    const download = document.createElement("button");
    download.type = "button";
    download.className = "grid size-8 place-items-center rounded-lg text-[#343b48] transition hover:bg-white hover:text-[#870000]";
    download.setAttribute("aria-label", `Descargar ${attachment.nombre_original}`);
    download.title = "Descargar archivo";
    download.innerHTML = '<svg aria-hidden="true" viewBox="0 0 20 20" fill="none" class="size-4"><path d="M10 2.5v9m0 0 3.5-3.5M10 11.5 6.5 8M3 14v2.5h14V14" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>';
    download.addEventListener("click", async () => {
      try {
        await handleDownloadAttachment(attachment, baseUrl);
      } catch (error) {
        showToast(error.message ?? "No se pudo descargar el anexo.");
      }
    });
    actions.append(download);

    item.append(cardButton, actions);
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
