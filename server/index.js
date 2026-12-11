import express, { json, static as static_ } from "express";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { createAdapter } from "@socket.io/redis-adapter";
import { Server } from "socket.io";
import { PORT, appConfig } from "./config.js";
import { createNotificationClient, pool } from "./database.js";
<<<<<<< HEAD
import { startIdpDirectorySyncScheduler } from "./idp.js";
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
import { claimChatRelay, closeRedis, initRedis } from "./redis.js";
import { readSessionInfo } from "./session.js";
import { admin } from "../routes/admin.js";
import { auth } from "../routes/auth.js";
import { chat } from "../routes/chat.js";
import { contactos } from "../routes/contactos.js";
import { grupos } from "../routes/grupos.js";
import { healthRouter, integracion } from "../routes/integracion.js";
import { mensajes } from "../routes/mensajes.js";
import { mensajeria } from "../routes/mensajeria.js";
import { notificaciones } from "../routes/notificaciones.js";

const app = express();
app.set("trust proxy", appConfig.trustProxy);

const httpServer = createServer(app);
const io = new Server(httpServer);
app.locals.db = pool;
app.locals.io = io;
let chatRelayReady = false;
let shuttingDown = false;

io.use(async (socket, next) => {
  const origin = socket.handshake.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const forwardedHost = String(socket.request.headers["x-forwarded-host"] ?? "")
        .split(",")[0]
        .trim()
        .toLowerCase();
      const requestHost = (forwardedHost || socket.request.headers.host || "").toLowerCase();
      if (!requestHost || originHost !== requestHost) {
        next(new Error("unauthorized"));
        return;
      }
    } catch {
      next(new Error("unauthorized"));
      return;
    }
  }

  const session = await readSessionInfo(socket.request);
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
<<<<<<< HEAD
let idpSyncScheduler;
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896

function setChatRelayReady(ready) {
  if (chatRelayReady === ready) return;
  chatRelayReady = ready;
  io.local.emit("chat:relay_status", { connected: ready });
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

  const relayClaim = await claimChatRelay(identity.id_mensaje_chat);
  if (relayClaim === false) return;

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
    const emitter = relayClaim === true ? io : io.local;
    for (const row of result.rows) {
      const { id_destinatario, ...message } = row;
      emitter.to(`user:${id_destinatario}`).emit("chat:mensaje_nuevo", message);
    }
  } catch (error) {
    console.error("No se pudo retransmitir el evento de chat:", error.code ?? error.name ?? "Error");
  }
}

function scheduleChatListenerRetry() {
  if (chatListenerRetry || shuttingDown) return;
  chatListenerRetry = setTimeout(() => {
    chatListenerRetry = undefined;
    connectChatNotificationListener();
  }, 3000);
  chatListenerRetry.unref?.();
}

async function connectChatNotificationListener() {
  if (chatNotificationListener || shuttingDown) return;
  const listener = createNotificationClient();
  let retryScheduled = false;
  const recover = () => {
    if (retryScheduled || shuttingDown) return;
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

app.use((_req, res, next) => {
  res.setHeader("X-App-Node", appConfig.nodeName);
  next();
});
app.use(json({ limit: "48kb" }));
app.use(express.urlencoded({ extended: true }));
app.use("/", healthRouter);
app.use("/", mensajeria);
app.use("/api/v1/auth", auth);
app.use("/api/v1/admin", admin);
app.use("/api/v1/chat", chat);
app.use("/api/v1/contactos", contactos);
app.use("/api/v1/grupos", grupos);
app.use("/api/v1/integracion", integracion);
app.use("/api/v1/externo", integracion);
app.use("/api/v1/mensajes", mensajes);
app.use("/api/v1/notificaciones", notificaciones);
app.use(static_(process.cwd() + "/client", {
  setHeaders(res, filePath) {
    if (filePath.endsWith(".webmanifest")) {
      res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
    } else if (filePath.endsWith("\\sw.js") || filePath.endsWith("/sw.js")) {
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Service-Worker-Allowed", "/");
    }
  },
}));

async function startServer() {
  await mkdir(resolve(appConfig.attachmentsDirectory), { recursive: true });

  const redis = await initRedis();
  if (redis.enabled && redis.pubClient && redis.subClient) {
    io.adapter(createAdapter(redis.pubClient, redis.subClient));
  }

  connectChatNotificationListener();
<<<<<<< HEAD
  idpSyncScheduler = startIdpDirectorySyncScheduler(pool);
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server (${appConfig.nodeName}) running on 0.0.0.0:${PORT}`);
  });
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Recibida señal ${signal}, cerrando nodo ${appConfig.nodeName}...`);
  if (chatListenerRetry) clearTimeout(chatListenerRetry);
<<<<<<< HEAD
  idpSyncScheduler?.stop();
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896

  await Promise.allSettled([
    chatNotificationListener?.end(),
    new Promise((resolveClose) => io.close(() => resolveClose())),
    new Promise((resolveHttp) => httpServer.close(() => resolveHttp())),
    closeRedis(),
    pool.end(),
  ]);
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

startServer().catch((error) => {
  console.error("Error fatal iniciando el servidor:", error);
  process.exit(1);
});
