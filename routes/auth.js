import { Router } from "express";
import { z } from "zod";
import { pool } from "../server/database.js";
import { clearSessionCookie, issueSessionCookie, readSession } from "../server/session.js";

export const auth = Router();

const loginSchema = z.object({
  email: z.string().trim().max(180).email().transform((email) => email.toLowerCase()),
  password: z.string().min(1).max(100),
}).strict();

const loginAttempts = new Map();
const loginWindowMs = 60_000;
const maxLoginAttempts = 10;

function limitLoginAttempts(req, res, next) {
  const now = Date.now();
  const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
  let attempts = loginAttempts.get(key);

  if (!attempts || attempts.expiresAt <= now) {
    attempts = { count: 0, expiresAt: now + loginWindowMs };
  }

  if (attempts.count >= maxLoginAttempts) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((attempts.expiresAt - now) / 1000))));
    return res.status(429).json({ message: "Demasiados intentos. Espera un minuto y vuelve a intentar." });
  }

  attempts.count += 1;
  loginAttempts.set(key, attempts);

  if (loginAttempts.size > 1000) {
    for (const [ip, entry] of loginAttempts) {
      if (entry.expiresAt <= now) loginAttempts.delete(ip);
    }
  }

  return next();
}

auth.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  return next();
});

auth.post("/login", limitLoginAttempts, async (req, res) => {
  if (!req.is("application/json")) {
    return res.status(415).json({ message: "Envía los datos de acceso en formato JSON." });
  }

  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(422).json({ message: "Escribe un correo válido y una contraseña." });
  }

  try {
    const result = await pool.query(
      `SELECT id_usuario, nombre_completo, correo_institucional, rol
       FROM public.usuarios
       WHERE lower(correo_institucional) = $1
         AND password = $2
         AND activo = TRUE
       LIMIT 1`,
      [parsed.data.email, parsed.data.password],
    );

    if (result.rowCount !== 1) {
      return res.status(401).json({ message: "El correo o la contraseña no son correctos." });
    }

    const row = result.rows[0];
    const user = {
      id: String(row.id_usuario),
      name: row.nombre_completo,
      email: row.correo_institucional,
      role: row.rol,
    };

    loginAttempts.delete(req.ip ?? req.socket.remoteAddress ?? "unknown");
    issueSessionCookie(res, user);
    return res.status(200).json({ user });
  } catch (error) {
    console.error("Fallo de autenticación PostgreSQL:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "El servicio de acceso no está disponible. Intenta de nuevo." });
  }
});

auth.get("/session", (req, res) => {
  const user = readSession(req);
  if (!user) return res.status(401).json({ message: "No hay una sesión activa." });
  return res.status(200).json({ user });
});

auth.post("/logout", (_req, res) => {
  clearSessionCookie(res);
  return res.status(200).json({ message: "La sesión se cerró correctamente." });
});
