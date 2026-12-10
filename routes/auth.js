import { Router } from "express";
import { z } from "zod";
import { pool } from "../server/database.js";
import { verifyPassword } from "../server/passwords.js";
import { getRedisClient } from "../server/redis.js";
import {
  clearSessionCookie,
  issueSessionCookie,
  readSessionStatus,
  requireApiAuth,
  revokeSessionFromRequest,
  SessionStoreUnavailableError,
} from "../server/session.js";

export const auth = Router();

const loginSchema = z.object({
  email: z.string().trim().max(180).email().transform((email) => email.toLowerCase()),
  password: z.string().min(1).max(100),
}).strict();

const loginAttempts = new Map();
const loginWindowMs = 60_000;
const maxLoginAttempts = 10;

function getClientKey(req) {
  return req.ip ?? req.socket.remoteAddress ?? "unknown";
}

function checkLocalLoginAttempts(key) {
  const now = Date.now();
  let attempts = loginAttempts.get(key);

  if (!attempts || attempts.expiresAt <= now) {
    attempts = { count: 0, expiresAt: now + loginWindowMs };
  }

  if (attempts.count >= maxLoginAttempts) {
    return {
      blocked: true,
      retryAfterSeconds: Math.max(1, Math.ceil((attempts.expiresAt - now) / 1000)),
    };
  }

  attempts.count += 1;
  loginAttempts.set(key, attempts);

  if (loginAttempts.size > 1000) {
    for (const [ip, entry] of loginAttempts) {
      if (entry.expiresAt <= now) loginAttempts.delete(ip);
    }
  }

  return { blocked: false };
}

async function limitLoginAttempts(req, res, next) {
  const key = getClientKey(req);
  const redis = getRedisClient();

  if (redis) {
    const redisKey = `ratelimit:login:${key}`;
    try {
      const current = Number((await redis.get(redisKey)) ?? 0);
      if (current >= maxLoginAttempts) {
        const pttl = await redis.pTTL(redisKey);
        const retryAfter = pttl > 0 ? Math.ceil(pttl / 1000) : Math.ceil(loginWindowMs / 1000);
        res.setHeader("Retry-After", String(retryAfter));
        return res.status(429).json({ message: "Demasiados intentos. Espera un minuto y vuelve a intentar." });
      }
      const updated = await redis.incr(redisKey);
      if (updated === 1) {
        await redis.pExpire(redisKey, loginWindowMs);
      }
      return next();
    } catch {
      // Fallback al contador local si Redis falla temporalmente.
    }
  }

  const localResult = checkLocalLoginAttempts(key);
  if (localResult.blocked) {
    res.setHeader("Retry-After", String(localResult.retryAfterSeconds));
    return res.status(429).json({ message: "Demasiados intentos. Espera un minuto y vuelve a intentar." });
  }
  return next();
}

async function clearLoginAttempts(req) {
  const key = getClientKey(req);
  loginAttempts.delete(key);
  const redis = getRedisClient();
  if (redis) {
    await redis.del(`ratelimit:login:${key}`).catch(() => {});
  }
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
      `SELECT id_usuario, nombre_completo, correo_institucional, rol, password, activo
       FROM public.usuarios
       WHERE lower(correo_institucional) = $1
       LIMIT 1`,
      [parsed.data.email],
    );

    const row = result.rowCount === 1 ? result.rows[0] : null;
    const passwordMatches = row ? await verifyPassword(parsed.data.password, row.password) : false;
    if (!row || !passwordMatches) {
      return res.status(401).json({ codigo: "CREDENCIALES_INVALIDAS", message: "El correo o la contraseña no son correctos." });
    }
    if (!row.activo) {
      return res.status(403).json({ codigo: "ACCESO_DENEGADO", message: "La cuenta está deshabilitada." });
    }

    const user = {
      id: String(row.id_usuario),
      name: row.nombre_completo,
      email: row.correo_institucional,
      role: row.rol,
    };

    await clearLoginAttempts(req);
    await issueSessionCookie(res, user);
    return res.status(200).json({ user });
  } catch (error) {
    if (error instanceof SessionStoreUnavailableError) {
      return res.status(503).json({ codigo: "SESIONES_NO_DISPONIBLES", message: error.message });
    }
    console.error("Fallo de autenticación PostgreSQL:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "El servicio de acceso no está disponible. Intenta de nuevo." });
  }
});

auth.get("/session", async (req, res) => {
  const result = await readSessionStatus(req);
  if (result.status === "unavailable") {
    return res.status(503).json({ codigo: "SESIONES_NO_DISPONIBLES", message: "El almacén de sesiones no está disponible." });
  }
  if (result.status !== "valid") {
    return res.status(401).json({ codigo: result.codigo, message: "No hay una sesión activa." });
  }
  return res.status(200).json({ user: result.session.user });
});

auth.get("/perfil", requireApiAuth, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id_usuario::text AS id_usuario,
              identificador_externo,
              nombre_completo,
              correo_institucional,
              rol,
              activo
       FROM public.usuarios
       WHERE id_usuario = $1 AND activo = TRUE
       LIMIT 1`,
      [req.authenticatedUser.id],
    );
    if (result.rowCount !== 1) {
      return res.status(401).json({ message: "La cuenta ya no está activa. Inicia sesión nuevamente." });
    }
    return res.status(200).json({ user: result.rows[0] });
  } catch (error) {
    console.error("No se pudo cargar el perfil del usuario:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar la información del perfil. Intenta de nuevo." });
  }
});

auth.post("/logout", async (req, res) => {
  const revoked = await revokeSessionFromRequest(req);
  if (!revoked) {
    return res.status(503).json({
      codigo: "SESIONES_NO_DISPONIBLES",
      message: "No se pudo revocar la sesión en Redis.",
    });
  }
  clearSessionCookie(res);
  return res.status(200).json({ message: "La sesión se cerró correctamente." });
});
