import { hostname } from "node:os";

function parseTrustProxy(value) {
  if (value === undefined || value.trim() === "") return 1;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  const numeric = Number(normalized);
  return Number.isNaN(numeric) ? value.trim() : numeric;
}

export const PORT = Number(process.env.APP_PORT ?? process.env.PORT ?? 3000);

export const appConfig = {
  nodeName: process.env.NODE_NAME?.trim() || hostname(),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  attachmentsDirectory: process.env.ATTACHMENTS_DIRECTORY?.trim() || "storage/attachments",
};

export const clamavConfig = {
  enabled: process.env.NODE_ENV !== "test",
  host: process.env.CLAMAV_HOST?.trim() || "127.0.0.1",
  port: Number(process.env.CLAMAV_PORT ?? 3310),
  timeoutMs: Number(process.env.CLAMAV_TIMEOUT_MS ?? 60000),
};

export const databaseConfig = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT ?? 5432),
  database: process.env.DB_NAME ?? "mensajeria_db",
  user: process.env.DB_USER ?? "app_user",
  password: process.env.DB_PASS,
  sslMode: process.env.DB_SSLMODE ?? "verify-full",
  sslRootCert: process.env.DB_SSLROOTCERT,
  max: Number(process.env.DB_POOL_MAX ?? 10),
  connectionTimeoutMillis: Number(process.env.DB_CONNECTION_TIMEOUT_MS ?? 5000),
};

export const authConfig = {
  sessionSecret: process.env.AUTH_SESSION_SECRET ?? "",
  sessionDurationSeconds: Number(process.env.AUTH_SESSION_DURATION_SECONDS ?? 28800),
  cookieName: "ues_mensajeria_session",
  cookieSecure: process.env.AUTH_COOKIE_SECURE === undefined
    ? process.env.APP_ENTORNO?.toUpperCase() !== "DESARROLLO"
    : process.env.AUTH_COOKIE_SECURE.toLowerCase() === "true",
};

const redisUrl = process.env.REDIS_URL?.trim() || "";
const redisHost = process.env.REDIS_HOST?.trim() || "";

export const redisConfig = {
  enabled: Boolean(redisUrl || redisHost),
  url: redisUrl,
  host: redisHost || "127.0.0.1",
  port: Number(process.env.REDIS_PORT ?? 6379),
  password: process.env.REDIS_PASSWORD?.trim() || "",
  db: Number(process.env.REDIS_DB ?? 0),
  eventsChannel: process.env.REDIS_EVENTS_CHANNEL?.trim() || "ues:mensajeria:eventos",
};

export const externalConfig = {
  apiKey: process.env.EXTERNAL_API_KEY?.trim() || "",
  corsOrigins: (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
};

function parseBoundedInt(rawValue, fallback, min, max) {
  if (rawValue === undefined || String(rawValue).trim() === "") return fallback;
  const parsed = Number.parseInt(String(rawValue).trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function parseAntivirusMode(value) {
  const normalized = String(value ?? "HABILITADO").trim().toUpperCase();
  if (["HABILITADO", "STUB", "INHABILITADO"].includes(normalized)) return normalized;
  return "INVALIDO";
}

<<<<<<< HEAD
function parseAuthMode(value) {
  const normalized = String(value ?? "LOCAL").trim().toUpperCase();
  if (["LOCAL", "HYBRID", "IDP"].includes(normalized)) return normalized;
  return "INVALIDO";
}

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
export const antivirusConfig = {
  modo: parseAntivirusMode(process.env.AV_MODO),
  rawModo: String(process.env.AV_MODO ?? "HABILITADO").trim() || "HABILITADO",
  apiUrl: process.env.AV_API_URL?.trim() || "http://127.0.0.1:3310/api/v1/scan",
  apiToken: process.env.AV_API_TOKEN?.trim() || "",
  timeoutMs: parseBoundedInt(process.env.AV_TIMEOUT_MS, 10000, 100, 30000),
  maxRetries: parseBoundedInt(process.env.AV_MAX_REINTENTOS, 2, 0, 5),
  clamdHost: process.env.CLAMD_HOST?.trim() || "",
  clamdPort: parseBoundedInt(process.env.CLAMD_PORT, 3310, 1, 65535),
};
<<<<<<< HEAD

export const idpConfig = {
  authMode: parseAuthMode(process.env.AUTH_MODE),
  rawAuthMode: String(process.env.AUTH_MODE ?? "LOCAL").trim() || "LOCAL",
  baseUrl: process.env.IDP_BASE_URL?.trim() || "",
  apiKey: process.env.IDP_API_KEY?.trim() || "",
  publicKeyPath: process.env.IDP_PUBLIC_KEY_PATH?.trim() || "",
  issuer: process.env.IDP_ISSUER?.trim() || "",
  audience: process.env.IDP_AUDIENCE?.trim() || "campus-api",
  caCertPath: process.env.IDP_CA_CERT_PATH?.trim() || "",
  timeoutMs: parseBoundedInt(process.env.IDP_TIMEOUT_MS, 5000, 200, 30000),
  directorySync: String(process.env.IDP_DIRECTORY_SYNC ?? "true").trim().toLowerCase() !== "false",
  syncIntervalMs: parseBoundedInt(process.env.IDP_SYNC_INTERVAL_MS, 300000, 10000, 3600000),
};
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
