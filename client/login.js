const passwordInput = document.querySelector("#password");
const togglePasswordButton = document.querySelector("#toggle-password");
const loginForm = document.querySelector("#login-form");
const loginMessage = document.querySelector("#login-message");
const loginButton = document.querySelector("#login-submit");
const loginButtonLabel = document.querySelector("#login-submit-label");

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
    window.location.assign("/bandeja");
  } catch {
    showMessage("No se pudo conectar con el servicio. Intenta de nuevo.");
  } finally {
    loginButton.disabled = false;
    loginButtonLabel.textContent = "Iniciar sesión";
  }
});

async function restoreSession() {
  try {
    const response = await fetch("/api/v1/auth/session", { credentials: "same-origin" });
    if (response.ok) window.location.replace("/bandeja");
  } catch {
    // El formulario sigue disponible si el servicio no responde.
  }
}

restoreSession();
