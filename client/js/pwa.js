if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/js/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {
      // Puede fallar si el navegador aún no confía en el certificado autofirmado.
    });
  });
}

function updateOfflineBanner() {
  const existing = document.querySelector("#pwa-offline-banner");
  if (navigator.onLine) {
    existing?.remove();
    return;
  }
  if (existing || !document.body) return;

  const banner = document.createElement("div");
  banner.id = "pwa-offline-banner";
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");
  banner.className = "border-b border-[#f0c36d] bg-[#fffbeb] px-4 py-2 text-center text-xs font-medium text-[#7c4a03]";
  banner.textContent = "Estás sin conexión a la red o VPN. Verifica la conexión para enviar o actualizar mensajes.";
  document.body.prepend(banner);
}

let deferredInstallPrompt = null;

function showInstallChip() {
  if (!deferredInstallPrompt || !document.body || document.querySelector("#pwa-install-chip")) return;
  if (window.matchMedia?.("(display-mode: standalone)").matches) return;
  try {
    if (sessionStorage.getItem("pwa_install_dismissed") === "1") return;
  } catch {
    // Ignore storage restriction.
  }

  const wrapper = document.createElement("div");
  wrapper.id = "pwa-install-chip";
  wrapper.className = "fixed bottom-4 right-4 z-30 flex items-center gap-2 rounded-full border border-[#d6dbe3] bg-white px-3 py-1.5 shadow-lg";

  const installBtn = document.createElement("button");
  installBtn.type = "button";
  installBtn.className = "inline-flex items-center gap-2 text-xs font-semibold text-[#870000] hover:text-[#700000]";
  installBtn.textContent = "Instalar app";
  installBtn.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    await promptEvent.prompt();
    await promptEvent.userChoice.catch(() => null);
    wrapper.remove();
  });

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.setAttribute("aria-label", "Cerrar aviso de instalación");
  closeBtn.className = "rounded-full px-1.5 text-xs font-bold text-[#697386] hover:text-[#252932]";
  closeBtn.textContent = "×";
  closeBtn.addEventListener("click", () => {
    try {
      sessionStorage.setItem("pwa_install_dismissed", "1");
    } catch {
      // Ignore storage restriction.
    }
    wrapper.remove();
  });

  wrapper.append(installBtn, closeBtn);
  document.body.append(wrapper);
}

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  if (document.readyState !== "loading") {
    showInstallChip();
  }
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  document.querySelector("#pwa-install-chip")?.remove();
});

window.addEventListener("online", updateOfflineBanner);
window.addEventListener("offline", updateOfflineBanner);

function clearWebStorageSafely() {
  try {
    sessionStorage.clear();
  } catch {
    // Ignore storage restriction.
  }
  try {
    localStorage.clear();
  } catch {
    // Ignore storage restriction.
  }
}

async function clearPwaLocalSessionData() {
  clearWebStorageSafely();
  if ("caches" in window) {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    } catch {
      // Ignore Cache Storage errors.
    }
  }
}

window.clearPwaLocalSessionData = clearPwaLocalSessionData;

if (typeof window.fetch === "function") {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const response = await nativeFetch(...args);
    const requestUrl = typeof args[0] === "string" ? args[0] : String(args[0]?.url || "");
    if (requestUrl.includes("/api/v1/auth/logout") && response.ok) {
      await clearPwaLocalSessionData();
    } else if (response.status === 401 && requestUrl.includes("/api/v1/")) {
      clearWebStorageSafely();
    }
    return response;
  };
}

window.addEventListener("DOMContentLoaded", () => {
  updateOfflineBanner();
  showInstallChip();
  const retryButton = document.querySelector("#pwa-retry-btn");
  retryButton?.addEventListener("click", () => window.location.reload());
});
