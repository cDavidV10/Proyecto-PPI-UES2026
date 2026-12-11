const loginMessage = document.querySelector("#login-message");

function showMessage(message) {
  loginMessage.textContent = message;
  loginMessage.classList.remove("hidden");
}

function homeForRole(role) {
  return role === "ADMINISTRADOR" ? "/admin" : "/bandeja";
}

async function restoreSession() {
  try {
    const response = await fetch("/api/v1/auth/session", { credentials: "same-origin" });
    if (!response.ok) return;
    const { user } = await response.json();
    if (user) window.location.replace(homeForRole(user.role));
  } catch {
    // El enlace de Campus permanece disponible si el servicio no responde.
  }
}

restoreSession();

if (new URLSearchParams(location.search).has("oidc_error")) {
  showMessage("No se pudo completar el acceso con Campus. Intenta de nuevo o contacta al administrador.");
}