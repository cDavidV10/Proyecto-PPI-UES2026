const groupRoleNames = {
  ESTUDIANTE: "Estudiante",
  DOCENTE: "Docente",
  EMPLEADO: "Empleado",
  ADMINISTRADOR: "Administrador",
};

const groupList = document.querySelector("#group-list");
const groupSearch = document.querySelector("#group-search");
const groupDetailEmpty = document.querySelector("#group-detail-empty");
const groupDetailContent = document.querySelector("#group-detail-content");
const groupMembers = document.querySelector("#group-members");
const groupMembersEmpty = document.querySelector("#group-members-empty");
const newGroupDialog = document.querySelector("#new-group-dialog");
const renameGroupDialog = document.querySelector("#rename-group-dialog");
const addMemberDialog = document.querySelector("#add-member-dialog");
const memberSearch = document.querySelector("#member-search");
const memberResults = document.querySelector("#member-results");
const toast = document.querySelector("#groups-toast");

let groups = [];
let selectedGroupId;
let selectedGroup;
let groupRequestId = 0;
let memberRequestId = 0;
let groupSearchTimer;
let memberSearchTimer;
let toastTimer;

function initials(value) {
  return String(value ?? "G")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase() || "G";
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

function createGroupCard(group) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.groupId = group.id_grupo;
  button.setAttribute("aria-pressed", String(group.id_grupo === selectedGroupId));
  button.className = group.id_grupo === selectedGroupId
    ? "flex w-full items-center gap-3 rounded-xl border border-[#fff0f0] bg-[#fff0f0] px-3.5 py-3 text-left transition"
    : "flex w-full items-center gap-3 rounded-xl border border-[#dfe3e9] bg-white px-3.5 py-3 text-left transition hover:bg-[#f7f8fa]";
  const avatar = document.createElement("span");
  avatar.className = "grid size-10 shrink-0 place-items-center rounded-full bg-[#e9ecf0] text-[10px] font-bold text-[#697386]";
  avatar.textContent = initials(group.nombre_grupo);
  const content = document.createElement("span");
  content.className = "min-w-0 flex-1";
  const name = document.createElement("span");
  name.className = group.id_grupo === selectedGroupId
    ? "block truncate text-sm font-bold text-[#870000]"
    : "block truncate text-sm font-semibold text-[#343b48]";
  name.textContent = group.nombre_grupo;
  const count = document.createElement("span");
  count.className = "mt-1 block text-[11px] text-[#697386]";
  count.textContent = `${group.total_miembros} ${Number(group.total_miembros) === 1 ? "integrante" : "integrantes"}`;
  const arrow = document.createElement("span");
  arrow.className = "text-lg text-[#697386]";
  arrow.textContent = "›";
  content.append(name, count);
  button.append(avatar, content, arrow);
  button.addEventListener("click", () => selectGroup(group.id_grupo));
  return button;
}

function renderGroupList() {
  groupList.replaceChildren(...groups.map(createGroupCard));
  const empty = groups.length === 0;
  document.querySelector("#group-list-empty").classList.toggle("hidden", !empty);
  const filtered = Boolean(groupSearch.value.trim());
  document.querySelector("#group-list-empty-title").textContent = filtered ? "No se encontraron grupos" : "Aún no tienes grupos";
  document.querySelector("#group-list-empty-copy").textContent = filtered
    ? "Prueba con otro nombre."
    : "Crea un grupo para organizar tus contactos.";
  document.querySelector("#group-list-empty-add").classList.toggle("hidden", filtered);
}

function renderMembers(group) {
  groupMembers.replaceChildren();
  for (const member of group.miembros) {
    const row = document.createElement("div");
    row.className = "flex items-center gap-3 py-2.5";
    const avatar = document.createElement("span");
    avatar.className = "grid size-8 shrink-0 place-items-center rounded-full bg-[#e9ecf0] text-[9px] font-bold text-[#697386]";
    avatar.textContent = initials(member.alias || member.nombre_completo);
    const identity = document.createElement("span");
    identity.className = "min-w-0 flex-1";
    const name = document.createElement("span");
    name.className = "block truncate text-xs font-semibold text-[#343b48]";
    name.textContent = member.alias || member.nombre_completo;
    const details = document.createElement("span");
    details.className = "mt-0.5 block truncate text-[10px] text-[#697386]";
    details.textContent = member.alias
      ? `${member.nombre_completo} · ${member.correo_institucional}`
      : member.correo_institucional;
    identity.append(name, details);
    if (!member.activo) {
      const inactive = document.createElement("span");
      inactive.className = "mr-2 shrink-0 text-[10px] text-[#9b4c14]";
      inactive.textContent = "Cuenta inactiva";
      identity.append(inactive);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.removeContactId = member.id_contacto;
    remove.className = "shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-[#697386] transition hover:bg-[#fff0f0] hover:text-[#870000]";
    remove.textContent = "Quitar";
    remove.setAttribute("aria-label", `Quitar a ${member.nombre_completo} del grupo`);
    row.append(avatar, identity, remove);
    groupMembers.append(row);
  }
  groupMembers.classList.toggle("hidden", group.miembros.length === 0);
  groupMembersEmpty.classList.toggle("hidden", group.miembros.length > 0);
}

function renderSelectedGroup() {
  if (!selectedGroup) {
    groupDetailEmpty.classList.remove("hidden");
    groupDetailContent.classList.add("hidden");
    return;
  }
  groupDetailEmpty.classList.add("hidden");
  groupDetailContent.classList.remove("hidden");
  document.querySelector("#group-detail-name").textContent = selectedGroup.nombre_grupo;
  document.querySelector("#group-chat-open").href = `/chat?grupo=${encodeURIComponent(selectedGroup.id_grupo)}`;
  const count = Number(selectedGroup.total_miembros);
  document.querySelector("#group-detail-meta").textContent = `${count} ${count === 1 ? "integrante" : "integrantes"} · creado por ti`;
  renderMembers(selectedGroup);
}

function selectGroup(groupId) {
  selectedGroupId = groupId;
  selectedGroup = groups.find((group) => group.id_grupo === groupId) ?? selectedGroup;
  renderGroupList();
  renderSelectedGroup();
}

async function loadGroups({ keepSelection = true } = {}) {
  const requestId = ++groupRequestId;
  document.querySelector("#group-list-status").textContent = "Cargando grupos...";
  try {
    const params = new URLSearchParams();
    const query = groupSearch.value.trim();
    if (query) params.set("q", query);
    const data = await apiRequest(`/api/v1/grupos${params.size ? `?${params}` : ""}`);
    if (requestId !== groupRequestId) return;
    groups = data.items;
    const stillAvailable = keepSelection && groups.find((group) => group.id_grupo === selectedGroupId);
    selectedGroup = stillAvailable ?? groups[0] ?? null;
    selectedGroupId = selectedGroup?.id_grupo;
    renderGroupList();
    renderSelectedGroup();
    document.querySelector("#group-list-status").textContent = "";
  } catch (error) {
    if (requestId !== groupRequestId) return;
    document.querySelector("#group-list-status").textContent = error.message ?? "No se pudieron cargar los grupos.";
  }
}

function openNewGroupDialog() {
  document.querySelector("#new-group-form").reset();
  setError(document.querySelector("#new-group-error"), "");
  newGroupDialog.showModal();
  document.querySelector("#new-group-name").focus();
}

function openRenameDialog() {
  if (!selectedGroup) return;
  document.querySelector("#rename-group-name").value = selectedGroup.nombre_grupo;
  setError(document.querySelector("#rename-group-error"), "");
  renameGroupDialog.showModal();
  document.querySelector("#rename-group-name").focus();
}

async function loadMemberContacts(query = "") {
  const requestId = ++memberRequestId;
  const status = document.querySelector("#member-search-status");
  status.textContent = query.length > 0 && query.length < 2 ? "Escribe al menos dos caracteres para buscar." : "Cargando contactos...";
  if (query.length === 1) {
    memberResults.replaceChildren();
    return;
  }

  try {
    const params = new URLSearchParams({ page: "1", pageSize: "50" });
    if (query) params.set("q", query);
    const data = await apiRequest(`/api/v1/contactos?${params}`);
    if (requestId !== memberRequestId) return;
    renderMemberContacts(data.items);
    status.textContent = data.pagination.totalItems > 50 ? "Se muestran hasta 50 contactos. Usa la búsqueda para encontrar otros." : "Selecciona un contacto para agregarlo al grupo.";
  } catch (error) {
    if (requestId !== memberRequestId) return;
    status.textContent = error.message ?? "No se pudieron cargar los contactos.";
  }
}

function renderMemberContacts(contacts) {
  memberResults.replaceChildren();
  if (contacts.length === 0) {
    const empty = document.createElement("p");
    empty.className = "px-3 py-5 text-center text-sm text-[#697386]";
    empty.textContent = "No se encontraron contactos en tu agenda.";
    memberResults.append(empty);
    return;
  }

  const existingIds = new Set(selectedGroup.miembros.map((member) => member.id_contacto));
  for (const contact of contacts) {
    const alreadyMember = existingIds.has(contact.id_contacto);
    const button = document.createElement("button");
    button.type = "button";
    button.disabled = alreadyMember || !contact.activo;
    button.className = "flex w-full items-center justify-between gap-3 border-b border-[#eef0f3] px-3 py-3 text-left last:border-b-0 hover:bg-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-55";
    const identity = document.createElement("span");
    identity.className = "min-w-0";
    const name = document.createElement("span");
    name.className = "block truncate text-sm font-semibold text-[#343b48]";
    name.textContent = contact.alias || contact.nombre_completo;
    const details = document.createElement("span");
    details.className = "mt-0.5 block truncate text-xs text-[#697386]";
    details.textContent = contact.alias
      ? `${contact.nombre_completo} · ${contact.correo_institucional}`
      : contact.correo_institucional;
    identity.append(name, details);
    const state = document.createElement("span");
    state.className = "shrink-0 text-[11px] font-semibold text-[#870000]";
    state.textContent = alreadyMember ? "Ya está en el grupo" : contact.activo ? "Agregar" : "Cuenta inactiva";
    button.append(identity, state);
    if (!button.disabled) {
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await apiRequest(`/api/v1/grupos/${encodeURIComponent(selectedGroup.id_grupo)}/miembros`, {
            method: "POST",
            body: JSON.stringify({ id_contacto: contact.id_contacto }),
          });
          addMemberDialog.close();
          showToast("Integrante agregado al grupo.");
          await loadGroups();
        } catch (error) {
          button.disabled = false;
          showToast(error.message ?? "No se pudo agregar el integrante.");
        }
      });
    }
    memberResults.append(button);
  }
}

async function loadCurrentUser() {
  try {
    const { user } = await apiRequest("/api/v1/auth/session");
    document.querySelector("#user-name").textContent = user.name;
    document.querySelector("#user-role").textContent = groupRoleNames[user.role] ?? user.role;
    document.querySelector("#user-avatar").textContent = initials(user.name);
    await loadGroups({ keepSelection: false });
  } catch {
    window.location.replace("/");
  }
}

document.querySelector("#new-group-open").addEventListener("click", openNewGroupDialog);
document.querySelector("#group-list-empty-add").addEventListener("click", openNewGroupDialog);
document.querySelector("#rename-group-open").addEventListener("click", openRenameDialog);
document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => document.querySelector(`#${button.dataset.closeDialog}`).close());
});
for (const dialog of [newGroupDialog, renameGroupDialog, addMemberDialog]) {
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
}

groupSearch.addEventListener("input", () => {
  clearTimeout(groupSearchTimer);
  groupSearchTimer = setTimeout(() => loadGroups(), 250);
});
document.querySelector("#new-group-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const saveButton = document.querySelector("#save-new-group");
  const name = document.querySelector("#new-group-name").value.trim();
  if (!name) return;
  saveButton.disabled = true;
  setError(document.querySelector("#new-group-error"), "");
  try {
    const created = await apiRequest("/api/v1/grupos", {
      method: "POST",
      body: JSON.stringify({ nombre_grupo: name }),
    });
    newGroupDialog.close();
    groupSearch.value = "";
    selectedGroupId = created.id_grupo;
    await loadGroups();
    showToast("Grupo creado.");
  } catch (error) {
    setError(document.querySelector("#new-group-error"), error.message ?? "No se pudo crear el grupo.");
  } finally {
    saveButton.disabled = false;
  }
});

document.querySelector("#rename-group-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selectedGroup) return;
  const saveButton = document.querySelector("#save-group-name");
  saveButton.disabled = true;
  setError(document.querySelector("#rename-group-error"), "");
  try {
    await apiRequest(`/api/v1/grupos/${encodeURIComponent(selectedGroup.id_grupo)}`, {
      method: "PATCH",
      body: JSON.stringify({ nombre_grupo: document.querySelector("#rename-group-name").value.trim() }),
    });
    renameGroupDialog.close();
    await loadGroups();
    showToast("Nombre del grupo actualizado.");
  } catch (error) {
    setError(document.querySelector("#rename-group-error"), error.message ?? "No se pudo renombrar el grupo.");
  } finally {
    saveButton.disabled = false;
  }
});

document.querySelector("#delete-group").addEventListener("click", async (event) => {
  if (!selectedGroup) return;
  if (!window.confirm(`¿Eliminar el grupo “${selectedGroup.nombre_grupo}”? Los contactos seguirán en tu agenda.`)) return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await apiRequest(`/api/v1/grupos/${encodeURIComponent(selectedGroup.id_grupo)}`, { method: "DELETE" });
    selectedGroupId = undefined;
    selectedGroup = undefined;
    await loadGroups({ keepSelection: false });
    showToast("Grupo eliminado.");
  } catch (error) {
    showToast(error.message ?? "No se pudo eliminar el grupo.");
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#add-member-open").addEventListener("click", () => {
  if (!selectedGroup) return;
  memberSearch.value = "";
  addMemberDialog.showModal();
  loadMemberContacts("");
  memberSearch.focus();
});

memberSearch.addEventListener("input", () => {
  clearTimeout(memberSearchTimer);
  memberSearchTimer = setTimeout(() => loadMemberContacts(memberSearch.value.trim()), 250);
});

groupMembers.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-remove-contact-id]");
  if (!button || !selectedGroup) return;
  button.disabled = true;
  try {
    await apiRequest(`/api/v1/grupos/${encodeURIComponent(selectedGroup.id_grupo)}/miembros/${encodeURIComponent(button.dataset.removeContactId)}`, { method: "DELETE" });
    await loadGroups();
    showToast("Integrante retirado del grupo.");
  } catch (error) {
    button.disabled = false;
    showToast(error.message ?? "No se pudo quitar el integrante.");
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
