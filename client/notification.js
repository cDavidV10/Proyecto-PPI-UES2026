const notificationButton = document.querySelector("#notification-button");
const notificationPanel = document.querySelector("#notification-panel");

if (notificationButton && notificationPanel) {
  const notificationCount = document.querySelector("#notification-count");
  const notificationTotal = document.querySelector("#notification-total");
  const notificationList = document.querySelector("#notification-list");
  const notificationEmpty = document.querySelector("#notification-empty");
  const notificationError = document.querySelector("#notification-error");
  let requestId = 0;

  function formatDate(value) {
    return new Intl.DateTimeFormat("es-SV", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(value));
  }

  function renderNotifications(data) {
    const total = Number(data.unreadCount) || 0;
    notificationCount.textContent = total > 99 ? "99+" : String(total);
    notificationCount.classList.toggle("hidden", total === 0);
    notificationButton.setAttribute("aria-label", total > 0 ? `Notificaciones, ${total} sin leer` : "Notificaciones");
    notificationTotal.textContent = total === 1 ? "1 mensaje sin leer" : `${total} mensajes sin leer`;
    notificationError.classList.add("hidden");
    notificationList.querySelectorAll("a[data-notification-item]").forEach((item) => item.remove());
    notificationEmpty.classList.toggle("hidden", data.items.length > 0);

    for (const item of data.items) {
      const link = document.createElement("a");
      link.dataset.notificationItem = "true";
      link.href = `/mensajes/${encodeURIComponent(item.id_mensaje)}?buzon=entrada`;
      link.className = "block border-b border-[#eef0f3] px-4 py-3 transition hover:bg-[#f7f8fa] focus:bg-[#f7f8fa] focus:outline-none";

      const meta = document.createElement("span");
      meta.className = "flex items-center justify-between gap-2 text-[10px] text-[#778092]";
      const category = document.createElement("span");
      category.className = "font-semibold uppercase tracking-wide text-[#870000]";
      category.textContent = item.es_notificacion_externa
        ? `Aviso institucional - ${item.remitente}`
        : `Mensaje de ${item.remitente}`;
      const date = document.createElement("time");
      date.dateTime = new Date(item.fecha_envio).toISOString();
      date.textContent = formatDate(item.fecha_envio);
      meta.append(category, date);

      const subject = document.createElement("span");
      subject.className = "mt-1 block truncate text-xs font-semibold text-[#343b48]";
      subject.textContent = item.asunto;
      const preview = document.createElement("span");
      preview.className = "mt-0.5 block line-clamp-2 text-[11px] leading-4 text-[#697386]";
      preview.textContent = item.vista_previa;
      link.append(meta, subject, preview);
      notificationList.insertBefore(link, notificationEmpty);
    }
  }

  async function loadNotifications({ quiet = false } = {}) {
    const currentRequest = ++requestId;
    try {
      const response = await fetch("/api/v1/notificaciones", { credentials: "same-origin" });
      if (currentRequest !== requestId) return;
      if (response.status === 401) {
        window.location.replace("/");
        return;
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? "No se pudieron cargar las notificaciones.");
      renderNotifications(data);
    } catch (error) {
      if (currentRequest !== requestId || quiet) return;
      notificationError.textContent = error.message ?? "No se pudieron cargar las notificaciones.";
      notificationError.classList.remove("hidden");
    }
  }

  function closeNotifications() {
    notificationPanel.classList.add("hidden");
    notificationButton.setAttribute("aria-expanded", "false");
  }

  notificationButton.addEventListener("click", () => {
    const willOpen = notificationPanel.classList.contains("hidden");
    notificationPanel.classList.toggle("hidden", !willOpen);
    notificationButton.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) loadNotifications();
  });
  document.querySelector("#notification-close")?.addEventListener("click", closeNotifications);
  document.addEventListener("click", (event) => {
    if (!notificationPanel.contains(event.target) && !notificationButton.contains(event.target)) closeNotifications();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !notificationPanel.classList.contains("hidden")) closeNotifications();
  });
  window.addEventListener("notifications-updated", () => loadNotifications({ quiet: true }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") loadNotifications({ quiet: true });
  });
  window.setInterval(() => {
    if (document.visibilityState === "visible") loadNotifications({ quiet: true });
  }, 30000);

  loadNotifications({ quiet: true });
}
