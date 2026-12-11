import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { authConfig } from "./config.js";
import { registerActiveSession, revokeSession, validateSessionState } from "./redis.js";

if (Buffer.byteLength(authConfig.sessionSecret, "utf8") < 32) {
  throw new Error("AUTH_SESSION_SECRET debe contener al menos 32 bytes aleatorios");
}

export class SessionStoreUnavailableError extends Error {
  constructor(message = "El almacén de sesiones no está disponible.") {
    super(message);
    this.name = "SessionStoreUnavailableError";
  }
}

const sessionSchema = z.object({
  jti: z.string().min(10).max(80),
  user: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    email: z.string().email(),
    role: z.enum(["ESTUDIANTE", "DOCENTE", "EMPLEADO", "ADMINISTRADOR"]),
  }),
  expiresAt: z.number().int().positive(),
});

function sign(encodedPayload) {
  return createHmac("sha256", authConfig.sessionSecret)
    .update(encodedPayload)
    .digest("base64url");
}

function extractRawToken(req) {
  const prefix = `${authConfig.cookieName}=`;
  const cookie = (req.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  if (cookie) return cookie.slice(prefix.length);

  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && /^bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^bearer\s+/i, "").trim();
  }
  return "";
}

function parseSignedToken(token) {
  if (!token) return { status: "missing", codigo: "NO_AUTENTICADO" };

  const [encodedPayload, suppliedSignature, extra] = token.split(".");
  if (!encodedPayload || !suppliedSignature || extra !== undefined) {
    return { status: "invalid", codigo: "TOKEN_INVALIDO" };
  }

  const expectedSignature = sign(encodedPayload);
  const supplied = Buffer.from(suppliedSignature);
  const expected = Buffer.from(expectedSignature);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return { status: "invalid", codigo: "TOKEN_INVALIDO" };
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    const result = sessionSchema.safeParse(payload);
    if (!result.success) return { status: "invalid", codigo: "TOKEN_INVALIDO" };
    if (result.data.expiresAt <= Math.floor(Date.now() / 1000)) {
      return { status: "expired", codigo: "TOKEN_EXPIRADO", session: result.data };
    }
    return { status: "parsed", session: result.data };
  } catch {
    return { status: "invalid", codigo: "TOKEN_INVALIDO" };
  }
}

export async function issueSessionCookie(res, user) {
  const jti = randomUUID();
  const expiresAt = Math.floor(Date.now() / 1000) + authConfig.sessionDurationSeconds;
  const payload = sessionSchema.parse({ jti, user, expiresAt });
  const registered = await registerActiveSession({
    jti,
    userId: payload.user.id,
    role: payload.user.role,
    expiresAt,
  });
  if (!registered) {
    throw new SessionStoreUnavailableError();
  }

  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const token = `${encodedPayload}.${sign(encodedPayload)}`;

  res.cookie(authConfig.cookieName, token, {
    httpOnly: true,
    secure: authConfig.cookieSecure,
<<<<<<< HEAD
    sameSite: process.env.OIDC_ISSUER ? "lax" : "strict",
=======
    sameSite: "strict",
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    path: "/",
    maxAge: authConfig.sessionDurationSeconds * 1000,
  });

  return { token, jti, expiresAt };
}

export async function readSessionStatus(req) {
  const parsed = parseSignedToken(extractRawToken(req));
  if (parsed.status !== "parsed") return parsed;

  const state = await validateSessionState(parsed.session.jti);
  if (state === "unavailable") {
    return { status: "unavailable", codigo: "SESIONES_NO_DISPONIBLES" };
  }
  if (state === "revoked") {
    return { status: "revoked", codigo: "SESION_REVOCADA" };
  }
  return { status: "valid", session: parsed.session };
}

export async function readSessionInfo(req) {
  const result = await readSessionStatus(req);
  return result.status === "valid" ? result.session : null;
}

export async function readSession(req) {
  const result = await readSessionStatus(req);
  return result.status === "valid" ? result.session.user : null;
}

export async function revokeSessionFromRequest(req) {
  const parsed = parseSignedToken(extractRawToken(req));
  if (!parsed.session) return true;
  return revokeSession(parsed.session.jti, parsed.session.expiresAt);
}

export function clearSessionCookie(res) {
  res.clearCookie(authConfig.cookieName, {
    httpOnly: true,
    secure: authConfig.cookieSecure,
<<<<<<< HEAD
    sameSite: process.env.OIDC_ISSUER ? "lax" : "strict",
=======
    sameSite: "strict",
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    path: "/",
  });
}

export async function requireAuth(req, res, next) {
  const result = await readSessionStatus(req);
  if (result.status === "unavailable") {
    return res.status(503).json({
      codigo: "SESIONES_NO_DISPONIBLES",
      message: "El almacén de sesiones no está disponible. Intenta de nuevo.",
    });
  }
  if (result.status !== "valid") return res.redirect(303, "/");
  req.authenticatedUser = result.session.user;
  req.sessionJti = result.session.jti;
  res.setHeader("Cache-Control", "no-store");
  return next();
}

export async function requireApiAuth(req, res, next) {
  const result = await readSessionStatus(req);
  if (result.status === "unavailable") {
    return res.status(503).json({
      codigo: "SESIONES_NO_DISPONIBLES",
      message: "El almacén de sesiones no está disponible. Intenta de nuevo.",
    });
  }
  if (result.status !== "valid") {
    return res.status(401).json({
      codigo: result.codigo,
      message: result.status === "revoked"
        ? "La sesión fue cerrada o revocada. Inicia sesión nuevamente."
        : "La sesión expiró o no es válida. Inicia sesión nuevamente.",
    });
  }
  req.authenticatedUser = result.session.user;
  req.sessionJti = result.session.jti;
  res.setHeader("Cache-Control", "private, no-store");
  return next();
}
