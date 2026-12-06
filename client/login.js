const passwordInput = document.querySelector("#password");
const togglePasswordButton = document.querySelector("#toggle-password");
const loginForm = document.querySelector("#login-form");
const loginMessage = document.querySelector("#login-message");

togglePasswordButton.addEventListener("click", () => {
  const shouldShow = passwordInput.type === "password";
  passwordInput.type = shouldShow ? "text" : "password";
  togglePasswordButton.textContent = shouldShow ? "Ocultar" : "Mostrar";
  togglePasswordButton.setAttribute("aria-label", `${shouldShow ? "Ocultar" : "Mostrar"} contraseña`);
  togglePasswordButton.setAttribute("aria-pressed", String(shouldShow));
});

loginForm.addEventListener("submit", (event) => {
  event.preventDefault();
  loginMessage.textContent = "El servicio de autenticación todavía no está conectado.";
  loginMessage.classList.remove("hidden");
});
