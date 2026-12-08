const extensionRows = document.querySelector("#extension-rows");
const termRows = document.querySelector("#term-rows");
const adminError = document.querySelector("#admin-error");
const extensionDialog = document.querySelector("#extension-dialog");
const extensionForm = document.querySelector("#extension-form");
const extensionFormError = document.querySelector("#extension-form-error");
const adminToast = document.querySelector("#admin-toast");
let editingExtension;
let toastTimer;

function initials(value) {
  return String(value ?? "Administrador")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "A";
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: options.body ? { "Content-Type": "application/json", ...options.headers } : options.headers,
  });
  if (response.status === 401) {
    window.location.replace("/");
    throw new Error("La sesión expiró.");
  }
  if (response.status === 403) {
    window.location.replace("/bandeja");
    throw new Error("Esta sección es exclusiva para administradores.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message ?? "No se pudo cargar el panel administrativo.");
  return data;
}

function showToast(message) {
  adminToast.textContent = message;
  adminToast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => adminToast.classList.add("hidden"), 2800);
}

function setExtensionError(message) {
  extensionFormError.textContent = message;
  extensionFormError.classList.toggle("hidden", !message);
}

function setCount(elementId, value, singular, plural) {
  const count = Number(value) || 0;
  document.querySelector(`#${elementId}`).textContent = `${count} ${count === 1 ? singular : plural}`;
}

function renderExtensions(items) {
  extensionRows.replaceChildren();
  document.querySelector("#extension-empty").classList.toggle("hidden", items.length > 0);
  for (const item of items) {
    const row = document.createElement("tr");
    const extension = document.createElement("td");
    extension.className = "px-3 py-3 font-semibold text-[#343b48]";
    extension.textContent = item.extension.startsWith(".") ? item.extension : `.${item.extension}`;
    const reason = document.createElement("td");
    reason.className = "px-3 py-3 text-[#697386]";
    reason.textContent = item.motivo || "Sin descripción";
    const statusCell = document.createElement("td");
    statusCell.className = "px-3 py-3";
    const status = document.createElement("span");
    status.className = item.activa
      ? "rounded-full bg-[#edf7ef] px-2.5 py-1 text-[10px] font-semibold text-[#28743a]"
      : "rounded-full bg-[#f1f3f6] px-2.5 py-1 text-[10px] font-semibold text-[#697386]";
    status.textContent = item.activa ? "Activa" : "Inactiva";
    statusCell.append(status);

    const actionsCell = document.createElement("td");
    actionsCell.className = "px-3 py-2 text-right";
    const actions = document.createElement("div");
    actions.className = "flex justify-end gap-1.5";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[#596273] hover:bg-[#f1f3f6]";
    edit.textContent = "Editar";
    edit.addEventListener("click", () => openExtensionDialog(item));
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[#870000] hover:bg-[#fff0f0]";
    toggle.textContent = item.activa ? "Desactivar" : "Activar";
    toggle.addEventListener("click", () => changeExtensionStatus(item));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[#697386] hover:bg-[#fff0f0] hover:text-[#870000]";
    remove.textContent = "Eliminar";
    remove.addEventListener("click", () => deleteExtension(item));
    actions.append(edit, toggle, remove);
    actionsCell.append(actions);
    row.append(extension, reason, statusCell, actionsCell);
    extensionRows.append(row);
  }
}

function openExtensionDialog(item) {
  editingExtension = item ?? null;
  document.querySelector("#extension-dialog-title").textContent = item ? "Editar extensión" : "Agregar extensión";
  document.querySelector("#extension-value").value = item?.extension ?? "";
  document.querySelector("#extension-reason").value = item?.motivo ?? "";
  document.querySelector("#save-extension").textContent = item ? "Guardar cambios" : "Agregar tipo";
  setExtensionError("");
  extensionDialog.showModal();
  document.querySelector("#extension-value").focus();
}

async function changeExtensionStatus(item) {
  try {
    await apiRequest(`/api/v1/admin/extensiones/${encodeURIComponent(item.id_extension)}/estado`, {
      method: "PATCH",
      body: JSON.stringify({ activa: !item.activa }),
    });
    showToast(item.activa ? "Extensión desactivada." : "Extensión activada.");
    await loadAdminPanel();
  } catch (error) {
    showToast(error.message ?? "No se pudo cambiar el estado.");
  }
}

async function deleteExtension(item) {
  if (!window.confirm(`¿Eliminar la regla ${item.extension}?`)) return;
  try {
    await apiRequest(`/api/v1/admin/extensiones/${encodeURIComponent(item.id_extension)}`, { method: "DELETE" });
    showToast("Extensión eliminada.");
    await loadAdminPanel();
  } catch (error) {
    showToast(error.message ?? "No se pudo eliminar la extensión.");
  }
}

function renderTerms(items) {
  termRows.replaceChildren();
  document.querySelector("#term-empty").classList.toggle("hidden", items.length > 0);
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "flex items-center justify-between gap-4 py-3";
    const term = document.createElement("span");
    term.className = "min-w-0 truncate text-xs font-semibold text-[#343b48]";
    term.textContent = item.termino;
    const mask = document.createElement("span");
    mask.className = "shrink-0 rounded-lg bg-[#f7f8fa] px-2.5 py-1 text-[10px] text-[#697386]";
    mask.textContent = item.activo ? `Se reemplaza por ${item.mascara}` : "Inactivo";
    row.append(term, mask);
    termRows.append(row);
  }
}

async function loadAdminPanel() {
  const status = document.querySelector("#admin-status");
  try {
    const [{ user }, dashboard, extensions] = await Promise.all([
      apiRequest("/api/v1/auth/session"),
      apiRequest("/api/v1/admin/resumen"),
      apiRequest("/api/v1/admin/extensiones"),
    ]);
    document.querySelector("#user-name").textContent = user.name;
    document.querySelector("#user-role").textContent = "Administrador";
    document.querySelector("#user-avatar").textContent = initials(user.name);

    const summary = dashboard.resumen;
    setCount("extension-count", summary.extensiones_bloqueadas, "tipo activo", "tipos activos");
    setCount("term-count", summary.terminos_activos, "término activo", "términos activos");
    setCount("message-count", summary.mensajes_hoy, "mensaje hoy", "mensajes hoy");
    document.querySelector("#report-messages").textContent = summary.mensajes_hoy;
    document.querySelector("#report-rejected").textContent = summary.adjuntos_rechazados;
    document.querySelector("#environment-label").textContent = dashboard.entorno.aplicacion;
    document.querySelector("#configuration-environment").textContent = dashboard.entorno.aplicacion;
    document.querySelector("#configuration-ssl").textContent = dashboard.entorno.sslPostgres;
    document.querySelector("#configuration-users").textContent = summary.usuarios_activos;
    renderExtensions(extensions.items);
    renderTerms(dashboard.terminos);
    status.textContent = "Información actualizada";
    adminError.classList.add("hidden");
  } catch (error) {
    status.textContent = "";
    adminError.textContent = error.message ?? "No se pudo cargar el panel administrativo.";
    adminError.classList.remove("hidden");
  }
}

document.querySelector("#add-extension").addEventListener("click", () => openExtensionDialog());
document.querySelectorAll("[data-close-extension-dialog]").forEach((button) => {
  button.addEventListener("click", () => extensionDialog.close());
});
extensionDialog.addEventListener("click", (event) => {
  if (event.target === extensionDialog) extensionDialog.close();
});

extensionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const saveButton = document.querySelector("#save-extension");
  const payload = {
    extension: document.querySelector("#extension-value").value.trim(),
    motivo: document.querySelector("#extension-reason").value.trim(),
  };
  const route = editingExtension
    ? `/api/v1/admin/extensiones/${encodeURIComponent(editingExtension.id_extension)}`
    : "/api/v1/admin/extensiones";
  saveButton.disabled = true;
  setExtensionError("");
  try {
    await apiRequest(route, {
      method: editingExtension ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    extensionDialog.close();
    showToast(editingExtension ? "Extensión actualizada." : "Extensión agregada.");
    editingExtension = null;
    await loadAdminPanel();
  } catch (error) {
    setExtensionError(error.message ?? "No se pudo guardar la extensión.");
  } finally {
    saveButton.disabled = false;
  }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  window.mensajeriaSocket?.disconnect();
  try {
    const response = await fetch("/api/v1/auth/logout", { method: "POST", credentials: "same-origin" });
    if (!response.ok) throw new Error("No se pudo cerrar la sesión.");
    window.location.assign("/");
  } catch {
    window.mensajeriaSocket?.connect();
    document.querySelector("#admin-error").textContent = "No se pudo cerrar la sesión. Intenta de nuevo.";
    document.querySelector("#admin-error").classList.remove("hidden");
  }
});

loadAdminPanel();
