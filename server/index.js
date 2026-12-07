import express, { json, static as static_ } from "express";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { PORT } from "./config.js";
import { pool } from "./database.js";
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

  const remainingSessionMs = socket.data.sessionExpiresAt * 1000 - Date.now();
  const sessionTimer = setTimeout(() => socket.disconnect(true), Math.max(0, remainingSessionMs));
  sessionTimer.unref?.();
  socket.once("disconnect", () => clearTimeout(sessionTimer));
});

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
