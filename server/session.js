import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { authConfig } from "./config.js";

if (Buffer.byteLength(authConfig.sessionSecret, "utf8") < 32) {
  throw new Error("AUTH_SESSION_SECRET debe contener al menos 32 bytes aleatorios");
}

const sessionSchema = z.object({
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

export function issueSessionCookie(res, user) {
  const expiresAt = Math.floor(Date.now() / 1000) + authConfig.sessionDurationSeconds;
  const payload = sessionSchema.parse({ user, expiresAt });
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const token = `${encodedPayload}.${sign(encodedPayload)}`;

  res.cookie(authConfig.cookieName, token, {
    httpOnly: true,
    secure: authConfig.cookieSecure,
    sameSite: "strict",
    path: "/",
    maxAge: authConfig.sessionDurationSeconds * 1000,
  });
}

export function readSessionInfo(req) {
  const prefix = `${authConfig.cookieName}=`;
  const cookie = (req.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));

  if (!cookie) return null;

  const token = cookie.slice(prefix.length);
  const [encodedPayload, suppliedSignature, extra] = token.split(".");
  if (!encodedPayload || !suppliedSignature || extra !== undefined) return null;

  const expectedSignature = sign(encodedPayload);
  const supplied = Buffer.from(suppliedSignature);
  const expected = Buffer.from(expectedSignature);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    const result = sessionSchema.safeParse(payload);
    if (!result.success || result.data.expiresAt <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return result.data;
  } catch {
    return null;
  }
}

export function readSession(req) {
  return readSessionInfo(req)?.user ?? null;
}

export function clearSessionCookie(res) {
  res.clearCookie(authConfig.cookieName, {
    httpOnly: true,
    secure: authConfig.cookieSecure,
    sameSite: "strict",
    path: "/",
  });
}

export function requireAuth(req, res, next) {
  const user = readSession(req);
  if (!user) return res.redirect(303, "/");
  req.authenticatedUser = user;
  res.setHeader("Cache-Control", "no-store");
  return next();
}

export function requireApiAuth(req, res, next) {
  const user = readSession(req);
  if (!user) return res.status(401).json({ message: "La sesión expiró. Inicia sesión nuevamente." });
  req.authenticatedUser = user;
  res.setHeader("Cache-Control", "private, no-store");
  return next();
}
