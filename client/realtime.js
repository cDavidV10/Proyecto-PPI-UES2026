const realtimeSocket = io();
window.mensajeriaSocket = realtimeSocket;

realtimeSocket.on("connect", () => {
  window.mensajeriaRealtimeConnected = true;
  window.dispatchEvent(new Event("realtime-connected"));
});

realtimeSocket.on("disconnect", () => {
  window.mensajeriaRealtimeConnected = false;
  window.dispatchEvent(new Event("realtime-disconnected"));
});

realtimeSocket.on("chat:relay_status", (status) => {
  window.mensajeriaChatRelayConnected = Boolean(status.connected);
  window.dispatchEvent(new CustomEvent("realtime-relay-status", { detail: status }));
});

realtimeSocket.on("mensaje:nuevo", (message) => {
  window.dispatchEvent(new CustomEvent("mensaje-nuevo", { detail: message }));
  window.dispatchEvent(new Event("notifications-updated"));
});

realtimeSocket.on("chat:mensaje_nuevo", (message) => {
  window.dispatchEvent(new CustomEvent("chat-mensaje-nuevo", { detail: message }));
});

realtimeSocket.on("connect_error", (error) => {
  window.mensajeriaRealtimeConnected = false;
  window.dispatchEvent(new Event("realtime-disconnected"));
  if (error.message === "unauthorized") window.location.replace("/");
});

fetch("/api/v1/auth/session", { credentials: "same-origin" })
  .then((response) => response.ok ? response.json() : null)
  .then((result) => {
    if (result?.user?.role !== "ADMINISTRADOR") return;
    for (const nav of document.querySelectorAll('nav[aria-label="Menú principal"], nav[aria-label="Navegación móvil"], nav[aria-label="Navegación principal"]')) {
      if (nav.querySelector('a[href="/admin"]')) continue;
      const mobile = nav.classList.contains("md:hidden");
      const sidebar = nav.classList.contains("space-y-1");
      const link = document.createElement("a");
      link.href = "/admin";
      link.textContent = "Administración";
      link.className = sidebar
        ? "flex h-11 items-center gap-3 rounded-xl px-4 text-sm text-[#697386] transition hover:bg-[#f7f8fa] hover:text-[#343b48]"
        : mobile
          ? "shrink-0 rounded-lg px-3 py-2 text-xs font-medium text-[#697386]"
          : "rounded-lg px-3 py-2 text-sm text-[#697386] hover:bg-[#f7f8fa]";
      if (sidebar) {
        const dot = document.createElement("span");
        dot.className = "size-1.5 rounded-full bg-[#bdc4ce]";
        link.prepend(dot);
      }
      nav.append(link);
    }
  })
  .catch(() => {});
