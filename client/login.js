const passwordInput = document.querySelector("#password");
const togglePasswordButton = document.querySelector("#toggle-password");
const loginForm = document.querySelector("#login-form");
const loginMessage = document.querySelector("#login-message");
const loginButton = document.querySelector("#login-submit");
const loginButtonLabel = document.querySelector("#login-submit-label");
const loginTitle = document.querySelector("#login-title");
const sessionPanel = document.querySelector("#session-panel");
const logoutButton = document.querySelector("#logout-button");

togglePasswordButton.addEventListener("click", () => {
  const shouldShow = passwordInput.type === "password";
  passwordInput.type = shouldShow ? "text" : "password";
  togglePasswordButton.textContent = shouldShow ? "Ocultar" : "Mostrar";
  togglePasswordButton.setAttribute("aria-label", `${shouldShow ? "Ocultar" : "Mostrar"} contraseña`);
  togglePasswordButton.setAttribute("aria-pressed", String(shouldShow));
});

function showMessage(message) {
  loginMessage.textContent = message;
  loginMessage.classList.remove("hidden");
}

function showSession(user) {
  loginForm.classList.add("hidden");
  sessionPanel.classList.remove("hidden");
  loginTitle.textContent = "Sesión iniciada";
  document.querySelector("#session-user-name").textContent = user.name;
  document.querySelector("#session-user-email").textContent = user.email;
  document.querySelector("#session-user-role").textContent = user.role;
}

function showLogin() {
  sessionPanel.classList.add("hidden");
  loginForm.classList.remove("hidden");
  loginTitle.textContent = "Iniciar sesión";
  loginMessage.classList.add("hidden");
  loginForm.reset();
  passwordInput.type = "password";
  togglePasswordButton.textContent = "Mostrar";
  togglePasswordButton.setAttribute("aria-label", "Mostrar contraseña");
  togglePasswordButton.setAttribute("aria-pressed", "false");
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginMessage.classList.add("hidden");
  loginButton.disabled = true;
  loginButtonLabel.textContent = "Validando…";

  try {
    const response = await fetch("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        email: loginForm.elements.email.value,
        password: loginForm.elements.password.value,
      }),
    });
    const result = await response.json();

    if (!response.ok) {
      showMessage(result.message ?? "No fue posible iniciar sesión.");
      return;
    }

    loginForm.reset();
    showSession(result.user);
  } catch {
    showMessage("No se pudo conectar con el servicio. Intenta de nuevo.");
  } finally {
    loginButton.disabled = false;
    loginButtonLabel.textContent = "Iniciar sesión";
  }
});

logoutButton.addEventListener("click", async () => {
  logoutButton.disabled = true;
  try {
    const response = await fetch("/api/v1/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
    if (!response.ok) throw new Error("logout_failed");
    showLogin();
  } catch {
    showMessage("No se pudo cerrar la sesión. Intenta de nuevo.");
  } finally {
    logoutButton.disabled = false;
  }
});

async function restoreSession() {
  try {
    const response = await fetch("/api/v1/auth/session", { credentials: "same-origin" });
    if (!response.ok) return;
    const result = await response.json();
    showSession(result.user);
  } catch {
    // El formulario sigue disponible si el servicio no responde.
  }
}

restoreSession();
