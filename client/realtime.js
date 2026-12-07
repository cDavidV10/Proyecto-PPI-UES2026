const realtimeSocket = io();
window.mensajeriaSocket = realtimeSocket;

realtimeSocket.on("connect", () => {
  window.dispatchEvent(new Event("realtime-connected"));
});

realtimeSocket.on("mensaje:nuevo", (message) => {
  window.dispatchEvent(new CustomEvent("mensaje-nuevo", { detail: message }));
  window.dispatchEvent(new Event("notifications-updated"));
});

realtimeSocket.on("chat:mensaje_nuevo", (message) => {
  window.dispatchEvent(new CustomEvent("chat-mensaje-nuevo", { detail: message }));
});

realtimeSocket.on("connect_error", (error) => {
  if (error.message === "unauthorized") window.location.replace("/");
});
