const pageSize = 10;
const VALID_MAILBOXES = new Set(["entrada", "salida", "general"]);
const initialUrlParams = new URLSearchParams(window.location.search);
const pathMailbox = window.location.pathname === "/salida"
  ? "salida"
  : window.location.pathname === "/buscar"
    ? "general"
    : "entrada";
const requestedMailbox = initialUrlParams.get("ambito") ?? initialUrlParams.get("scope");
let currentMailbox = VALID_MAILBOXES.has(requestedMailbox) ? requestedMailbox : pathMailbox;
let currentPage = 1;
let totalPages = 0;
let toastTimer;
let searchTimer;
let listRequestId = 0;
const recipientSearchTimers = { to: undefined, cc: undefined };

const logoutButton = document.querySelector("#logout-button");
const globalSearch = document.querySelector("#global-search");
const messageSearch = document.querySelector("#message-search");
const filterToggle = document.querySelector("#filter-toggle");
const filterMenu = document.querySelector("#filter-menu");
const searchScope = document.querySelector("#search-scope");
const subjectFilter = document.querySelector("#subject-filter");
const bodyFilter = document.querySelector("#body-filter");
const activeFilterBadge = document.querySelector("#active-filter-badge");
const clearFiltersButton = document.querySelector("#clear-filters");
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
const composeDialog = document.querySelector("#compose-dialog");
const composeForm = document.querySelector("#compose-form");
const composeError = document.querySelector("#compose-error");
const sendMessageButton = document.querySelector("#send-message-button");
const attachmentInput = document.querySelector("#compose-attachments");
const attachmentList = document.querySelector("#compose-attachment-list");
const toRecipientInput = document.querySelector("#to-recipient-input");
const ccRecipientInput = document.querySelector("#cc-recipient-input");
const toRecipientSuggestions = document.querySelector("#to-recipient-suggestions");
const ccRecipientSuggestions = document.querySelector("#cc-recipient-suggestions");
const selectedRecipients = { to: [], cc: [] };
const selectedGroups = { to: [], cc: [] };
const selectedAttachments = [];
const recipientRequestIds = { to: 0, cc: 0 };
let groupPickerRequestId = 0;
let sendingMessage = false;

function formatFileSize(value) {
  return value < 1024 * 1024 ? `${(value / 1024).toFixed(0)} KB` : `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function renderSelectedAttachments() {
  attachmentList.replaceChildren();
  attachmentList.classList.toggle("hidden", selectedAttachments.length === 0);
  selectedAttachments.forEach((file, index) => {
    const item = document.createElement("li");
    item.className = "flex items-center gap-3 rounded-lg border border-[#e1e5eb] bg-[#f8f9fb] px-3 py-2";
    const icon = document.createElement("span");
    icon.className = "grid size-8 shrink-0 place-items-center rounded-lg bg-white text-[9px] font-bold uppercase text-[#596273]";
    icon.textContent = file.name.split(".").at(-1)?.slice(0, 4) || "FILE";
    const details = document.createElement("span");
    details.className = "min-w-0 flex-1";
    const name = document.createElement("span");
    name.className = "block truncate text-xs font-semibold text-[#343b48]";
    name.textContent = file.name;
    const size = document.createElement("span");
    size.className = "text-[10px] text-[#778092]";
    size.textContent = formatFileSize(file.size);
    details.append(name, size);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.removeAttachment = String(index);
    remove.className = "grid size-8 shrink-0 place-items-center rounded-lg text-lg text-[#697386] transition hover:bg-white hover:text-[#870000]";
    remove.setAttribute("aria-label", `Quitar archivo ${file.name}`);
    remove.textContent = "×";
    item.append(icon, details, remove);
    attachmentList.append(item);
  });
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 2800);
}

const MAILBOX_META = {
  entrada: {
    path: "/bandeja",
    title: "Bandeja de entrada",
    subtitle: "Consulta y organiza los mensajes recibidos.",
    totalLabel: "Mensajes recibidos",
    secondLabel: "Sin leer",
    firstColumn: "Remitente",
    sectionLabel: "Mensajes recibidos",
    emptyTitle: "No encontramos mensajes",
    emptyDescription: "Tu bandeja todavía no tiene mensajes.",
    loadErrorTitle: "No se pudo cargar la bandeja de entrada",
  },
  salida: {
    path: "/salida",
    title: "Bandeja de salida",
    subtitle: "Consulta los mensajes que has enviado.",
    totalLabel: "Mensajes enviados",
    secondLabel: "Destinatarios",
    firstColumn: "Destinatarios",
    sectionLabel: "Mensajes enviados",
    emptyTitle: "No encontramos mensajes enviados",
    emptyDescription: "Los mensajes que envíes aparecerán aquí.",
    loadErrorTitle: "No se pudo cargar la bandeja de salida",
  },
  general: {
    path: "/buscar",
    title: "Búsqueda de mensajes",
    subtitle: "Busca en entrada y salida por palabras clave, asunto, cuerpo o anexos.",
    totalLabel: "Total de mensajes",
    secondLabel: "Sin leer",
    firstColumn: "Participante",
    sectionLabel: "Resultados en buzón de entrada y salida",
    emptyTitle: "No encontramos coincidencias",
    emptyDescription: "Prueba combinando palabras clave, texto en asunto o cuerpo, anexos o buzón.",
    loadErrorTitle: "No se pudo realizar la búsqueda de mensajes",
  },
};

function setFilterMenuOpen(open) {
  filterMenu.classList.toggle("hidden", !open);
  filterToggle.setAttribute("aria-expanded", String(open));
}

function activeAdvancedCriteriaCount() {
  let count = 0;
  if (subjectFilter?.value.trim()) count += 1;
  if (bodyFilter?.value.trim()) count += 1;
  if (attachmentFilter.checked) count += 1;
  if (currentMailbox !== "salida" && unreadFilter.checked) count += 1;
  return count;
}

function hasAnySearchCriteria() {
  return Boolean(messageSearch.value.trim() || activeAdvancedCriteriaCount() > 0);
}

function syncCriteriaUi() {
  if (searchScope) searchScope.value = currentMailbox;
  const advancedCount = activeAdvancedCriteriaCount();
  if (activeFilterBadge) {
    activeFilterBadge.textContent = String(advancedCount);
    activeFilterBadge.classList.toggle("hidden", advancedCount === 0);
  }
  clearFiltersButton?.classList.toggle("hidden", !hasAnySearchCriteria());
}

function configureMailbox() {
  const meta = MAILBOX_META[currentMailbox] ?? MAILBOX_META.entrada;
  const sent = currentMailbox === "salida";
  const general = currentMailbox === "general";

  document.querySelector("#page-title").textContent = meta.title;
  document.title = `${meta.title} · Mensajería UES`;
  document.querySelector("main h1 + p").textContent = meta.subtitle;
  document.querySelector("#total-stat-label").textContent = meta.totalLabel;
  document.querySelector("#entrada-tab-count-wrap").classList.toggle("hidden", sent);
  document.querySelector("#salida-tab-count-wrap").classList.toggle("hidden", currentMailbox === "entrada");
  document.querySelector("#general-tab-count-wrap")?.classList.toggle("hidden", !general);
  document.querySelector("#first-column-label").textContent = meta.firstColumn;
  document.querySelector("#second-stat-label").textContent = meta.secondLabel;
  document.querySelector("#mailbox-section").setAttribute("aria-label", meta.sectionLabel);
  unreadFilter.closest("label").classList.toggle("hidden", sent);

  for (const tab of document.querySelectorAll("[data-mailbox-tab]")) {
    const active = tab.dataset.mailboxTab === currentMailbox;
    tab.setAttribute("aria-selected", String(active));
    tab.classList.toggle("bg-white", active);
    tab.classList.toggle("text-[#343b48]", active);
    tab.classList.toggle("font-semibold", active);
    tab.classList.toggle("shadow-sm", active);
    tab.classList.toggle("text-[#697386]", !active);
  }

  const navigationItems = document.querySelectorAll(
    'aside nav [data-open-mailbox], nav[aria-label="Navegación móvil"] [data-open-mailbox]',
  );
  for (const item of navigationItems) {
    const active = item.dataset.openMailbox === currentMailbox;
    item.classList.toggle("bg-[#fff0f0]", active);
    item.classList.toggle("text-[#870000]", active);
    item.classList.toggle("font-semibold", active);
    item.classList.toggle("text-[#697386]", !active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
    if (item.closest("aside")) {
      item.classList.toggle("before:absolute", active);
      item.classList.toggle("before:inset-y-1", active);
      item.classList.toggle("before:left-0", active);
      item.classList.toggle("before:w-1", active);
      item.classList.toggle("before:rounded-full", active);
      item.classList.toggle("before:bg-[#e35b63]", active);
    }
  }
  syncCriteriaUi();
}

function switchMailbox(nextMailbox, { openCriteria = false } = {}) {
  if (!VALID_MAILBOXES.has(nextMailbox)) return;
  if (openCriteria || nextMailbox === "general") {
    setFilterMenuOpen(true);
  }
  if (nextMailbox === currentMailbox) return;
  currentMailbox = nextMailbox;
  configureMailbox();
  window.history.replaceState(null, "", MAILBOX_META[currentMailbox].path);
  loadInbox(1);
}

function resetSearchFilters() {
  messageSearch.value = "";
  if (globalSearch) globalSearch.value = "";
  if (subjectFilter) subjectFilter.value = "";
  if (bodyFilter) bodyFilter.value = "";
  attachmentFilter.checked = false;
  unreadFilter.checked = false;
  syncCriteriaUi();
  loadInbox(1);
}

function applyUrlFilters() {
  const keyword = initialUrlParams.get("q") ?? "";
  const subject = initialUrlParams.get("asunto") ?? initialUrlParams.get("subject") ?? "";
  const body = initialUrlParams.get("cuerpo") ?? initialUrlParams.get("body") ?? "";
  const withAttachmentsParam = initialUrlParams.get("withAttachments") === "true";
  const unreadOnlyParam = initialUrlParams.get("unreadOnly") === "true";

  if (keyword) {
    messageSearch.value = keyword;
    if (globalSearch) globalSearch.value = keyword;
  }
  if (subject && subjectFilter) subjectFilter.value = subject;
  if (body && bodyFilter) bodyFilter.value = body;
  if (withAttachmentsParam) attachmentFilter.checked = true;
  if (unreadOnlyParam && currentMailbox !== "salida") unreadFilter.checked = true;

  if (currentMailbox === "general" || activeAdvancedCriteriaCount() > 0) {
    setFilterMenuOpen(true);
  }
  syncCriteriaUi();
}

function setComposeError(message) {
  composeError.textContent = message;
  composeError.classList.toggle("hidden", !message);
}

function suggestionsFor(role) {
  return role === "to" ? toRecipientSuggestions : ccRecipientSuggestions;
}

function inputFor(role) {
  return role === "to" ? toRecipientInput : ccRecipientInput;
}

function recipientsOtherThan(role) {
  return selectedRecipients[role === "to" ? "cc" : "to"];
}

function renderRecipientChips(role) {
  const container = document.querySelector(`#${role}-recipient-chips`);
  const input = inputFor(role);
  container.querySelectorAll("[data-recipient-chip]").forEach((chip) => chip.remove());

  for (const recipient of selectedRecipients[role]) {
    const chip = document.createElement("span");
    chip.dataset.recipientChip = "true";
    chip.className = "inline-flex max-w-full items-center gap-1.5 rounded-lg bg-[#f1f2f4] py-1 pl-2.5 pr-1.5 text-xs text-[#343b48]";
    const label = document.createElement("span");
    label.className = "max-w-64 truncate";
    label.textContent = `${recipient.nombre_completo} <${recipient.correo_institucional}>`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.removeRecipient = recipient.correo_institucional;
    remove.dataset.recipientRole = role;
    remove.setAttribute("aria-label", `Quitar a ${recipient.nombre_completo}`);
    remove.className = "grid size-5 shrink-0 place-items-center rounded-md text-sm text-[#697386] hover:bg-white hover:text-[#870000]";
    remove.textContent = "×";
    chip.append(label, remove);
    container.insertBefore(chip, input);
  }
  renderGroupChips(role);
}

function renderGroupChips(role) {
  const container = document.querySelector(`#${role}-recipient-chips`);
  const input = inputFor(role);
  container.querySelectorAll("[data-group-chip]").forEach((chip) => chip.remove());

  for (const group of selectedGroups[role]) {
    const chip = document.createElement("span");
    chip.dataset.groupChip = "true";
    chip.className = "inline-flex max-w-full items-center gap-1.5 rounded-lg bg-[#fff0f0] py-1 pl-2.5 pr-1.5 text-xs text-[#870000]";
    const label = document.createElement("span");
    label.className = "max-w-52 truncate font-medium";
    label.textContent = `Grupo: ${group.nombre_grupo} (${group.total_miembros})`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.removeGroup = group.id_grupo;
    remove.dataset.recipientRole = role;
    remove.setAttribute("aria-label", `Quitar grupo ${group.nombre_grupo}`);
    remove.className = "grid size-5 shrink-0 place-items-center rounded-md text-sm text-[#870000] hover:bg-white";
    remove.textContent = "×";
    chip.append(label, remove);
    container.insertBefore(chip, input);
  }
}

function addGroupToRecipients(role, group) {
  const otherRole = role === "to" ? "cc" : "to";
  const alreadySelected = selectedGroups[role].some((selected) => selected.id_grupo === group.id_grupo);
  const selectedInOtherRole = selectedGroups[otherRole].some((selected) => selected.id_grupo === group.id_grupo);
  if (alreadySelected) {
    setComposeError("Ese grupo ya está agregado.");
    return;
  }
  if (role === "cc" && selectedInOtherRole) {
    setComposeError("Ese grupo ya está en Para; sus integrantes recibirán una sola copia como destinatarios principales.");
    return;
  }
  if (role === "to" && selectedInOtherRole) {
    selectedGroups.cc = selectedGroups.cc.filter((selected) => selected.id_grupo !== group.id_grupo);
    renderGroupChips("cc");
  }
  const totalSelections = selectedRecipients.to.length + selectedRecipients.cc.length
    + selectedGroups.to.length + selectedGroups.cc.length;
  if (totalSelections >= 50) {
    setComposeError("Puedes agregar como máximo 50 destinatarios o grupos.");
    return;
  }

  selectedGroups[role].push(group);
  renderGroupChips(role);
  document.querySelector(`#${role}-group-suggestions`).classList.add("hidden");
  setComposeError("");
}

function renderGroupSuggestions(role, items) {
  const list = document.querySelector(`#${role}-group-suggestions`);
  list.replaceChildren();
  if (items.length === 0) {
    const empty = document.createElement("div");
    empty.className = "px-3 py-4 text-center";
    const message = document.createElement("p");
    message.className = "text-xs text-[#697386]";
    message.textContent = "Aún no tienes grupos para seleccionar.";
    const link = document.createElement("a");
    link.href = "/grupos";
    link.className = "mt-2 inline-block text-xs font-semibold text-[#870000] hover:underline";
    link.textContent = "Crear un grupo";
    empty.append(message, link);
    list.append(empty);
  } else {
    for (const group of items) {
      const selectedHere = selectedGroups[role].some((selected) => selected.id_grupo === group.id_grupo);
      const selectedElsewhere = selectedGroups[role === "to" ? "cc" : "to"]
        .some((selected) => selected.id_grupo === group.id_grupo);
      const emptyGroup = Number(group.total_miembros) === 0;
      const option = document.createElement("button");
      option.type = "button";
      option.role = "option";
      option.disabled = selectedHere || selectedElsewhere || emptyGroup;
      option.className = "flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition hover:bg-[#fff0f0] disabled:cursor-not-allowed disabled:opacity-55";
      const name = document.createElement("span");
      name.className = "truncate text-sm font-medium text-[#343b48]";
      name.textContent = group.nombre_grupo;
      const state = document.createElement("span");
      state.className = "shrink-0 text-[11px] text-[#697386]";
      state.textContent = emptyGroup
        ? "Sin integrantes"
        : selectedHere || selectedElsewhere ? "Ya agregado" : `${group.total_miembros} integrantes`;
      option.append(name, state);
      if (!option.disabled) option.addEventListener("click", () => addGroupToRecipients(role, group));
      list.append(option);
    }
  }
  list.classList.remove("hidden");
}

async function toggleGroupSelector(role) {
  const list = document.querySelector(`#${role}-group-suggestions`);
  const otherRole = role === "to" ? "cc" : "to";
  document.querySelector(`#${otherRole}-group-suggestions`).classList.add("hidden");
  suggestionsFor(role).classList.add("hidden");
  if (!list.classList.contains("hidden")) {
    list.classList.add("hidden");
    return;
  }
  const requestId = ++groupPickerRequestId;
  list.replaceChildren();
  const loading = document.createElement("p");
  loading.className = "px-3 py-3 text-xs text-[#697386]";
  loading.textContent = "Cargando tus grupos...";
  list.append(loading);
  list.classList.remove("hidden");
  try {
    const response = await fetch("/api/v1/grupos", { credentials: "same-origin" });
    if (requestId !== groupPickerRequestId) return;
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.message ?? "No se pudieron cargar los grupos.");
    renderGroupSuggestions(role, data.items);
  } catch (error) {
    if (requestId !== groupPickerRequestId) return;
    list.replaceChildren();
    const message = document.createElement("p");
    message.className = "px-3 py-3 text-xs text-[#a40000]";
    message.textContent = error.message ?? "No se pudieron cargar los grupos.";
    list.append(message);
  }
}

function addRecipient(role, recipient) {
  clearTimeout(recipientSearchTimers[role]);
  recipientRequestIds[role] += 1;
  const email = recipient.correo_institucional.toLowerCase();
  const alreadyInTo = selectedRecipients.to.some((selected) => selected.correo_institucional.toLowerCase() === email);
  const alreadyInCc = selectedRecipients.cc.some((selected) => selected.correo_institucional.toLowerCase() === email);

  if (role === "cc" && alreadyInTo) {
    setComposeError("Este destinatario ya está en Para; recibirá una sola copia como destinatario principal.");
    return;
  }
  if ((role === "to" && alreadyInTo) || (role === "cc" && alreadyInCc)) {
    setComposeError("Ese destinatario ya está agregado.");
    return;
  }
  if (role === "to" && alreadyInCc) {
    selectedRecipients.cc = selectedRecipients.cc.filter(
      (selected) => selected.correo_institucional.toLowerCase() !== email,
    );
    renderRecipientChips("cc");
  }
  if (selectedRecipients.to.length + selectedRecipients.cc.length
    + selectedGroups.to.length + selectedGroups.cc.length >= 50) {
    setComposeError("Puedes agregar como máximo 50 destinatarios o grupos.");
    return;
  }

  selectedRecipients[role].push(recipient);
  renderRecipientChips(role);
  inputFor(role).value = "";
  suggestionsFor(role).replaceChildren();
  suggestionsFor(role).classList.add("hidden");
  setComposeError("");
  inputFor(role).focus();
}

function renderRecipientSuggestions(role, items) {
  const list = suggestionsFor(role);
  const selectedEmails = new Set([
    ...selectedRecipients[role].map((recipient) => recipient.correo_institucional.toLowerCase()),
    ...recipientsOtherThan(role).map((recipient) => recipient.correo_institucional.toLowerCase()),
  ]);
  const available = items.filter((item) => !selectedEmails.has(item.correo_institucional.toLowerCase()));
  list.replaceChildren();

  if (available.length === 0) {
    const empty = document.createElement("p");
    empty.className = "px-3 py-2 text-xs text-[#697386]";
    empty.textContent = "No se encontraron usuarios disponibles.";
    list.append(empty);
  } else {
    for (const user of available) {
      const option = document.createElement("button");
      option.type = "button";
      option.role = "option";
      option.dataset.recipientEmail = user.correo_institucional;
      option.dataset.recipientRole = role;
      option.dataset.recipientId = user.id_usuario;
      option.dataset.recipientName = user.nombre_completo;
      option.dataset.accountRole = user.rol;
      option.className = "block w-full rounded-lg px-3 py-2 text-left transition hover:bg-[#fff0f0] focus:bg-[#fff0f0] focus:outline-none";
      const name = document.createElement("span");
      name.className = "block text-sm font-medium text-[#343b48]";
      name.textContent = user.nombre_completo;
      const detail = document.createElement("span");
      detail.className = "block text-xs text-[#697386]";
      detail.textContent = `${user.correo_institucional} · ${roleLabel(user.rol)}`;
      option.append(name, detail);
      list.append(option);
    }
  }
  list.classList.remove("hidden");
}

async function searchRecipients(role) {
  const query = inputFor(role).value.trim();
  const requestId = ++recipientRequestIds[role];
  const list = suggestionsFor(role);
  if (query.length < 2) {
    list.replaceChildren();
    list.classList.add("hidden");
    return;
  }

  try {
    const response = await fetch(`/api/v1/mensajes/destinatarios?q=${encodeURIComponent(query)}`, {
      credentials: "same-origin",
    });
    if (requestId !== recipientRequestIds[role]) return;
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.message ?? "No se pudieron buscar destinatarios.");
    renderRecipientSuggestions(role, data.items);
  } catch {
    if (requestId !== recipientRequestIds[role]) return;
    list.replaceChildren();
    const error = document.createElement("p");
    error.className = "px-3 py-2 text-xs text-[#a40000]";
    error.textContent = "No se pudieron cargar las coincidencias. Intenta de nuevo.";
    list.append(error);
    list.classList.remove("hidden");
  }
}

function openCompose() {
  for (const role of ["to", "cc"]) {
    clearTimeout(recipientSearchTimers[role]);
    recipientRequestIds[role] += 1;
  }
  composeForm.reset();
  selectedAttachments.length = 0;
  renderSelectedAttachments();
  selectedRecipients.to.length = 0;
  selectedRecipients.cc.length = 0;
  selectedGroups.to.length = 0;
  selectedGroups.cc.length = 0;
  renderRecipientChips("to");
  renderRecipientChips("cc");
  document.querySelector("#cc-recipient-section").classList.add("hidden");
  document.querySelector("#toggle-cc").setAttribute("aria-expanded", "false");
  toRecipientSuggestions.replaceChildren();
  ccRecipientSuggestions.replaceChildren();
  toRecipientSuggestions.classList.add("hidden");
  ccRecipientSuggestions.classList.add("hidden");
  document.querySelector("#to-group-suggestions").classList.add("hidden");
  document.querySelector("#cc-group-suggestions").classList.add("hidden");
  document.querySelector("#body-character-count").textContent = "0";
  setComposeError("");
  composeDialog.classList.remove("hidden");
  composeDialog.classList.add("flex");
  document.body.classList.add("overflow-hidden");
  toRecipientInput.focus();
}

function closeCompose(force = false) {
  if (sendingMessage && !force) return;
  composeDialog.classList.add("hidden");
  composeDialog.classList.remove("flex");
  document.body.classList.remove("overflow-hidden");
  selectedAttachments.length = 0;
  renderSelectedAttachments();
  composeForm.reset();
  document.querySelector("#body-character-count").textContent = "0";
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
  const rowMailbox = message.buzon === "salida"
    ? "salida"
    : message.buzon === "entrada"
      ? "entrada"
      : currentMailbox === "salida"
        ? "salida"
        : "entrada";
  const sentRow = rowMailbox === "salida";
  const generalView = currentMailbox === "general";
  const unread = !sentRow && message.estado_lectura === "NO_LEIDO";
  const participantText = sentRow
    ? message.destinatarios_resumen ?? "Sin destinatarios"
    : message.remitente ?? "Sistema";
  const primaryText = generalView
    ? `${sentRow ? "Para" : "De"}: ${participantText}`
    : participantText;
  row.className = unread
    ? "bg-[#fffafa] transition hover:bg-[#fff3f3]"
    : "transition hover:bg-[#fafbfc]";

  const senderContent = document.createElement("div");
  senderContent.className = "flex items-center gap-3";
  const avatar = document.createElement("span");
  avatar.className = unread
    ? "grid size-9 shrink-0 place-items-center rounded-full bg-[#e7e9ed] text-[10px] font-bold text-[#4b5563]"
    : "grid size-9 shrink-0 place-items-center rounded-full bg-[#eef0f2] text-[10px] font-bold text-[#687181]";
  avatar.textContent = initials(participantText);
  const senderName = document.createElement("span");
  senderName.className = sentRow || generalView
    ? unread ? "block max-w-56 truncate font-semibold text-[#343b48]" : "block max-w-56 truncate text-[#343b48]"
    : unread ? "whitespace-nowrap font-semibold text-[#343b48]" : "whitespace-nowrap text-[#343b48]";
  senderName.textContent = primaryText;
  senderName.title = primaryText;
  senderContent.append(avatar, senderName);

  const subjectContent = document.createElement("div");
  const subjectButton = document.createElement("button");
  subjectButton.type = "button";
  subjectButton.dataset.messageId = message.id_mensaje;
  subjectButton.dataset.messageMailbox = rowMailbox;
  subjectButton.className = unread
    ? "text-left font-semibold text-[#252932] hover:text-[#870000]"
    : "text-left text-[#343b48] hover:text-[#870000]";
  subjectButton.textContent = message.asunto;
  subjectContent.append(subjectButton);

  if ((generalView || hasAnySearchCriteria()) && message.vista_previa) {
    const preview = document.createElement("p");
    preview.className = "mt-0.5 max-w-md truncate text-xs text-[#697386]";
    preview.textContent = message.vista_previa.replace(/\s+/g, " ").trim();
    subjectContent.append(preview);
  }

  if (generalView || message.tiene_adjuntos) {
    const badges = document.createElement("div");
    badges.className = "mt-1 flex flex-wrap items-center gap-1.5";
    if (generalView) {
      const mailboxBadge = document.createElement("span");
      mailboxBadge.className = sentRow
        ? "rounded-full bg-[#eef2f6] px-2 py-0.5 text-[10px] font-semibold text-[#343b48]"
        : "rounded-full bg-[#fff0f0] px-2 py-0.5 text-[10px] font-semibold text-[#870000]";
      mailboxBadge.textContent = sentRow ? "Salida" : "Entrada";
      badges.append(mailboxBadge);
    }
    if (message.tiene_adjuntos) {
      const attachmentBadge = document.createElement("span");
      attachmentBadge.className = "rounded-full bg-[#f1f2f4] px-2.5 py-0.5 text-[10px] font-semibold text-[#596273]";
      attachmentBadge.textContent = `${message.cantidad_adjuntos} ${message.cantidad_adjuntos === 1 ? "anexo" : "anexos"}`;
      badges.append(attachmentBadge);
    }
    subjectContent.append(badges);
  }

  const state = document.createElement("span");
  state.className = unread
    ? "inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-[#343b48]"
    : "inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-[#697386]";
  const stateDot = document.createElement("span");
  stateDot.className = unread ? "size-2 rounded-full bg-[#565d68]" : "size-2 rounded-full bg-[#c2c7cf]";
  const stateText = document.createElement("span");
  stateText.textContent = sentRow ? "Enviado" : unread ? "No leído" : "Leído";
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
  const filtered = hasAnySearchCriteria();
  const meta = MAILBOX_META[currentMailbox] ?? MAILBOX_META.entrada;
  emptyState.querySelector("p:first-child").textContent = meta.emptyTitle;
  emptyState.querySelector("p:last-child").textContent = filtered
    ? "Prueba con otra búsqueda o cambia los criterios."
    : meta.emptyDescription;
  emptyState.classList.toggle("hidden", data.items.length > 0);

  document.querySelector("#total-messages").textContent = data.stats.total;
  document.querySelector("#unread-count").textContent = currentMailbox === "salida"
    ? data.stats.destinatarios
    : data.stats.no_leidos;
  document.querySelector("#attachment-count").textContent = data.stats.con_adjuntos;

  const inboxCount = data.stats.entrada_total ?? (currentMailbox === "entrada" ? data.stats.total : null);
  const outboxCount = data.stats.salida_total ?? (currentMailbox === "salida" ? data.stats.total : null);
  if (inboxCount !== null) document.querySelector("#inbox-tab-count").textContent = inboxCount;
  if (outboxCount !== null) document.querySelector("#outbox-tab-count").textContent = outboxCount;
  const generalTabCount = document.querySelector("#general-tab-count");
  if (generalTabCount && inboxCount !== null && outboxCount !== null) {
    generalTabCount.textContent = inboxCount + outboxCount;
  }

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
    : currentMailbox === "general"
      ? "Mostrando los mensajes más recientes de entrada y salida"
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

async function loadInbox(page = currentPage, { quiet = false } = {}) {
  const requestId = ++listRequestId;
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  const query = messageSearch.value.trim();
  const subject = subjectFilter?.value.trim() ?? "";
  const body = bodyFilter?.value.trim() ?? "";
  if (query) params.set("q", query);
  if (subject) params.set("asunto", subject);
  if (body) params.set("cuerpo", body);
  if (currentMailbox !== "salida" && unreadFilter.checked) params.set("unreadOnly", "true");
  if (attachmentFilter.checked) params.set("withAttachments", "true");

  const endpoint = currentMailbox === "general"
    ? "/api/v1/mensajes/buscar"
    : `/api/v1/mensajes/${currentMailbox}`;
  if (currentMailbox === "general") params.set("ambito", "general");

  syncCriteriaUi();
  if (!quiet) showListLoading();
  try {
    const response = await fetch(`${endpoint}?${params}`, { credentials: "same-origin" });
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
    if (quiet) return;
    messageList.replaceChildren();
    emptyState.classList.remove("hidden");
    const meta = MAILBOX_META[currentMailbox] ?? MAILBOX_META.entrada;
    emptyState.querySelector("p:first-child").textContent = meta.loadErrorTitle;
    emptyState.querySelector("p:last-child").textContent = error.message ?? "Intenta de nuevo.";
    showToast(error.message ?? "No se pudo cargar la bandeja.");
  }
}

function openMessage(id, mailbox = currentMailbox) {
  const targetMailbox = mailbox === "salida" ? "salida" : "entrada";
  window.location.assign(`/mensajes/${encodeURIComponent(id)}?buzon=${targetMailbox}`);
}

async function applyReplyDraft() {
  const rawDraft = sessionStorage.getItem("mensajeria-reply-draft");
  if (!rawDraft) return;
  sessionStorage.removeItem("mensajeria-reply-draft");

  let draft;
  try {
    draft = JSON.parse(rawDraft);
  } catch {
    return;
  }
  if (typeof draft.email !== "string" || typeof draft.subject !== "string") return;

  openCompose();
  document.querySelector("#compose-subject").value = draft.subject.slice(0, 150);
  try {
    const response = await fetch(`/api/v1/mensajes/destinatarios?q=${encodeURIComponent(draft.email)}`, {
      credentials: "same-origin",
    });
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    const data = await response.json();
    const recipient = data.items?.find((user) => user.correo_institucional.toLowerCase() === draft.email.toLowerCase());
    if (!response.ok || !recipient) {
      setComposeError("No encontré una cuenta activa para responder a este remitente.");
      return;
    }
    addRecipient("to", recipient);
    document.querySelector("#compose-body").focus();
  } catch {
    setComposeError("No se pudo cargar el remitente para responder. Intenta de nuevo.");
  }
}

for (const input of [globalSearch, messageSearch, subjectFilter, bodyFilter]) {
  input?.addEventListener("input", () => {
    if (input === globalSearch && messageSearch) messageSearch.value = input.value;
    if (input === messageSearch && globalSearch) globalSearch.value = input.value;
    syncCriteriaUi();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadInbox(1), 250);
  });
  input?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    clearTimeout(searchTimer);
    loadInbox(1);
  });
}

filterToggle.addEventListener("click", () => {
  setFilterMenuOpen(filterMenu.classList.contains("hidden"));
});

searchScope?.addEventListener("change", () => {
  switchMailbox(searchScope.value);
});
unreadFilter.addEventListener("change", () => {
  syncCriteriaUi();
  loadInbox(1);
});
attachmentFilter.addEventListener("change", () => {
  syncCriteriaUi();
  loadInbox(1);
});
clearFiltersButton?.addEventListener("click", resetSearchFilters);
previousPageButton.addEventListener("click", () => {
  if (currentPage > 1) loadInbox(currentPage - 1);
});
nextPageButton.addEventListener("click", () => {
  if (currentPage < totalPages) loadInbox(currentPage + 1);
});
messageList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-message-id]");
  if (button) openMessage(button.dataset.messageId, button.dataset.messageMailbox);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !composeDialog.classList.contains("hidden")) {
    closeCompose();
    return;
  }
});

document.querySelectorAll("[data-open-compose]").forEach((button) => {
  button.addEventListener("click", openCompose);
});
document.querySelectorAll("[data-open-mailbox]").forEach((button) => {
  button.addEventListener("click", (event) => {
    event.preventDefault();
    switchMailbox(button.dataset.openMailbox, { openCriteria: button.dataset.openMailbox === "general" });
  });
});
document.querySelector("#close-compose").addEventListener("click", closeCompose);
document.querySelector("#cancel-compose").addEventListener("click", closeCompose);
composeDialog.addEventListener("click", (event) => {
  if (event.target === composeDialog) closeCompose();
});

document.querySelector("#toggle-cc").addEventListener("click", (event) => {
  const section = document.querySelector("#cc-recipient-section");
  const isExpanded = event.currentTarget.getAttribute("aria-expanded") === "true";
  section.classList.toggle("hidden", isExpanded);
  event.currentTarget.setAttribute("aria-expanded", String(!isExpanded));
  if (!isExpanded) ccRecipientInput.focus();
});

for (const [role, input, list] of [
  ["to", toRecipientInput, toRecipientSuggestions],
  ["cc", ccRecipientInput, ccRecipientSuggestions],
]) {
  input.addEventListener("input", () => {
    setComposeError("");
    clearTimeout(recipientSearchTimers[role]);
    recipientSearchTimers[role] = setTimeout(() => searchRecipients(role), 180);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const firstOption = list.querySelector("button[data-recipient-email]");
      if (firstOption) {
        addRecipient(role, {
          id_usuario: firstOption.dataset.recipientId,
          nombre_completo: firstOption.dataset.recipientName,
          correo_institucional: firstOption.dataset.recipientEmail,
          rol: firstOption.dataset.accountRole,
        });
      }
    }
    if (event.key === "Escape") list.classList.add("hidden");
  });
  list.addEventListener("click", (event) => {
    const option = event.target.closest("button[data-recipient-email]");
    if (!option) return;
    addRecipient(role, {
      id_usuario: option.dataset.recipientId,
      nombre_completo: option.dataset.recipientName,
      correo_institucional: option.dataset.recipientEmail,
      rol: option.dataset.accountRole,
    });
  });
}

document.addEventListener("click", (event) => {
  if (!document.querySelector("#to-recipient-group").contains(event.target)) {
    toRecipientSuggestions.classList.add("hidden");
    document.querySelector("#to-group-suggestions").classList.add("hidden");
  }
  if (!document.querySelector("#cc-recipient-section").contains(event.target)) {
    ccRecipientSuggestions.classList.add("hidden");
    document.querySelector("#cc-group-suggestions").classList.add("hidden");
  }
});

document.querySelectorAll("[data-group-role]").forEach((button) => {
  button.addEventListener("click", () => toggleGroupSelector(button.dataset.groupRole));
});

for (const container of [
  document.querySelector("#to-recipient-chips"),
  document.querySelector("#cc-recipient-chips"),
]) {
  container.addEventListener("click", (event) => {
    const removeGroup = event.target.closest("[data-remove-group]");
    if (removeGroup) {
      const role = removeGroup.dataset.recipientRole;
      selectedGroups[role] = selectedGroups[role].filter((group) => group.id_grupo !== removeGroup.dataset.removeGroup);
      renderGroupChips(role);
      return;
    }
    const remove = event.target.closest("[data-remove-recipient]");
    if (!remove) return;
    const role = remove.dataset.recipientRole;
    selectedRecipients[role] = selectedRecipients[role].filter(
      (recipient) => recipient.correo_institucional !== remove.dataset.removeRecipient,
    );
    renderRecipientChips(role);
  });
}

document.querySelector("#compose-body").addEventListener("input", (event) => {
  document.querySelector("#body-character-count").textContent = event.currentTarget.value.length;
});

attachmentInput.addEventListener("change", () => {
  let selectionError = "";
  for (const file of attachmentInput.files) {
    if (selectedAttachments.length >= 5) {
      selectionError = "Puedes adjuntar hasta 5 archivos por mensaje.";
      break;
    }
    if (file.size > 10 * 1024 * 1024) {
      selectionError = `“${file.name}” supera el máximo de 10 MB.`;
      continue;
    }
    selectedAttachments.push(file);
  }
  attachmentInput.value = "";
  renderSelectedAttachments();
  setComposeError(selectionError);
});

attachmentList.addEventListener("click", (event) => {
  const remove = event.target.closest("[data-remove-attachment]");
  if (!remove) return;
  selectedAttachments.splice(Number(remove.dataset.removeAttachment), 1);
  renderSelectedAttachments();
});

composeForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (sendingMessage) return;
  if (selectedRecipients.to.length === 0 && selectedGroups.to.length === 0) {
    setComposeError("Agrega al menos un destinatario en Para.");
    toRecipientInput.focus();
    return;
  }

  const payload = {
    to: selectedRecipients.to.map((recipient) => recipient.correo_institucional),
    cc: selectedRecipients.cc.map((recipient) => recipient.correo_institucional),
    toGroups: selectedGroups.to.map((group) => group.id_grupo),
    ccGroups: selectedGroups.cc.map((group) => group.id_grupo),
    subject: document.querySelector("#compose-subject").value.trim(),
    body: document.querySelector("#compose-body").value.trim(),
  };
  if (!payload.subject || !payload.body) {
    setComposeError("Escribe el asunto y el contenido del mensaje.");
    return;
  }

  sendingMessage = true;
  sendMessageButton.disabled = true;
  sendMessageButton.querySelector("span").textContent = selectedAttachments.length > 0 ? "Analizando y enviando…" : "Enviando…";
  setComposeError("");
  try {
    const headers = {};
    let requestBody = JSON.stringify(payload);
    if (selectedAttachments.length > 0) {
      requestBody = new FormData();
      requestBody.append("message", JSON.stringify(payload));
      for (const file of selectedAttachments) requestBody.append("attachments", file, file.name);
    } else {
      headers["Content-Type"] = "application/json";
    }
    const response = await fetch("/api/v1/mensajes/enviar", {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: requestBody,
    });
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    const result = await response.json();
    if (!response.ok) {
      const invalidEmails = Array.isArray(result.invalidRecipients) ? ` (${result.invalidRecipients.join(", ")})` : "";
      setComposeError(`${result.message ?? "No se pudo enviar el mensaje."}${invalidEmails}`);
      return;
    }

    sendingMessage = false;
    closeCompose(true);
    const attachmentsSent = Number(result.adjuntos ?? 0);
    const antivirusLabel = !attachmentsSent
      ? ""
      : result.antivirus?.analizado
        ? " (analizados por antivirus)"
        : result.antivirus?.modo === "INHABILITADO"
          ? " (sin análisis antivirus)"
          : "";
    const attachmentNote = attachmentsSent ? ` con ${attachmentsSent} archivo(s)${antivirusLabel}` : "";
    showToast(result.terminos_enmascarados
      ? `Mensaje enviado a ${result.destinatarios} destinatario(s)${attachmentNote}; se enmascararon términos restringidos.`
      : `Mensaje enviado a ${result.destinatarios} destinatario(s)${attachmentNote}.`);
    await loadInbox(1);
  } catch {
    setComposeError("No se pudo conectar con el servicio. El mensaje no se envió.");
  } finally {
    sendingMessage = false;
    sendMessageButton.disabled = false;
    sendMessageButton.querySelector("span").textContent = "Enviar mensaje";
  }
});

document.querySelectorAll("[data-coming-soon]").forEach((button) => {
  button.addEventListener("click", () => showToast(button.dataset.comingSoon));
});

window.addEventListener("mensaje-nuevo", (event) => {
  if (currentMailbox === "salida") return;
  const sender = event.detail?.remitente ?? "un usuario";
  showToast(`Nuevo mensaje de ${sender}.`);
  loadInbox(1, { quiet: true });
});

window.addEventListener("realtime-connected", () => {
  if (currentMailbox !== "salida") loadInbox(1, { quiet: true });
});

logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  window.mensajeriaSocket?.disconnect();
  try {
    const response = await fetch("/api/v1/auth/logout", { method: "POST", credentials: "same-origin" });
    if (!response.ok) throw new Error("No se pudo cerrar la sesión.");
    window.location.assign("/");
  } catch (error) {
    window.mensajeriaSocket?.connect();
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
    document.querySelector("#compose-from").textContent = `De: ${user.name} · ${user.email}`;
    return true;
  } catch {
    window.location.replace("/");
    return false;
  }
}

loadCurrentUser().then((authenticated) => {
  if (!authenticated) return;
  applyUrlFilters();
  configureMailbox();
  loadInbox(1);
  if (initialUrlParams.has("responder")) {
    applyReplyDraft();
  } else if (initialUrlParams.has("redactar")) {
    window.history.replaceState(null, "", MAILBOX_META[currentMailbox].path);
    openCompose();
  }
  const refreshIfVisible = () => {
    if (document.visibilityState === "visible"
      && composeDialog.classList.contains("hidden")) {
      loadInbox(currentPage, { quiet: true });
    }
  };
  document.addEventListener("visibilitychange", refreshIfVisible);
});
