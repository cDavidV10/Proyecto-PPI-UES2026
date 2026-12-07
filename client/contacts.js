const pageSize = 5;
const contactRoleNames = {
  ESTUDIANTE: "Estudiante",
  DOCENTE: "Docente",
  EMPLEADO: "Empleado",
  ADMINISTRADOR: "Administrador",
};

const contactsList = document.querySelector("#contacts-list");
const contactsEmpty = document.querySelector("#contacts-empty");
const contactSearch = document.querySelector("#contact-search");
const roleFilter = document.querySelector("#role-filter");
const previousPageButton = document.querySelector("#previous-page");
const nextPageButton = document.querySelector("#next-page");
const addContactDialog = document.querySelector("#add-contact-dialog");
const editContactDialog = document.querySelector("#edit-contact-dialog");
const directorySearch = document.querySelector("#directory-search");
const directoryResults = document.querySelector("#directory-results");
const selectedContact = document.querySelector("#selected-contact");
const saveNewContactButton = document.querySelector("#save-new-contact");
const toast = document.querySelector("#contacts-toast");

let currentPage = 1;
let totalPages = 0;
let listRequestId = 0;
let directoryRequestId = 0;
let listSearchTimer;
let directorySearchTimer;
let toastTimer;
let selectedDirectoryUser;
let editingContact;
const contactsById = new Map();

function initials(value) {
  return String(value ?? "Usuario")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "U";
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 3000);
}

function setError(element, message) {
  element.textContent = message;
  element.classList.toggle("hidden", !message);
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: options.body
      ? { "Content-Type": "application/json", ...options.headers }
      : options.headers,
  });

  if (response.status === 401) {
    window.location.replace("/");
    throw new Error("La sesión expiró. Inicia sesión nuevamente.");
  }
  if (response.status === 204) return null;

  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message ?? "No se pudo completar la operación.");
  return result;
}

function createCell(className = "") {
  const cell = document.createElement("td");
  cell.className = className;
  return cell;
}

function createContactRow(contact) {
  const row = document.createElement("tr");
  row.className = "transition hover:bg-[#f7f8fa]";

  const nameCell = createCell("px-4 py-3");
  const identity = document.createElement("div");
  identity.className = "flex min-w-0 items-center gap-3";
  const avatar = document.createElement("span");
  avatar.className = "grid size-9 shrink-0 place-items-center rounded-full bg-[#e9ecf0] text-[10px] font-bold text-[#697386]";
  avatar.textContent = initials(contact.nombre_completo);
  const nameBlock = document.createElement("span");
  nameBlock.className = "min-w-0";
  const name = document.createElement("span");
  name.className = "block truncate text-sm font-semibold text-[#343b48]";
  name.textContent = contact.nombre_completo;
  nameBlock.append(name);
  if (contact.alias) {
    const alias = document.createElement("span");
    alias.className = "mt-0.5 block truncate text-[11px] text-[#778092]";
    alias.textContent = `Alias: ${contact.alias}`;
    nameBlock.append(alias);
  }
  if (!contact.activo) {
    const unavailable = document.createElement("span");
    unavailable.className = "mt-1 inline-block rounded-full bg-[#fff1e8] px-2 py-0.5 text-[10px] font-medium text-[#9b4c14]";
    unavailable.textContent = "Cuenta inactiva";
    nameBlock.append(unavailable);
  }
  identity.append(avatar, nameBlock);
  nameCell.append(identity);

  const emailCell = createCell("px-4 py-3 text-xs text-[#697386]");
  emailCell.textContent = contact.correo_institucional;
  const roleCell = createCell("px-4 py-3 text-xs text-[#697386]");
  roleCell.textContent = contactRoleNames[contact.rol] ?? contact.rol;

  const actionsCell = createCell("px-4 py-3");
  const actions = document.createElement("div");
  actions.className = "flex justify-end gap-2";
  if (contact.activo) {
    const chatLink = document.createElement("a");
    chatLink.href = `/chat?contact=${encodeURIComponent(contact.id_contacto)}`;
    chatLink.className = "rounded-lg px-2 py-1 text-xs font-semibold text-[#870000] transition hover:bg-[#fff0f0]";
    chatLink.textContent = "Chat";
    chatLink.setAttribute("aria-label", `Abrir chat con ${contact.nombre_completo}`);
    actions.append(chatLink);
  }
  const edit = document.createElement("button");
  edit.type = "button";
  edit.dataset.contactAction = "edit";
  edit.dataset.contactId = contact.id_contacto;
  edit.className = "rounded-lg px-2 py-1 text-xs font-semibold text-[#596273] transition hover:bg-[#fff0f0] hover:text-[#870000]";
  edit.textContent = "Editar";
  edit.setAttribute("aria-label", `Editar contacto ${contact.nombre_completo}`);
  const remove = document.createElement("button");
  remove.type = "button";
  remove.dataset.contactAction = "delete";
  remove.dataset.contactId = contact.id_contacto;
  remove.className = "rounded-lg px-2 py-1 text-xs font-semibold text-[#778092] transition hover:bg-[#fff0f0] hover:text-[#870000]";
  remove.textContent = "Eliminar";
  remove.setAttribute("aria-label", `Eliminar contacto ${contact.nombre_completo}`);
  actions.append(edit, remove);
  actionsCell.append(actions);
  row.append(nameCell, emailCell, roleCell, actionsCell);
  return row;
}

function renderContacts(data) {
  contactsById.clear();
  contactsList.replaceChildren();
  for (const contact of data.items) {
    contactsById.set(contact.id_contacto, contact);
    contactsList.append(createContactRow(contact));
  }

  document.querySelector("#stat-contacts").textContent = data.stats.contactos;
  document.querySelector("#stat-groups").textContent = data.stats.grupos;
  document.querySelector("#stat-accounts").textContent = data.stats.cuentas_validas;

  const totalItems = data.pagination.totalItems;
  const start = totalItems === 0 ? 0 : (data.pagination.page - 1) * pageSize + 1;
  const end = Math.min(data.pagination.page * pageSize, totalItems);
  document.querySelector("#pagination-summary").textContent = `Mostrando ${start}–${end} de ${totalItems} contactos`;
  document.querySelector("#page-indicator").textContent = `${data.pagination.page} / ${Math.max(data.pagination.totalPages, 1)}`;
  previousPageButton.disabled = data.pagination.page <= 1;
  nextPageButton.disabled = data.pagination.page >= data.pagination.totalPages;

  const isFiltered = Boolean(contactSearch.value.trim() || roleFilter.value);
  contactsEmpty.classList.toggle("hidden", data.items.length > 0);
  document.querySelector("#contacts-empty-title").textContent = isFiltered ? "No se encontraron contactos" : "Aún no tienes contactos";
  document.querySelector("#contacts-empty-copy").textContent = isFiltered
    ? "Prueba otra búsqueda o cambia el tipo de usuario."
    : "Agrega una cuenta del campus para tenerla a mano.";
  document.querySelector("#contacts-empty-add").classList.toggle("hidden", isFiltered);
}

async function loadContacts(page = currentPage) {
  currentPage = page;
  const requestId = ++listRequestId;
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  const query = contactSearch.value.trim();
  if (query) params.set("q", query);
  if (roleFilter.value) params.set("role", roleFilter.value);
  document.querySelector("#contacts-status").textContent = "Cargando...";

  try {
    const data = await apiRequest(`/api/v1/contactos?${params}`);
    if (requestId !== listRequestId) return;
    if (data.pagination.totalPages > 0 && page > data.pagination.totalPages) {
      loadContacts(data.pagination.totalPages);
      return;
    }
    totalPages = data.pagination.totalPages;
    renderContacts(data);
    document.querySelector("#contacts-status").textContent = "";
  } catch (error) {
    if (requestId !== listRequestId) return;
    document.querySelector("#contacts-status").textContent = error.message ?? "No se pudieron cargar los contactos.";
  }
}

function clearDirectorySelection() {
  selectedDirectoryUser = undefined;
  selectedContact.replaceChildren();
  selectedContact.classList.add("hidden");
  saveNewContactButton.disabled = true;
}

function selectDirectoryUser(user) {
  selectedDirectoryUser = user;
  selectedContact.replaceChildren();
  selectedContact.classList.remove("hidden");
  const name = document.createElement("p");
  name.className = "text-sm font-semibold text-[#343b48]";
  name.textContent = user.nombre_completo;
  const email = document.createElement("p");
  email.className = "mt-0.5 text-xs text-[#697386]";
  email.textContent = user.correo_institucional;
  const role = document.createElement("p");
  role.className = "mt-1 text-[11px] text-[#778092]";
  role.textContent = contactRoleNames[user.rol] ?? user.rol;
  selectedContact.append(name, email, role);
  saveNewContactButton.disabled = false;
  setError(document.querySelector("#add-contact-error"), "");
}

function renderDirectoryResults(items) {
  directoryResults.replaceChildren();
  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "px-3 py-4 text-sm text-[#697386]";
    empty.textContent = "No hay cuentas que coincidan con la búsqueda.";
    directoryResults.append(empty);
    return;
  }

  for (const user of items) {
    const option = document.createElement("button");
    option.type = "button";
    option.role = "option";
    option.disabled = user.ya_agregado;
    option.className = "flex w-full items-center justify-between gap-3 border-b border-[#eef0f3] px-3 py-3 text-left last:border-b-0 hover:bg-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-55";
    const identity = document.createElement("span");
    identity.className = "min-w-0";
    const name = document.createElement("span");
    name.className = "block truncate text-sm font-semibold text-[#343b48]";
    name.textContent = user.nombre_completo;
    const email = document.createElement("span");
    email.className = "mt-0.5 block truncate text-xs text-[#697386]";
    email.textContent = user.correo_institucional;
    identity.append(name, email);
    const state = document.createElement("span");
    state.className = "shrink-0 text-[11px] font-semibold text-[#870000]";
    state.textContent = user.ya_agregado ? "Ya agregado" : "Agregar";
    option.append(identity, state);
    if (!user.ya_agregado) option.addEventListener("click", () => selectDirectoryUser(user));
    directoryResults.append(option);
  }
}

async function searchDirectory(query) {
  const requestId = ++directoryRequestId;
  if (query.length < 2) {
    directoryResults.replaceChildren();
    if (query.length === 0) {
      const hint = document.createElement("p");
      hint.className = "px-3 py-4 text-sm text-[#778092]";
      hint.textContent = "Escribe al menos dos caracteres para buscar.";
      directoryResults.append(hint);
    }
    return;
  }

  const loading = document.createElement("p");
  loading.className = "px-3 py-4 text-sm text-[#697386]";
  loading.textContent = "Buscando cuentas...";
  directoryResults.replaceChildren(loading);
  try {
    const params = new URLSearchParams({ q: query });
    const data = await apiRequest(`/api/v1/contactos/directorio?${params}`);
    if (requestId !== directoryRequestId) return;
    renderDirectoryResults(data.items);
  } catch (error) {
    if (requestId !== directoryRequestId) return;
    const message = document.createElement("p");
    message.className = "px-3 py-4 text-sm text-[#a40000]";
    message.textContent = error.message ?? "No se pudo buscar la cuenta.";
    directoryResults.replaceChildren(message);
  }
}

function openAddContactDialog() {
  document.querySelector("#add-contact-form").reset();
  clearDirectorySelection();
  setError(document.querySelector("#add-contact-error"), "");
  directoryResults.replaceChildren();
  addContactDialog.showModal();
  directorySearch.focus();
  searchDirectory("");
}

function openEditContactDialog(contact) {
  editingContact = contact;
  const identity = document.querySelector("#edit-contact-identity");
  identity.replaceChildren();
  const name = document.createElement("p");
  name.className = "font-semibold text-[#343b48]";
  name.textContent = contact.nombre_completo;
  const email = document.createElement("p");
  email.className = "mt-1 text-xs text-[#697386]";
  email.textContent = contact.correo_institucional;
  identity.append(name, email);
  document.querySelector("#edit-contact-alias").value = contact.alias ?? "";
  setError(document.querySelector("#edit-contact-error"), "");
  editContactDialog.showModal();
  document.querySelector("#edit-contact-alias").focus();
}

async function loadCurrentUser() {
  try {
    const { user } = await apiRequest("/api/v1/auth/session");
    document.querySelector("#user-name").textContent = user.name;
    document.querySelector("#user-role").textContent = contactRoleNames[user.role] ?? user.role;
    document.querySelector("#user-avatar").textContent = initials(user.name);
    await loadContacts(1);
  } catch {
    window.location.replace("/");
  }
}

document.querySelector("#add-contact-open").addEventListener("click", openAddContactDialog);
document.querySelector("#contacts-empty-add").addEventListener("click", openAddContactDialog);
document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => document.querySelector(`#${button.dataset.closeDialog}`).close());
});
for (const dialog of [addContactDialog, editContactDialog]) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}

contactSearch.addEventListener("input", () => {
  clearTimeout(listSearchTimer);
  listSearchTimer = setTimeout(() => loadContacts(1), 250);
});
roleFilter.addEventListener("change", () => loadContacts(1));
previousPageButton.addEventListener("click", () => {
  if (currentPage > 1) loadContacts(currentPage - 1);
});
nextPageButton.addEventListener("click", () => {
  if (currentPage < totalPages) loadContacts(currentPage + 1);
});
contactsList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-contact-action]");
  if (!button) return;
  const contact = contactsById.get(button.dataset.contactId);
  if (!contact) return;

  if (button.dataset.contactAction === "edit") {
    openEditContactDialog(contact);
    return;
  }
  if (!window.confirm(`¿Eliminar a ${contact.nombre_completo} de tus contactos?`)) return;
  button.disabled = true;
  try {
    await apiRequest(`/api/v1/contactos/${encodeURIComponent(contact.id_contacto)}`, { method: "DELETE" });
    showToast("Contacto eliminado de tu agenda.");
    await loadContacts(currentPage);
  } catch (error) {
    button.disabled = false;
    showToast(error.message ?? "No se pudo eliminar el contacto.");
  }
});

directorySearch.addEventListener("input", () => {
  clearTimeout(directorySearchTimer);
  const query = directorySearch.value.trim();
  directorySearchTimer = setTimeout(() => searchDirectory(query), 250);
});

document.querySelector("#add-contact-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selectedDirectoryUser) return;
  saveNewContactButton.disabled = true;
  setError(document.querySelector("#add-contact-error"), "");
  try {
    await apiRequest("/api/v1/contactos", {
      method: "POST",
      body: JSON.stringify({
        id_usuario: selectedDirectoryUser.id_usuario,
        alias: document.querySelector("#new-contact-alias").value.trim() || null,
      }),
    });
    addContactDialog.close();
    showToast("Contacto agregado a tu agenda.");
    await loadContacts(1);
  } catch (error) {
    setError(document.querySelector("#add-contact-error"), error.message ?? "No se pudo agregar el contacto.");
  } finally {
    saveNewContactButton.disabled = !selectedDirectoryUser;
  }
});

document.querySelector("#edit-contact-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!editingContact) return;
  const saveButton = document.querySelector("#save-contact-changes");
  saveButton.disabled = true;
  setError(document.querySelector("#edit-contact-error"), "");
  try {
    await apiRequest(`/api/v1/contactos/${encodeURIComponent(editingContact.id_contacto)}`, {
      method: "PATCH",
      body: JSON.stringify({ alias: document.querySelector("#edit-contact-alias").value.trim() || null }),
    });
    editContactDialog.close();
    showToast("Contacto actualizado.");
    await loadContacts(currentPage);
  } catch (error) {
    setError(document.querySelector("#edit-contact-error"), error.message ?? "No se pudo actualizar el contacto.");
  } finally {
    saveButton.disabled = false;
  }
});

document.querySelectorAll("[data-info]").forEach((button) => {
  button.addEventListener("click", () => showToast(button.dataset.info));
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

loadCurrentUser();
