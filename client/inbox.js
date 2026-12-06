const logoutButton = document.querySelector("#logout-button");
const globalSearch = document.querySelector("#global-search");
const messageSearch = document.querySelector("#message-search");
const filterToggle = document.querySelector("#filter-toggle");
const filterMenu = document.querySelector("#filter-menu");
const unreadFilter = document.querySelector("#unread-filter");
const attachmentFilter = document.querySelector("#attachment-filter");
const messageRows = [...document.querySelectorAll("[data-message-row]")];
const resultsCount = document.querySelector("#results-count");
const paginationSummary = document.querySelector("#pagination-summary");
const emptyState = document.querySelector("#empty-state");
const toast = document.querySelector("#toast");
let toastTimer;

function normalize(value) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function filterMessages() {
  const query = normalize(`${globalSearch?.value ?? ""} ${messageSearch.value}`.trim());
  let visibleCount = 0;

  for (const row of messageRows) {
    const matchesQuery = normalize(row.dataset.search ?? "").includes(query);
    const matchesReadState = !unreadFilter.checked || row.dataset.read === "false";
    const matchesAttachments = !attachmentFilter.checked || row.dataset.attachments === "true";
    const visible = matchesQuery && matchesReadState && matchesAttachments;
    row.classList.toggle("hidden", !visible);
    if (visible) visibleCount += 1;
  }

  emptyState.classList.toggle("hidden", visibleCount > 0);
  const total = messageRows.length;
  resultsCount.textContent = query || unreadFilter.checked || attachmentFilter.checked
    ? `Mostrando ${visibleCount} de ${total} mensajes`
    : "Mostrando los mensajes más recientes";
  paginationSummary.textContent = visibleCount === 0
    ? `0 de ${total} mensajes`
    : `1–${visibleCount} de ${total} mensajes`;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 2800);
}

for (const input of [globalSearch, messageSearch]) {
  input?.addEventListener("input", () => {
    if (input === globalSearch) messageSearch.value = input.value;
    if (input === messageSearch && globalSearch) globalSearch.value = input.value;
    filterMessages();
  });
}

filterToggle.addEventListener("click", () => {
  const isOpen = !filterMenu.classList.contains("hidden");
  filterMenu.classList.toggle("hidden", isOpen);
  filterToggle.setAttribute("aria-expanded", String(!isOpen));
});

unreadFilter.addEventListener("change", filterMessages);
attachmentFilter.addEventListener("change", filterMessages);

document.querySelectorAll("[data-coming-soon]").forEach((button) => {
  button.addEventListener("click", () => showToast(button.dataset.comingSoon));
});

logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  try {
    const response = await fetch("/api/v1/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
    if (!response.ok) throw new Error("logout_failed");
    window.location.assign("/");
  } catch {
    showToast("No se pudo cerrar la sesión. Intenta de nuevo.");
  } finally {
    logoutButton.disabled = false;
  }
});

async function loadCurrentUser() {
  try {
    const response = await fetch("/api/v1/auth/session", { credentials: "same-origin" });
    if (!response.ok) {
      window.location.replace("/");
      return;
    }

    const { user } = await response.json();
    document.querySelector("#user-name").textContent = user.name;
    document.querySelector("#user-role").textContent = user.role;
    const initials = user.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase();
    document.querySelector("#user-avatar").textContent = initials || "U";
  } catch {
    window.location.replace("/");
  }
}

loadCurrentUser();
