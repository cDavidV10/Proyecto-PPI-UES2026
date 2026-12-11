<<<<<<< HEAD
import { campusIdentityFromApiUser, resolveCampusIdentity } from "../server/campus-identity.js";
import { oidcEnabled, beginOidc, finishOidc } from "../server/oidc.js";
import { Router } from "express";
import { z } from "zod";
import { pool } from "../server/database.js";
import {
  IdpAccountInactiveError,
  IdpCredentialsError,
  IdpUnavailableError,
  authenticateWithIdp,
  getIdpPublicInfo,
  getIdpSettings,
  markLocalUserInactiveByEmail,
  upsertIdpUser,
  verifyIdpAccessToken,
} from "../server/idp.js";
=======
import { Router } from "express";
import { z } from "zod";
import { pool } from "../server/database.js";
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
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

<<<<<<< HEAD
const idpTokenSchema = z.object({
  access_token: z.string().trim().min(20).max(8192).optional(),
}).strict();

async function authenticateLocalAccount(email, password, { requireLocalOnly = false } = {}) {
  const result = await pool.query(
    `SELECT id_usuario,
            idp_id::text AS idp_id,
            nombre_completo,
            correo_institucional,
            rol,
            password,
            activo
     FROM public.usuarios
     WHERE lower(correo_institucional) = $1
     LIMIT 1`,
    [email],
  );

  const row = result.rowCount === 1 ? result.rows[0] : null;
  if (!row) return { status: "invalid" };
  if (requireLocalOnly && (row.idp_id !== null || row.password === null)) {
    return { status: "not_local" };
  }

  const passwordMatches = await verifyPassword(password, row.password);
  if (!passwordMatches) return { status: "invalid" };
  if (!row.activo) return { status: "inactive" };

  return {
    status: "ok",
    user: {
      id: String(row.id_usuario),
      name: row.nombre_completo,
      email: row.correo_institucional,
      role: row.rol,
    },
  };
}

async function resolveLoginAttempt(email, password) {
  const settings = getIdpSettings();
  if (settings.authMode === "INVALIDO") {
    return {
      status: "unavailable",
      codigo: "CONFIGURACION_INVALIDA",
      message: "La configuración AUTH_MODE del servidor no es válida.",
    };
  }

  if (settings.authMode === "LOCAL" && oidcEnabled()) {
    return {
      status: "unavailable",
      codigo: "CONFIGURACION_INVALIDA",
      message: "El acceso institucional está activo, pero AUTH_MODE no está configurado para validar con Campus.",
    };
  }
  if (settings.authMode === "LOCAL" || (settings.authMode === "HYBRID" && !settings.apiBase && !oidcEnabled())) {
    return authenticateLocalAccount(email, password);
  }
  if (oidcEnabled() && !settings.apiBase) {
    return {
      status: "unavailable",
      codigo: "IDP_NO_DISPONIBLE",
      message: "No se pudo configurar la conexión de autenticación con Campus.",
    };
  }

  try {
    const idpAuth = await authenticateWithIdp(email, password);
    if (oidcEnabled()) {
      // Autenticación con el endpoint oficial de Campus desde el servidor.
      // La identidad usa el mismo issuer + sub que el flujo OIDC, por lo que
      // una cuenta ya vinculada conserva su buzón y sus permisos.
      const identity = campusIdentityFromApiUser(
        idpAuth.user,
        settings.issuer,
        process.env.OIDC_ADMIN_ROLE || "G07_ADMIN_MENSAJERIA",
      );
      const campusUser = await resolveCampusIdentity(pool, identity);
      if (!campusUser.active) return { status: "inactive" };
      return {
        status: "ok",
        user: { id: campusUser.id, name: campusUser.name, email: campusUser.email, role: campusUser.role },
      };
    }

    const syncedUser = await upsertIdpUser(pool, idpAuth.user);
    if (!syncedUser.active) return { status: "inactive" };
    return {
      status: "ok",
      user: { id: syncedUser.id, name: syncedUser.name, email: syncedUser.email, role: syncedUser.role },
    };
  } catch (error) {
    if (error instanceof IdpAccountInactiveError) {
      await markLocalUserInactiveByEmail(pool, email);
      return { status: "inactive", message: error.message };
    }

    if (error instanceof IdpCredentialsError || error instanceof IdpUnavailableError) {
      if (settings.authMode === "HYBRID" && !oidcEnabled()) {
        const localFallback = await authenticateLocalAccount(email, password, { requireLocalOnly: true });
        if (localFallback.status === "ok" || localFallback.status === "inactive") {
          return localFallback;
        }
        if (localFallback.status === "invalid" && error instanceof IdpCredentialsError) {
          return { status: "invalid" };
        }
      }

      if (error instanceof IdpUnavailableError) {
        await pool.query(
          `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
           VALUES (NULL, 'LOGIN_IDP_NO_DISPONIBLE', 'ERROR', $1)`,
          [`correo=${email}; modo=${settings.authMode}`],
        ).catch(() => {});
        return { status: "unavailable", codigo: error.codigo, message: error.message };
      }
      return { status: "invalid" };
    }

    throw error;
  }
}

auth.get("/config", (_req, res) => {
  return res.status(200).json({...getIdpPublicInfo(), oidcEnabled: oidcEnabled()});
});

auth.get("/oidc", limitLoginAttempts, async (_req,res) => {
  if (!oidcEnabled()) return res.sendStatus(404);
  try { await beginOidc(res); } catch(error) { console.error("OIDC inicio:", error.message); res.redirect(303,"/?oidc_error=1"); }
});
auth.get("/callback", async (req,res) => {
  if (!oidcEnabled()) return res.sendStatus(404);
  try {
    const identity = await finishOidc(req,res);
    const user = await resolveCampusIdentity(pool,identity);
    if (!user.active) throw Error("Cuenta inactiva");
    await issueSessionCookie(res,{id:user.id,name:user.name,email:user.email,role:user.role});
    res.redirect(303,"/");
  } catch(error) { console.error("OIDC callback:", error.code || "", error.code ? "Error de infraestructura o base de datos" : error.message); res.redirect(303,"/?oidc_error=1"); }
});

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
auth.post("/login", limitLoginAttempts, async (req, res) => {
  if (!req.is("application/json")) {
    return res.status(415).json({ message: "Envía los datos de acceso en formato JSON." });
  }

  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(422).json({ message: "Escribe un correo válido y una contraseña." });
  }

  try {
<<<<<<< HEAD
    const outcome = await resolveLoginAttempt(parsed.data.email, parsed.data.password);
    if (outcome.status === "unavailable") {
      return res.status(503).json({ codigo: outcome.codigo, message: outcome.message });
    }
    if (outcome.status === "invalid" || outcome.status === "not_local") {
      return res.status(401).json({ codigo: "CREDENCIALES_INVALIDAS", message: "El correo o la contraseña no son correctos." });
    }
    if (outcome.status === "inactive") {
      return res.status(403).json({
        codigo: "ACCESO_DENEGADO",
        message: outcome.message ?? "La cuenta está deshabilitada.",
      });
    }

    await clearLoginAttempts(req);
    await issueSessionCookie(res, outcome.user);
    return res.status(200).json({ user: outcome.user });
  } catch (error) {
    if (error instanceof SessionStoreUnavailableError) {
      return res.status(503).json({ codigo: "SESIONES_NO_DISPONIBLES", message: error.message });
    }
    if (typeof error.message === "string" && (error.message.startsWith("JIT:") || error.message === "Cuenta local inactiva")) {
      return res.status(403).json({ codigo: "VINCULACION_REQUERIDA", message: "Tu identidad de Campus requiere vinculación o revisión administrativa en Mensajería." });
    }
    console.error("Fallo de autenticación:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "El servicio de acceso no está disponible. Intenta de nuevo." });
  }
});

auth.post("/idp/token", limitLoginAttempts, async (req, res) => {
  if (oidcEnabled()) return res.sendStatus(403);
  const settings = getIdpSettings();
  if (settings.authMode === "LOCAL") {
    return res.status(403).json({
      codigo: "IDP_NO_HABILITADO",
      message: "El intercambio de tokens del proveedor de identidad está deshabilitado en modo LOCAL.",
    });
  }
  if (settings.authMode === "INVALIDO") {
    return res.status(503).json({
      codigo: "CONFIGURACION_INVALIDA",
      message: "La configuración AUTH_MODE del servidor no es válida.",
    });
  }

  const bearer = typeof req.headers.authorization === "string" && /^bearer\s+/i.test(req.headers.authorization)
    ? req.headers.authorization.replace(/^bearer\s+/i, "").trim()
    : "";
  let bodyToken = "";
  if (!bearer) {
    if (!req.is("application/json")) {
      return res.status(415).json({ message: "Envía el token del IdP en formato JSON o cabecera Authorization Bearer." });
    }
    const parsed = idpTokenSchema.safeParse(req.body);
    if (!parsed.success || !parsed.data.access_token) {
      return res.status(422).json({ message: "Se requiere un access_token válido del proveedor de identidad." });
    }
    bodyToken = parsed.data.access_token;
  }

  try {
    const idpUser = await verifyIdpAccessToken(bearer || bodyToken);
    const syncedUser = await upsertIdpUser(pool, idpUser);
    if (!syncedUser.active) {
=======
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
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
      return res.status(403).json({ codigo: "ACCESO_DENEGADO", message: "La cuenta está deshabilitada." });
    }

    const user = {
<<<<<<< HEAD
      id: syncedUser.id,
      name: syncedUser.name,
      email: syncedUser.email,
      role: syncedUser.role,
    };
=======
      id: String(row.id_usuario),
      name: row.nombre_completo,
      email: row.correo_institucional,
      role: row.rol,
    };

>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    await clearLoginAttempts(req);
    await issueSessionCookie(res, user);
    return res.status(200).json({ user });
  } catch (error) {
<<<<<<< HEAD
    if (error instanceof IdpCredentialsError) {
      return res.status(401).json({ codigo: error.codigo, message: error.message });
    }
    if (error instanceof IdpAccountInactiveError) {
      return res.status(403).json({ codigo: error.codigo, message: error.message });
    }
    if (error instanceof IdpUnavailableError) {
      return res.status(503).json({ codigo: error.codigo, message: error.message });
    }
    if (error instanceof SessionStoreUnavailableError) {
      return res.status(503).json({ codigo: "SESIONES_NO_DISPONIBLES", message: error.message });
    }
    console.error("Fallo intercambiando token IdP:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo validar el acceso con el proveedor de identidad." });
=======
    if (error instanceof SessionStoreUnavailableError) {
      return res.status(503).json({ codigo: "SESIONES_NO_DISPONIBLES", message: error.message });
    }
    console.error("Fallo de autenticación PostgreSQL:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "El servicio de acceso no está disponible. Intenta de nuevo." });
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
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
