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
      link.className = sidebar
        ? "flex h-11 items-center gap-3 rounded-xl px-4 text-sm text-[#697386] transition hover:bg-[#f7f8fa] hover:text-[#343b48]"
        : mobile
          ? "inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-[#697386]"
          : "inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-[#697386] hover:bg-[#f7f8fa]";
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("aria-hidden", "true");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("fill", "none");
      icon.setAttribute("class", mobile ? "size-3.5 shrink-0" : "size-4 shrink-0");
      icon.innerHTML = '<path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6l-7-3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" /><path d="m9 12 2 2 4-4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />';
      link.append(icon, document.createTextNode("Administración"));
      nav.append(link);
    }
  })
  .catch(() => {});
