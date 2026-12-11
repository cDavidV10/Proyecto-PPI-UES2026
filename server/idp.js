import { createVerify } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { appConfig, idpConfig } from "./config.js";
import { getRedisClient } from "./redis.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PUBLIC_KEY_CACHE = new Map();
const CA_CERT_CACHE = new Map();

export class IdpCredentialsError extends Error {
  constructor(message = "El correo o la contraseña no son correctos.") {
    super(message);
    this.name = "IdpCredentialsError";
    this.status = 401;
    this.codigo = "CREDENCIALES_INVALIDAS";
  }
}

export class IdpAccountInactiveError extends Error {
  constructor(message = "La cuenta está deshabilitada o pendiente de activación.") {
    super(message);
    this.name = "IdpAccountInactiveError";
    this.status = 403;
    this.codigo = "ACCESO_DENEGADO";
  }
}

export class IdpUnavailableError extends Error {
  constructor(message = "El proveedor de identidad institucional no está disponible en este momento.") {
    super(message);
    this.name = "IdpUnavailableError";
    this.status = 503;
    this.codigo = "IDP_NO_DISPONIBLE";
  }
}

export function isUuid(value) {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

function parseBooleanFlag(rawValue, fallback = true) {
  if (rawValue === undefined || String(rawValue).trim() === "") return fallback;
  return String(rawValue).trim().toLowerCase() !== "false";
}

function parseBoundedSetting(rawValue, fallback, min, max) {
  if (rawValue === undefined || String(rawValue).trim() === "") return fallback;
  const parsed = Number.parseInt(String(rawValue).trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function normalizeIdpApiBaseUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return "";

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "";
  }
  if (!["http:", "https:"].includes(parsed.protocol)) return "";

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const apiPath = cleanPath.toLowerCase().endsWith("/api/v1")
    ? cleanPath
    : cleanPath
      ? `${cleanPath}/api/v1`
      : "/api/v1";

  return `${parsed.origin}${apiPath}`;
}

export function getIdpSettings() {
  const rawMode = String(process.env.AUTH_MODE ?? idpConfig.rawAuthMode ?? "LOCAL").trim().toUpperCase();
  const authMode = ["LOCAL", "HYBRID", "IDP"].includes(rawMode) ? rawMode : "INVALIDO";
  // Si no se define una URL API independiente, reutiliza el origen HTTPS del issuer OIDC de Campus.
  const rawBaseUrl = process.env.IDP_BASE_URL?.trim() || process.env.IDP_ISSUER?.trim() || process.env.OIDC_ISSUER?.trim() || idpConfig.baseUrl;
  const apiBase = normalizeIdpApiBaseUrl(rawBaseUrl);
  const origin = apiBase ? new URL(apiBase).origin : "";
  const apiKey = String(process.env.IDP_API_KEY ?? idpConfig.apiKey ?? "").trim();
  const publicKeyPath = String(process.env.IDP_PUBLIC_KEY_PATH ?? idpConfig.publicKeyPath ?? "").trim();
  const issuer = String(process.env.IDP_ISSUER?.trim() || process.env.OIDC_ISSUER?.trim() || idpConfig.issuer || origin).trim().replace(/\/+$/, "");
  const audience = String(process.env.IDP_AUDIENCE ?? idpConfig.audience ?? "campus-api").trim() || "campus-api";
  const caCertPath = String(process.env.IDP_CA_CERT_PATH ?? idpConfig.caCertPath ?? "").trim();
  const timeoutMs = parseBoundedSetting(process.env.IDP_TIMEOUT_MS, idpConfig.timeoutMs, 200, 30000);
  const directorySync = parseBooleanFlag(process.env.IDP_DIRECTORY_SYNC, idpConfig.directorySync);
  const syncIntervalMs = parseBoundedSetting(
    process.env.IDP_SYNC_INTERVAL_MS,
    idpConfig.syncIntervalMs,
    10000,
    3600000,
  );

  return {
    authMode,
    rawBaseUrl: String(rawBaseUrl ?? "").trim(),
    apiBase,
    origin,
    apiKey,
    publicKeyPath,
    issuer,
    audience,
    caCertPath,
    timeoutMs,
    directorySync,
    syncIntervalMs,
  };
}

export function getIdpPublicInfo() {
  const settings = getIdpSettings();
  return {
    authMode: settings.authMode,
    idpHabilitado: settings.authMode !== "LOCAL" && Boolean(settings.apiBase),
    endpointOrigen: settings.origin || null,
    directorioConfigurado: Boolean(settings.apiBase && settings.apiKey),
    sincronizacionActiva: settings.directorySync && Boolean(settings.apiBase && settings.apiKey),
    llavePublicaConfigurada: Boolean(settings.publicKeyPath),
    timeoutMs: settings.timeoutMs,
  };
}

function readCachedFile(cache, filePath) {
  if (!filePath) return null;
  if (cache.has(filePath)) return cache.get(filePath);
  const content = readFileSync(filePath, "utf8");
  cache.set(filePath, content);
  return content;
}

function getCaCertificate(settings) {
  if (!settings.caCertPath) return undefined;
  try {
    return readCachedFile(CA_CERT_CACHE, settings.caCertPath);
  } catch {
    throw new IdpUnavailableError("No se pudo leer el certificado CA configurado para el proveedor de identidad.");
  }
}

function getPublicKeyPem(settings) {
  if (!settings.publicKeyPath) return null;
  try {
    return readCachedFile(PUBLIC_KEY_CACHE, settings.publicKeyPath);
  } catch {
    throw new IdpUnavailableError("No se pudo leer la llave pública del proveedor de identidad.");
  }
}

function idpHttpRequest(targetUrl, { method = "GET", headers = {}, body = null, timeoutMs = 5000, ca = undefined } = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      reject(new IdpUnavailableError("La URL del proveedor de identidad no es válida."));
      return;
    }

    const transport = parsed.protocol === "https:" ? https : http;
    const reqHeaders = {
      Accept: "application/json",
      ...headers,
    };

    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(JSON.stringify(body), "utf8");
      if (!reqHeaders["Content-Type"]) reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = String(payload.length);
    }

    const req = transport.request(
      parsed,
      {
        method,
        headers: reqHeaders,
        timeout: timeoutMs,
        ...(parsed.protocol === "https:" && ca ? { ca } : {}),
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const rawBody = Buffer.concat(chunks).toString("utf8");
          let data = null;
          if (rawBody) {
            try {
              data = JSON.parse(rawBody);
            } catch {
              data = null;
            }
          }
          resolve({
            ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
            status: res.statusCode || 0,
            headers: res.headers,
            data,
            rawBody,
          });
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new IdpUnavailableError("El proveedor de identidad tardó demasiado en responder."));
    });
    req.on("error", (err) => {
      if (err instanceof IdpUnavailableError) {
        reject(err);
      } else {
        reject(new IdpUnavailableError());
      }
    });
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Traduce la lista `roles` del IdP Campus a los 4 roles soportados por Mensajería UES.
 * `ADMIN` pertenece exclusivamente al IdP; el administrador de Mensajería es `G07_ADMIN_MENSAJERIA`.
 */
export function mapIdpRolesToLocalRole(rolesInput, fallbackRole = null) {
  const candidates = [];
  if (Array.isArray(rolesInput)) {
    for (const item of rolesInput) {
      if (typeof item === "string" && item.trim()) candidates.push(item.trim().toUpperCase());
    }
  }
  if (typeof fallbackRole === "string" && fallbackRole.trim()) {
    candidates.push(fallbackRole.trim().toUpperCase());
  }

  const roleSet = new Set(candidates);
  if (roleSet.has("G07_ADMIN_MENSAJERIA")) return "ADMINISTRADOR";
  if (roleSet.has("DOCENTE")) return "DOCENTE";

  const employeeRoles = new Set([
    "EMPLEADO",
    "VICEDECANO",
    "DIRECTOR_ESCUELA",
    "JEFE_DEPARTAMENTO",
    "ADMIN",
  ]);
  for (const role of roleSet) {
    if (employeeRoles.has(role) || /^G\d{2}_/.test(role)) {
      return "EMPLEADO";
    }
  }

  if (roleSet.has("ESTUDIANTE") || roleSet.has("EGRESADO")) {
    return "ESTUDIANTE";
  }

  return "ESTUDIANTE";
}

export function normalizeIdpUser(raw) {
  if (!raw || typeof raw !== "object") return null;

  const idpIdRaw = String(raw.id ?? raw.sub ?? "").trim();
  const idpId = isUuid(idpIdRaw) ? idpIdRaw.toLowerCase() : null;
  const email = String(raw.correo ?? raw.email ?? "").trim().toLowerCase();
  if (!idpId || !email) return null;

  const codigoRaw = String(raw.codigo ?? raw.preferred_username ?? "").trim();
  const externalId = (codigoRaw ? codigoRaw.toUpperCase() : idpId).slice(0, 150);

  const composedName = [raw.nombres ?? raw.given_name, raw.apellidos ?? raw.family_name]
    .filter((part) => typeof part === "string" && part.trim())
    .map((part) => part.trim())
    .join(" ");
  const fullName = String(raw.nombre_completo ?? raw.name ?? composedName ?? externalId)
    .trim()
    .slice(0, 200) || externalId;

  const estado = String(raw.estado ?? (raw.activo === false ? "INACTIVO" : "ACTIVO")).trim().toUpperCase();
  const active = estado === "ACTIVO";
  const role = mapIdpRolesToLocalRole(raw.roles, raw.rol);

  return {
    idpId,
    externalId,
    email,
    name: fullName,
    estado,
    active,
    role,
    roles: Array.isArray(raw.roles)
      ? raw.roles.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim())
      : (typeof raw.rol === "string" && raw.rol.trim() ? [raw.rol.trim()] : []),
    carnet: codigoRaw || null,
  };
}

export async function authenticateWithIdp(email, password) {
  const settings = getIdpSettings();
  if (!settings.apiBase) {
    throw new IdpUnavailableError("Falta IDP_BASE_URL en la configuración.");
  }

  if (new URL(settings.apiBase).protocol !== "https:") {
    throw new IdpUnavailableError("La validaciÃ³n de credenciales de Campus requiere una conexiÃ³n HTTPS.");
  }

  const ca = getCaCertificate(settings);
  const response = await idpHttpRequest(`${settings.apiBase}/auth/login`, {
    method: "POST",
    body: {
      correo: String(email ?? "").trim().toLowerCase(),
      password,
    },
    timeoutMs: settings.timeoutMs,
    ca,
  });

  if (response.status === 401) {
    const errorCode = String(response.data?.error_code ?? "").toUpperCase();
    if (errorCode === "ERR_CUENTA_NO_ACTIVA") {
      throw new IdpAccountInactiveError(response.data?.mensaje || "Tu cuenta no está activa.");
    }
    throw new IdpCredentialsError("El correo o la contraseña no son correctos.");
  }

  if (response.status === 422) {
    throw new IdpCredentialsError("El correo o la contraseña no son correctos.");
  }

  if (response.status === 429 || response.status >= 500 || !response.ok) {
    throw new IdpUnavailableError();
  }

  const normalized = normalizeIdpUser(response.data?.usuario);
  if (!normalized) {
    throw new IdpUnavailableError("El proveedor de identidad devolvió un perfil incompleto.");
  }

  return {
    accessToken: typeof response.data?.access_token === "string" ? response.data.access_token : "",
    user: normalized,
  };
}

function verifyIdpJwtOffline(token, settings) {
  const publicKeyPem = getPublicKeyPem(settings);
  if (!publicKeyPem) return null;

  const parts = String(token ?? "").split(".");
  if (parts.length !== 3) throw new IdpCredentialsError("Token del IdP inválido.");
  const [encodedHeader, encodedPayload, encodedSig] = parts;

  let header;
  let claims;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    throw new IdpCredentialsError("Token del IdP malformado.");
  }

  if (header?.alg !== "RS256") {
    throw new IdpCredentialsError("Algoritmo de token del IdP no permitido.");
  }

  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${encodedHeader}.${encodedPayload}`);
  verifier.end();
  const signatureOk = verifier.verify(publicKeyPem, encodedSig, "base64url");
  if (!signatureOk) {
    throw new IdpCredentialsError("Firma del token del IdP inválida.");
  }

  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(claims?.exp) || claims.exp <= now - 5) {
    throw new IdpCredentialsError("El token del IdP ha expirado.");
  }
  if (claims?.nbf !== undefined && claims.nbf > now + 5) {
    throw new IdpCredentialsError("El token del IdP aún no es válido.");
  }
  if (settings.issuer && claims?.iss !== settings.issuer) {
    throw new IdpCredentialsError("Emisor del token del IdP no válido.");
  }
  if (settings.audience && claims?.aud !== settings.audience) {
    throw new IdpCredentialsError("Audiencia del token del IdP no válida.");
  }

  const user = normalizeIdpUser(claims);
  if (!user) {
    throw new IdpUnavailableError("Los claims del token IdP no contienen la identidad esperada.");
  }
  return user;
}

export async function verifyIdpAccessToken(accessToken) {
  const token = String(accessToken ?? "").trim();
  if (!token) throw new IdpCredentialsError("Falta el token de acceso del IdP.");

  const settings = getIdpSettings();
  if (settings.apiBase) {
    const ca = getCaCertificate(settings);
    const response = await idpHttpRequest(`${settings.apiBase}/auth/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: settings.timeoutMs,
      ca,
    });

    if (response.status === 401 || response.status === 403) {
      throw new IdpCredentialsError("La sesión en el proveedor de identidad expiró o fue revocada.");
    }
    if (!response.ok) {
      throw new IdpUnavailableError();
    }

    const user = normalizeIdpUser(response.data?.usuario);
    if (!user) {
      throw new IdpUnavailableError("La respuesta de /auth/me del IdP no es válida.");
    }
    return user;
  }

  if (settings.publicKeyPath) {
    return verifyIdpJwtOffline(token, settings);
  }

  throw new IdpUnavailableError("No hay URL ni llave pública configurada para validar tokens del IdP.");
}

async function runUpsertInTransaction(client, normalized) {
  const byIdp = await client.query(
    `SELECT id_usuario::text AS id_usuario,
            identificador_externo,
            idp_id::text AS idp_id,
            nombre_completo,
            correo_institucional,
            rol,
            activo
       FROM public.usuarios
      WHERE idp_id = $1
      LIMIT 1
      FOR UPDATE`,
    [normalized.idpId],
  );

  let existing = byIdp.rows[0] ?? null;

  if (!existing) {
    const byMatch = await client.query(
      `SELECT id_usuario::text AS id_usuario,
              identificador_externo,
              idp_id::text AS idp_id,
              nombre_completo,
              correo_institucional,
              rol,
              activo
         FROM public.usuarios
        WHERE lower(correo_institucional) = $1
           OR identificador_externo = $2
        ORDER BY (lower(correo_institucional) = $1) DESC, id_usuario ASC
        LIMIT 1
        FOR UPDATE`,
      [normalized.email, normalized.externalId],
    );
    existing = byMatch.rows[0] ?? null;
    if (process.env.OIDC_ISSUER && existing?.idp_id && existing.idp_id !== normalized.idpId) throw new Error("Conflicto de identidad institucional");
  }

  let row;
  let created = false;
  if (existing) {
    const updated = await client.query(
      `UPDATE public.usuarios
          SET idp_id = $1,
              identificador_externo = $2,
              nombre_completo = $3,
              correo_institucional = $4,
              rol = $5,
              activo = $6
        WHERE id_usuario = $7
        RETURNING id_usuario::text AS id_usuario,
                  idp_id::text AS idp_id,
                  identificador_externo,
                  nombre_completo,
                  correo_institucional,
                  rol,
                  activo`,
      [
        normalized.idpId,
        normalized.externalId,
        normalized.name,
        normalized.email,
        normalized.role,
        normalized.active,
        existing.id_usuario,
      ],
    );
    row = updated.rows[0];
  } else {
    const inserted = await client.query(
      `INSERT INTO public.usuarios (
         idp_id, identificador_externo, nombre_completo, correo_institucional, rol, password, activo
       ) VALUES ($1, $2, $3, $4, $5, NULL, $6)
       RETURNING id_usuario::text AS id_usuario,
                 idp_id::text AS idp_id,
                 identificador_externo,
                 nombre_completo,
                 correo_institucional,
                 rol,
                 activo`,
      [
        normalized.idpId,
        normalized.externalId,
        normalized.name,
        normalized.email,
        normalized.role,
        normalized.active,
      ],
    );
    row = inserted.rows[0];
    created = true;
  }

  await client.query(
    `INSERT INTO public.buzones (id_usuario, tipo_buzon)
     VALUES ($1, 'ENTRADA'), ($1, 'SALIDA')
     ON CONFLICT (id_usuario, tipo_buzon) DO NOTHING`,
    [row.id_usuario],
  );

  return {
    id: row.id_usuario,
    idpId: row.idp_id,
    externalId: row.identificador_externo,
    name: row.nombre_completo,
    email: row.correo_institucional,
    role: row.rol,
    active: row.activo,
    created,
  };
}

export async function upsertIdpUser(pool, rawIdpUser) {
  const normalized = normalizeIdpUser(rawIdpUser) ?? rawIdpUser;
  if (!normalized?.idpId || !normalized?.email) {
    throw new Error("El usuario del IdP requiere id (UUID) y correo válidos.");
  }

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const user = await runUpsertInTransaction(client, normalized);
      await client.query("COMMIT");
      return user;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (error?.code === "23505" && attempt === 1) {
        continue;
      }
      throw error;
    } finally {
      client.release();
    }
  }
  throw new Error("No se pudo sincronizar el usuario del IdP.");
}

export async function markLocalUserInactiveByEmail(pool, email) {
  const normalizedEmail = String(email ?? "").trim().toLowerCase();
  if (!normalizedEmail) return;
  await pool.query(
    `UPDATE public.usuarios
        SET activo = FALSE
      WHERE lower(correo_institucional) = $1 AND activo = TRUE`,
    [normalizedEmail],
  ).catch(() => {});
}

async function fetchIdpDirectoryPage({ buscar = "", estado = "", rol = "", ids = [], page = 1, perPage = 100 } = {}) {
  const settings = getIdpSettings();
  if (!settings.apiBase || !settings.apiKey) {
    throw new IdpUnavailableError("El directorio del IdP no está configurado (requiere IDP_BASE_URL e IDP_API_KEY).");
  }

  const url = new URL(`${settings.apiBase}/integraciones/usuarios`);
  url.searchParams.set("page", String(page));
  url.searchParams.set("per_page", String(Math.min(100, Math.max(1, perPage))));
  if (buscar) url.searchParams.set("buscar", String(buscar).slice(0, 100));
  if (estado) url.searchParams.set("estado", String(estado).toUpperCase());
  if (rol) url.searchParams.set("rol", String(rol));
  if (Array.isArray(ids) && ids.length > 0) {
    url.searchParams.set("ids", ids.slice(0, 100).join(","));
  }

  const ca = getCaCertificate(settings);
  const response = await idpHttpRequest(url.toString(), {
    method: "GET",
    headers: { "X-API-Key": settings.apiKey },
    timeoutMs: settings.timeoutMs,
    ca,
  });

  if (response.status === 401 || response.status === 403) {
    throw new IdpUnavailableError("La llave de integración (IDP_API_KEY) fue rechazada por el proveedor de identidad.");
  }
  if (!response.ok || !response.data || !Array.isArray(response.data.data)) {
    throw new IdpUnavailableError();
  }

  return response.data;
}

export async function syncIdpDirectoryAll(pool, { estado = "", maxPages = 50 } = {}) {
  let page = 1;
  let lastPage = 1;
  let totalSynced = 0;
  let created = 0;
  let updated = 0;
  let skipped = 0;

  while (page <= lastPage && page <= maxPages) {
    const payload = await fetchIdpDirectoryPage({ estado, page, perPage: 100 });
    lastPage = Math.max(1, Number(payload.meta?.last_page ?? 1));

    for (const rawUser of payload.data) {
      const normalized = normalizeIdpUser(rawUser);
      if (!normalized) {
        skipped += 1;
        continue;
      }
      const res = await upsertIdpUser(pool, normalized);
      totalSynced += 1;
      if (res.created) created += 1;
      else updated += 1;
    }

    page += 1;
  }

  return {
    totalSynced,
    created,
    updated,
    skipped,
    pages: Math.min(lastPage, maxPages),
    truncated: lastPage > maxPages,
  };
}

export async function syncIdpDirectoryForQuery(pool, query) {
  const settings = getIdpSettings();
  if (!settings.apiBase || !settings.apiKey || !settings.directorySync) return 0;

  const trimmed = String(query ?? "").trim();
  if (trimmed.length < 2) return 0;

  try {
    const payload = await fetchIdpDirectoryPage({
      buscar: trimmed.slice(0, 100),
      estado: "ACTIVO",
      page: 1,
      perPage: 20,
    });
    let synced = 0;
    for (const rawUser of payload.data) {
      const normalized = normalizeIdpUser(rawUser);
      if (!normalized) continue;
      await upsertIdpUser(pool, normalized);
      synced += 1;
    }
    return synced;
  } catch {
    // Política de degradación limpia recomendada por IdP: seguir operando con la BD local si el IdP no responde.
    return 0;
  }
}

export async function syncIdpDirectoryForTargets(pool, rawTargets) {
  const settings = getIdpSettings();
  if (!settings.apiBase || !settings.apiKey || !settings.directorySync) return 0;

  const targets = [...new Set((rawTargets ?? []).map((t) => String(t ?? "").trim()).filter(Boolean))];
  if (targets.length === 0) return 0;

  const uuidTargets = targets.filter((t) => isUuid(t));
  const searchTargets = targets.filter((t) => !isUuid(t) && !/^[1-9]\d{0,18}$/.test(t)).slice(0, 10);

  let synced = 0;
  try {
    if (uuidTargets.length > 0) {
      const payload = await fetchIdpDirectoryPage({
        ids: uuidTargets.slice(0, 100),
        page: 1,
        perPage: 100,
      });
      for (const rawUser of payload.data) {
        const normalized = normalizeIdpUser(rawUser);
        if (!normalized) continue;
        await upsertIdpUser(pool, normalized);
        synced += 1;
      }
    }

    for (const term of searchTargets) {
      const payload = await fetchIdpDirectoryPage({
        buscar: term.slice(0, 100),
        estado: "ACTIVO",
        page: 1,
        perPage: 25,
      });
      for (const rawUser of payload.data) {
        const normalized = normalizeIdpUser(rawUser);
        if (!normalized) continue;
        await upsertIdpUser(pool, normalized);
        synced += 1;
      }
    }
  } catch {
    return synced;
  }

  return synced;
}

export async function checkIdpHealth(timeoutMs = 1500) {
  const settings = getIdpSettings();
  if (settings.authMode === "LOCAL" && !settings.apiBase) return "disabled";
  if (settings.authMode === "INVALIDO" || !settings.origin) return "down";

  try {
    const ca = getCaCertificate(settings);
    const response = await idpHttpRequest(`${settings.origin}/up`, {
      method: "GET",
      timeoutMs,
      ca,
    });
    return response.status >= 200 && response.status < 500 ? "up" : "down";
  } catch {
    return "down";
  }
}

export function startIdpDirectorySyncScheduler(pool) {
  const settings = getIdpSettings();
  if (!settings.directorySync || !settings.apiBase || !settings.apiKey) {
    return { stop() {} };
  }

  let timer = null;
  let stopped = false;

  const runSyncWithLock = async () => {
    if (stopped) return;
    const redis = getRedisClient();
    const lockTtlSeconds = Math.max(15, Math.floor(settings.syncIntervalMs / 1000) - 5);
    if (redis) {
      try {
        const claimed = await redis.set("idp:directory:sync:lock", appConfig.nodeName, {
          EX: lockTtlSeconds,
          NX: true,
        });
        if (claimed !== "OK") return;
      } catch {
        // Si Redis no está listo momentáneamente, evitar tormenta de consultas entre nodos.
        return;
      }
    }

    try {
      const summary = await syncIdpDirectoryAll(pool);
      console.log(
        `Sincronización IdP completada (${appConfig.nodeName}): ${summary.totalSynced} usuario(s) (${summary.created} nuevo(s), ${summary.updated} actualizado(s)).`,
      );
    } catch (error) {
      console.warn(`Sincronización IdP omitida (${appConfig.nodeName}):`, error.message);
    }
  };

  const initialTimer = setTimeout(() => {
    void runSyncWithLock();
  }, 5000);
  initialTimer.unref?.();

  timer = setInterval(() => {
    void runSyncWithLock();
  }, settings.syncIntervalMs);
  timer.unref?.();

  return {
    stop() {
      stopped = true;
      clearTimeout(initialTimer);
      clearInterval(timer);
    },
  };
}
