const extensionRows = document.querySelector("#extension-rows");
const termRows = document.querySelector("#term-rows");
const adminError = document.querySelector("#admin-error");

function initials(value) {
  return String(value ?? "Administrador")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "A";
}

async function apiRequest(url) {
  const response = await fetch(url, { credentials: "same-origin" });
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
    row.append(extension, reason, statusCell);
    extensionRows.append(row);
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
    const [{ user }, dashboard] = await Promise.all([
      apiRequest("/api/v1/auth/session"),
      apiRequest("/api/v1/admin/resumen"),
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
    renderExtensions(dashboard.extensiones);
    renderTerms(dashboard.terminos);
    status.textContent = "Información actualizada";
    adminError.classList.add("hidden");
  } catch (error) {
    status.textContent = "";
    adminError.textContent = error.message ?? "No se pudo cargar el panel administrativo.";
    adminError.classList.remove("hidden");
  }
}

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
