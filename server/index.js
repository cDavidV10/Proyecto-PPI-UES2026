import express, { json, static as static_ } from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { PORT } from "./config.js";
import { createNotificationClient, pool } from "./database.js";
import { readSessionInfo } from "./session.js";
import { admin } from "../routes/admin.js";
import { auth } from "../routes/auth.js";
import { chat } from "../routes/chat.js";
import { contactos } from "../routes/contactos.js";
import { grupos } from "../routes/grupos.js";
import { mensajes } from "../routes/mensajes.js";
import { mensajeria } from "../routes/mensajeria.js";
import { notificaciones } from "../routes/notificaciones.js";

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);
app.locals.db = pool;
app.locals.io = io;
let chatRelayReady = false;

io.use(async (socket, next) => {
  const origin = socket.handshake.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const requestHost = socket.request.headers.host?.toLowerCase();
      if (!requestHost || originHost !== requestHost) {
        next(new Error("unauthorized"));
        return;
      }
    } catch {
      next(new Error("unauthorized"));
      return;
    }
  }

  const session = readSessionInfo(socket.request);
  if (!session) {
    next(new Error("unauthorized"));
    return;
  }

  try {
    const result = await pool.query(
      "SELECT 1 FROM public.usuarios WHERE id_usuario = $1 AND activo = TRUE",
      [session.user.id],
    );
    if (result.rowCount !== 1) {
      next(new Error("unauthorized"));
      return;
    }

    socket.data.userId = session.user.id;
    socket.data.sessionExpiresAt = session.expiresAt;
    next();
  } catch {
    next(new Error("unavailable"));
  }
});

io.on("connection", (socket) => {
  socket.join(`user:${socket.data.userId}`);
  socket.emit("chat:relay_status", { connected: chatRelayReady });

  const remainingSessionMs = socket.data.sessionExpiresAt * 1000 - Date.now();
  const sessionTimer = setTimeout(() => socket.disconnect(true), Math.max(0, remainingSessionMs));
  sessionTimer.unref?.();
  socket.once("disconnect", () => clearTimeout(sessionTimer));
});

let chatNotificationListener;
let chatListenerRetry;

function setChatRelayReady(ready) {
  if (chatRelayReady === ready) return;
  chatRelayReady = ready;
  io.emit("chat:relay_status", { connected: ready });
}

async function relayChatMessage(notification) {
  let identity;
  try {
    identity = JSON.parse(notification.payload ?? "{}");
  } catch {
    return;
  }
  if (!/^[1-9]\d{0,18}$/.test(identity.id_conversacion ?? "")
    || !/^[1-9]\d{0,18}$/.test(identity.id_mensaje_chat ?? "")) return;

  try {
    const result = await pool.query(
      `SELECT m.id_conversacion::text AS id_conversacion,
              m.id_mensaje_chat::text AS id_mensaje_chat,
              m.id_remitente::text AS id_remitente,
              remitente.nombre_completo AS remitente,
              m.contenido,
              m.fecha_envio,
              participante.id_usuario::text AS id_destinatario
       FROM public.mensajes_chat m
       JOIN public.usuarios remitente ON remitente.id_usuario = m.id_remitente
       JOIN public.participantes_chat participante
         ON participante.id_conversacion = m.id_conversacion AND participante.activo = TRUE
       JOIN public.usuarios destinatario
         ON destinatario.id_usuario = participante.id_usuario AND destinatario.activo = TRUE
       WHERE m.id_conversacion = $1 AND m.id_mensaje_chat = $2`,
      [identity.id_conversacion, identity.id_mensaje_chat],
    );
    for (const row of result.rows) {
      const { id_destinatario, ...message } = row;
      io.to(`user:${id_destinatario}`).emit("chat:mensaje_nuevo", message);
    }
  } catch (error) {
    console.error("No se pudo retransmitir el evento de chat:", error.code ?? error.name ?? "Error");
  }
}

function scheduleChatListenerRetry() {
  if (chatListenerRetry) return;
  chatListenerRetry = setTimeout(() => {
    chatListenerRetry = undefined;
    connectChatNotificationListener();
  }, 3000);
  chatListenerRetry.unref?.();
}

async function connectChatNotificationListener() {
  if (chatNotificationListener) return;
  const listener = createNotificationClient();
  let retryScheduled = false;
  const recover = () => {
    if (retryScheduled) return;
    retryScheduled = true;
    if (chatNotificationListener === listener) chatNotificationListener = undefined;
    setChatRelayReady(false);
    void listener.end().catch(() => {});
    scheduleChatListenerRetry();
  };

  listener.on("notification", (notification) => {
    if (notification.channel === "chat_message") void relayChatMessage(notification);
  });
  listener.on("error", (error) => {
    console.error("Se perdió el listener de chat:", error.code ?? error.name ?? "Error");
    recover();
  });
  listener.on("end", recover);

  try {
    await listener.connect();
    chatNotificationListener = listener;
    await listener.query("LISTEN chat_message");
    setChatRelayReady(true);
    console.log("Listener de chat conectado a PostgreSQL.");
  } catch (error) {
    console.error("No se pudo iniciar el listener de chat:", error.code ?? error.name ?? "Error");
    recover();
    await listener.end().catch(() => {});
  }
}

connectChatNotificationListener();

app.use(json({ limit: "48kb" }));
app.use(express.urlencoded({ extended: true }));
app.use("/", mensajeria);
app.use("/api/v1/auth", auth);
app.use("/api/v1/admin", admin);
app.use("/api/v1/chat", chat);
app.use("/api/v1/contactos", contactos);
app.use("/api/v1/grupos", grupos);
app.use("/api/v1/mensajes", mensajes);
app.use("/api/v1/notificaciones", notificaciones);
app.use(static_(process.cwd() + "/client"));

httpServer.listen(PORT, () => {
  console.log(`Server running in port ${PORT}`);
});
