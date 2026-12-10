const roleNames = {
  ESTUDIANTE: "Estudiante",
  DOCENTE: "Docente",
  EMPLEADO: "Empleado",
  ADMINISTRADOR: "Administrador",
};

const loadingState = document.querySelector("#profile-loading");
const errorState = document.querySelector("#profile-error");
const profileCard = document.querySelector("#profile-card");
const toast = document.querySelector("#profile-toast");
let toastTimer;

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
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 2800);
}

function renderProfile(user) {
  const roleText = roleNames[user.rol] ?? user.rol;

  document.querySelector("#user-name").textContent = user.nombre_completo;
  document.querySelector("#user-role").textContent = roleText;
  document.querySelector("#user-avatar").textContent = initials(user.nombre_completo);

  document.querySelector("#profile-avatar").textContent = initials(user.nombre_completo);
  document.querySelector("#profile-name").textContent = user.nombre_completo;
  document.querySelector("#profile-email-header").textContent = user.correo_institucional;
  document.querySelector("#profile-role-badge").textContent = roleText;
  document.querySelector("#profile-status-badge").textContent = user.activo ? "Cuenta activa" : "Cuenta inactiva";

  document.querySelector("#profile-full-name").textContent = user.nombre_completo;
  document.querySelector("#profile-email").textContent = user.correo_institucional;
  document.querySelector("#profile-role").textContent = roleText;
  document.querySelector("#profile-id").textContent = user.id_usuario;
  document.querySelector("#profile-external-id").textContent = user.identificador_externo || "No asignado";
  document.querySelector("#profile-status").textContent = user.activo ? "Activa" : "Inactiva";

  loadingState.classList.add("hidden");
  profileCard.classList.remove("hidden");
}

async function loadProfile() {
  try {
    const response = await fetch("/api/v1/auth/perfil", { credentials: "same-origin" });
    if (response.status === 401) {
      window.location.replace("/");
      return;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.user) {
      throw new Error(data.message ?? "No se pudo cargar la información del perfil.");
    }
    renderProfile(data.user);
  } catch (error) {
    loadingState.classList.add("hidden");
    errorState.textContent = error.message ?? "No se pudo cargar la información del perfil.";
    errorState.classList.remove("hidden");
  }
}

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

loadProfile();
