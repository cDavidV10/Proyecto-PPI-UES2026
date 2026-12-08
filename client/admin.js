const extensionRows = document.querySelector("#extension-rows");
const termRows = document.querySelector("#term-rows");
const adminError = document.querySelector("#admin-error");
const extensionDialog = document.querySelector("#extension-dialog");
const extensionForm = document.querySelector("#extension-form");
const extensionFormError = document.querySelector("#extension-form-error");
const termDialog = document.querySelector("#term-dialog");
const termForm = document.querySelector("#term-form");
const termFormError = document.querySelector("#term-form-error");
const reportForm = document.querySelector("#report-filters");
const reportFrom = document.querySelector("#report-from");
const reportTo = document.querySelector("#report-to");
const reportError = document.querySelector("#report-error");
const downloadReportButton = document.querySelector("#download-report");
const adminToast = document.querySelector("#admin-toast");
let editingExtension;
let editingTerm;
let toastTimer;
let currentReport;
let reportRequestId = 0;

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

function setTermError(message) {
  termFormError.textContent = message;
  termFormError.classList.toggle("hidden", !message);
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
    edit.className = "cursor-pointer rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[#596273] hover:bg-[#f1f3f6]";
    edit.textContent = "Editar";
    edit.addEventListener("click", () => openExtensionDialog(item));
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "cursor-pointer rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[#870000] hover:bg-[#fff0f0]";
    toggle.textContent = item.activa ? "Desactivar" : "Activar";
    toggle.addEventListener("click", () => changeExtensionStatus(item));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "cursor-pointer rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[#697386] hover:bg-[#fff0f0] hover:text-[#870000]";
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

async function changeTermStatus(item) {
  try {
    await apiRequest(`/api/v1/admin/terminos/${encodeURIComponent(item.id_termino)}/estado`, {
      method: "PATCH",
      body: JSON.stringify({ activo: !item.activo }),
    });
    showToast(item.activo ? "Término desactivado." : "Término activado.");
    await loadAdminPanel();
  } catch (error) {
    showToast(error.message ?? "No se pudo cambiar el estado del término.");
  }
}

async function deleteTerm(item) {
  if (!window.confirm(`¿Eliminar el término «${item.termino}»?`)) return;
  try {
    await apiRequest(`/api/v1/admin/terminos/${encodeURIComponent(item.id_termino)}`, { method: "DELETE" });
    showToast("Término eliminado.");
    await loadAdminPanel();
  } catch (error) {
    showToast(error.message ?? "No se pudo eliminar el término.");
  }
}

function renderTerms(items) {
  termRows.replaceChildren();
  document.querySelector("#term-empty").classList.toggle("hidden", items.length > 0);
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "flex flex-wrap items-center justify-between gap-3 py-3";
    const details = document.createElement("div");
    details.className = "min-w-0 flex-1";
    const term = document.createElement("p");
    term.className = "truncate text-xs font-semibold text-[#343b48]";
    term.textContent = item.termino;
    const mask = document.createElement("span");
    mask.className = "mt-1 block truncate text-[10px] text-[#697386]";
    mask.textContent = `Se reemplaza por ${item.mascara}`;
    details.append(term, mask);

    const controls = document.createElement("div");
    controls.className = "flex shrink-0 items-center gap-1.5";
    const status = document.createElement("span");
    status.className = item.activo
      ? "rounded-full bg-[#edf7ef] px-2.5 py-1 text-[10px] font-semibold text-[#28743a]"
      : "rounded-full bg-[#f1f3f6] px-2.5 py-1 text-[10px] font-semibold text-[#697386]";
    status.textContent = item.activo ? "Activo" : "Inactivo";

    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "cursor-pointer rounded-lg px-2 py-1.5 text-[11px] font-semibold text-[#596273] hover:bg-[#f1f3f6]";
    edit.textContent = "Editar";
    edit.addEventListener("click", () => openTermDialog(item));
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "cursor-pointer rounded-lg px-2 py-1.5 text-[11px] font-semibold text-[#870000] hover:bg-[#fff0f0]";
    toggle.textContent = item.activo ? "Desactivar" : "Activar";
    toggle.addEventListener("click", () => changeTermStatus(item));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "cursor-pointer rounded-lg px-2 py-1.5 text-[11px] font-semibold text-[#697386] hover:bg-[#fff0f0] hover:text-[#870000]";
    remove.textContent = "Eliminar";
    remove.addEventListener("click", () => deleteTerm(item));
    controls.append(status, edit, toggle, remove);
    row.append(details, controls);
    termRows.append(row);
  }
}

function openTermDialog(item) {
  editingTerm = item ?? null;
  document.querySelector("#term-dialog-title").textContent = item ? "Editar término" : "Agregar término";
  document.querySelector("#term-value").value = item?.termino ?? "";
  document.querySelector("#term-mask").value = item?.mascara ?? "****";
  document.querySelector("#save-term").textContent = item ? "Guardar cambios" : "Agregar término";
  setTermError("");
  termDialog.showModal();
  document.querySelector("#term-value").focus();
}

function dateInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function initializeReportRange() {
  if (reportFrom.value && reportTo.value) return;
  const today = new Date();
  reportTo.value = dateInputValue(today);
  today.setDate(today.getDate() - 6);
  reportFrom.value = dateInputValue(today);
}

function formatReportDay(value) {
  const [year, month, day] = String(value).split("-").map(Number);
  return new Intl.DateTimeFormat("es-SV", { dateStyle: "medium", timeZone: "America/El_Salvador" })
    .format(new Date(year, month - 1, day, 12));
}

function formatReportTimestamp(value) {
  return new Intl.DateTimeFormat("es-SV", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/El_Salvador",
  }).format(new Date(value));
}

function formatFileSize(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1_048_576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function appendReportCell(row, value, className = "px-3 py-2.5 text-[#596273]") {
  const cell = document.createElement("td");
  cell.className = className;
  cell.textContent = String(value ?? "—");
  row.append(cell);
}

function renderReports(report) {
  document.querySelector("#report-messages").textContent = report.resumen.mensajes_enviados;
  document.querySelector("#report-rejected").textContent = report.resumen.adjuntos_rechazados;

  const dailyRows = document.querySelector("#report-daily-rows");
  dailyRows.replaceChildren();
  for (const item of report.actividad_diaria) {
    const row = document.createElement("tr");
    appendReportCell(row, formatReportDay(item.fecha), "px-3 py-2.5 font-medium text-[#343b48]");
    appendReportCell(row, item.mensajes_enviados);
    appendReportCell(row, item.adjuntos_rechazados);
    dailyRows.append(row);
  }
  document.querySelector("#report-daily-empty").classList.toggle("hidden", report.actividad_diaria.length > 0);

  const rejectedRows = document.querySelector("#report-rejected-rows");
  rejectedRows.replaceChildren();
  for (const item of report.archivos_rechazados) {
    const row = document.createElement("tr");
    appendReportCell(row, formatReportTimestamp(item.fecha_registro));
    appendReportCell(row, item.remitente);
    const fileCell = document.createElement("td");
    fileCell.className = "max-w-64 px-3 py-2.5";
    const fileName = document.createElement("span");
    fileName.className = "block truncate font-medium text-[#343b48]";
    fileName.textContent = item.nombre_original;
    const extension = document.createElement("span");
    extension.className = "mt-0.5 block text-[10px] uppercase text-[#778092]";
    extension.textContent = item.extension;
    fileCell.append(fileName, extension);
    row.append(fileCell);
    appendReportCell(row, formatFileSize(item.tamano_bytes));
    rejectedRows.append(row);
  }
  document.querySelector("#report-rejected-empty").classList.toggle("hidden", report.archivos_rechazados.length > 0);
  document.querySelector("#report-rejected-limit").classList.toggle("hidden", report.archivos_rechazados.length < report.limite_archivos);
}

async function loadReports() {
  const requestId = ++reportRequestId;
  const query = new URLSearchParams({ desde: reportFrom.value, hasta: reportTo.value });
  downloadReportButton.disabled = true;
  reportError.classList.add("hidden");
  try {
    const report = await apiRequest(`/api/v1/admin/reportes?${query.toString()}`);
    if (requestId !== reportRequestId) return;
    currentReport = report;
    renderReports(report);
    downloadReportButton.disabled = false;
  } catch (error) {
    if (requestId !== reportRequestId) return;
    currentReport = null;
    document.querySelector("#report-messages").textContent = "—";
    document.querySelector("#report-rejected").textContent = "—";
    document.querySelector("#report-daily-rows").replaceChildren();
    document.querySelector("#report-rejected-rows").replaceChildren();
    document.querySelector("#report-daily-empty").classList.remove("hidden");
    document.querySelector("#report-rejected-empty").classList.remove("hidden");
    document.querySelector("#report-rejected-limit").classList.add("hidden");
    reportError.textContent = error.message ?? "No se pudo generar el reporte.";
    reportError.classList.remove("hidden");
  }
}

async function loadAdminPanel() {
  const status = document.querySelector("#admin-status");
  initializeReportRange();
  try {
    const [{ user }, dashboard, extensions, terms] = await Promise.all([
      apiRequest("/api/v1/auth/session"),
      apiRequest("/api/v1/admin/resumen"),
      apiRequest("/api/v1/admin/extensiones"),
      apiRequest("/api/v1/admin/terminos"),
    ]);
    document.querySelector("#user-name").textContent = user.name;
    document.querySelector("#user-role").textContent = "Administrador";
    document.querySelector("#user-avatar").textContent = initials(user.name);

    const summary = dashboard.resumen;
    setCount("extension-count", summary.extensiones_bloqueadas, "tipo activo", "tipos activos");
    setCount("term-count", summary.terminos_activos, "término activo", "términos activos");
    setCount("message-count", summary.mensajes_hoy, "mensaje hoy", "mensajes hoy");
    renderExtensions(extensions.items);
    renderTerms(terms.items);
    await loadReports();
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

document.querySelector("#add-term").addEventListener("click", () => openTermDialog());
document.querySelectorAll("[data-close-term-dialog]").forEach((button) => {
  button.addEventListener("click", () => termDialog.close());
});
termDialog.addEventListener("click", (event) => {
  if (event.target === termDialog) termDialog.close();
});

reportForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  await loadReports();
});

downloadReportButton.addEventListener("click", () => {
  if (!currentReport) return;
  const escapeCsv = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  const lines = [
    ["Fecha", "Mensajes enviados", "Archivos rechazados"],
    ...currentReport.actividad_diaria.map((item) => [item.fecha, item.mensajes_enviados, item.adjuntos_rechazados]),
  ];
  const csv = `\uFEFF${lines.map((line) => line.map(escapeCsv).join(",")).join("\r\n")}`;
  const file = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = `reporte_${currentReport.desde}_${currentReport.hasta}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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

termForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const saveButton = document.querySelector("#save-term");
  const payload = {
    termino: document.querySelector("#term-value").value.trim(),
    mascara: document.querySelector("#term-mask").value.trim(),
  };
  const route = editingTerm
    ? `/api/v1/admin/terminos/${encodeURIComponent(editingTerm.id_termino)}`
    : "/api/v1/admin/terminos";
  saveButton.disabled = true;
  setTermError("");
  try {
    await apiRequest(route, {
      method: editingTerm ? "PUT" : "POST",
      body: JSON.stringify(payload),
    });
    const wasEditing = Boolean(editingTerm);
    termDialog.close();
    editingTerm = null;
    showToast(wasEditing ? "Término actualizado." : "Término agregado.");
    await loadAdminPanel();
  } catch (error) {
    setTermError(error.message ?? "No se pudo guardar el término.");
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
