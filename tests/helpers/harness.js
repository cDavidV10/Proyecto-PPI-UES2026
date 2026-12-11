import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { applyMinimalPrivilegeAppUser } from "../../db/setup-app-user.js";
import { restoreSeed } from "../../db/seed.js";
import { TestRespServer } from "./resp-server.js";

const HELPERS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(HELPERS_DIR, "..", "..");
export const TEST_API_KEY = "test-external-api-key-ues-2026";
export const TEST_AUTH_SECRET = "test-auth-secret-ues-2026-32-chars-min";
export const TEST_DB_NAME = process.env.TEST_DB_NAME || "mensajeriabd_test";
export const SESSION_COOKIE_NAME = "ues_mensajeria_session";

let schemaInitialized = false;

export function loadEnvFile(filePath = path.join(PROJECT_ROOT, ".env")) {
  const parsed = {};
  if (!fs.existsSync(filePath)) return parsed;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

export function getTestDbConfig() {
  const envFile = loadEnvFile();
  const pick = (k, fallback = "") => process.env[k] || envFile[k] || fallback;
  const sslMode = pick("DB_SSLMODE", "disable").toLowerCase();
  const ssl = sslMode === "require" || sslMode === "verify-full"
    ? { rejectUnauthorized: false }
    : false;
  const appUser = pick("DB_USER", "postgres");
  const appPassword = pick("DB_PASS", "") || pick("DB_PASSWORD", "");
  const migrationUser = pick("DB_MIGRATION_USER", appUser);
  const migrationPassword = pick("DB_MIGRATION_PASS", appPassword);

  return {
    host: pick("DB_HOST", "127.0.0.1"),
    port: Number.parseInt(pick("DB_PORT", "5432"), 10),
    user: appUser,
    password: appPassword,
    migrationUser,
    migrationPassword,
    database: TEST_DB_NAME,
    ssl,
    sslMode,
  };
}

export async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function ensureTestDatabase(dbConfig) {
  if (!/_(test|dev)$/i.test(dbConfig.database)) {
    throw new Error(`TEST_DB_NAME debe terminar en _test o _dev (recibido: ${dbConfig.database}).`);
  }

  const adminPool = new pg.Pool({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.migrationUser,
    password: dbConfig.migrationPassword,
    ssl: dbConfig.ssl,
    database: "postgres",
  });

  try {
    const res = await adminPool.query(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      [dbConfig.database]
    );
    if (res.rowCount === 0) {
      await adminPool.query(`CREATE DATABASE "${dbConfig.database}"`);
    }
  } finally {
    await adminPool.end();
  }

  const testPool = new pg.Pool({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.migrationUser,
    password: dbConfig.migrationPassword,
    ssl: dbConfig.ssl,
    database: dbConfig.database,
  });

  if (!schemaInitialized) {
    const schemaSql = fs.readFileSync(path.join(PROJECT_ROOT, "db", "schema.sql"), "utf8");
    await testPool.query(schemaSql);
    if (dbConfig.user && dbConfig.user !== dbConfig.migrationUser) {
      await applyMinimalPrivilegeAppUser(testPool, {
        appUser: dbConfig.user,
        appPassword: dbConfig.password,
        migrationUser: dbConfig.migrationUser,
      });
    }
    schemaInitialized = true;
  }

  const appPool = new pg.Pool({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.user,
    password: dbConfig.password,
    ssl: dbConfig.ssl,
    database: dbConfig.database,
  });

  return { testPool, appPool };
}

async function waitForHealth(baseUrl, childProcess, logs, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (childProcess.exitCode !== null) {
      throw new Error(
        `Nodo salió prematuramente con código ${childProcess.exitCode}.\nLogs:\n${logs.join("")}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // Aún iniciando
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timeout esperando ${baseUrl}/api/v1/health.\nLogs:\n${logs.join("")}`);
}

/**
 * Cliente HTTP ligero con soporte por usuario de cookies (ues_mensajeria_session) o Bearer.
 */
export function createClient(baseUrl) {
  let cookieHeader = "";
  let bearerToken = "";
  let lastSetCookies = [];

  function extractCookie(setCookieHeaders) {
    for (const raw of setCookieHeaders) {
      const pair = raw.split(";")[0];
      if (!pair) continue;
      const eqPos = pair.indexOf("=");
      if (eqPos <= 0) continue;
      const name = pair.slice(0, eqPos).trim();
      const value = pair.slice(eqPos + 1).trim();
      if (name === SESSION_COOKIE_NAME) {
        cookieHeader = value ? `${name}=${value}` : "";
      }
    }
  }

  async function request(reqPath, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (cookieHeader && !("Cookie" in headers) && !("Authorization" in headers)) {
      headers.Cookie = cookieHeader;
    } else if (bearerToken && !("Authorization" in headers) && !("Cookie" in headers)) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }

    let body = options.body;
    if (body && typeof body === "object" && !(body instanceof FormData) && !Buffer.isBuffer(body)) {
      if (!headers["Content-Type"]) headers["Content-Type"] = "application/json";
      body = JSON.stringify(body);
    }

    const response = await fetch(`${baseUrl}${reqPath}`, {
      method: options.method || "GET",
      headers,
      body,
      redirect: options.redirect || "manual",
    });

    const setCookies = response.headers.getSetCookie ? response.headers.getSetCookie() : [];
    lastSetCookies = setCookies;
    if (options.captureCookie !== false && setCookies.length > 0) {
      extractCookie(setCookies);
    }

    const contentType = response.headers.get("content-type") || "";
    let data = null;
    let buffer = null;
    if (contentType.includes("application/json")) {
      data = await response.json().catch(() => null);
    } else if (options.binary) {
      buffer = Buffer.from(await response.arrayBuffer());
    } else {
      data = await response.text();
    }

    return {
      status: response.status,
      headers: response.headers,
      setCookies,
      data,
      buffer,
    };
  }

  return {
    baseUrl,
    getCookieHeader: () => cookieHeader,
    getCookieToken: () => {
      if (!cookieHeader) return "";
      const idx = cookieHeader.indexOf("=");
      return idx >= 0 ? cookieHeader.slice(idx + 1) : "";
    },
    getLastSetCookies: () => lastSetCookies,
    setCookieHeader: (value) => { cookieHeader = value; },
    setBearerToken: (token) => { bearerToken = token; },
    clearAuth: () => {
      cookieHeader = "";
      bearerToken = "";
    },
    request,
    async login(email, password) {
      return request("/api/v1/auth/login", {
        method: "POST",
        body: { email, password },
      });
    },
    async logout() {
      return request("/api/v1/auth/logout", { method: "POST" });
    },
  };
}

/**
 * Levanta Redis compartido de prueba + 2 nodos reales Node/Express conectados
 * a `mensajeriabd_test`.
 */
export async function startTestCluster(options = {}) {
  const { nodeCount = 2, extraEnv = {} } = options;
  const dbConfig = getTestDbConfig();
  const { testPool: dbPool, appPool } = await ensureTestDatabase(dbConfig);
  const respServer = new TestRespServer();
  const redisPort = await respServer.start(0);
  const tempAttachmentsDir = fs.mkdtempSync(path.join(os.tmpdir(), "ues-msg-test-"));

  const nodes = [];

  for (let i = 1; i <= nodeCount; i += 1) {
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const logs = [];
    const child = spawn(
      process.execPath,
      [path.join(PROJECT_ROOT, "server", "index.js")],
      {
        cwd: PROJECT_ROOT,
        env: {
          ...process.env,
          NODE_ENV: "test",
          APP_ENTORNO: "test",
          PORT: String(port),
          APP_PORT: String(port),
          NODE_NAME: `test-node-${i}`,
          DB_HOST: dbConfig.host,
          DB_PORT: String(dbConfig.port),
          DB_NAME: dbConfig.database,
          DB_USER: dbConfig.user,
          DB_PASS: dbConfig.password,
          DB_SSLMODE: dbConfig.sslMode,
          AUTH_SESSION_SECRET: TEST_AUTH_SECRET,
          AUTH_COOKIE_SECURE: "false",
          AUTH_SESSION_DURATION_SECONDS: "3600",
          EXTERNAL_API_KEY: TEST_API_KEY,
          CORS_ORIGINS: "",
          REDIS_ENABLED: "true",
          REDIS_URL: `redis://127.0.0.1:${redisPort}`,
          REDIS_HOST: "127.0.0.1",
          REDIS_PORT: String(redisPort),
          REDIS_PASSWORD: "",
          AV_MODO: "INHABILITADO",
          AV_API_URL: "",
          AV_API_TOKEN: "",
          AV_TIMEOUT_MS: "2000",
          AV_MAX_REINTENTOS: "2",
<<<<<<< HEAD
          AUTH_MODE: "LOCAL",
          IDP_BASE_URL: "",
          IDP_API_KEY: "",
          IDP_PUBLIC_KEY_PATH: "",
          IDP_ISSUER: "",
          IDP_AUDIENCE: "campus-api",
          IDP_CA_CERT_PATH: "",
          IDP_TIMEOUT_MS: "1500",
          IDP_DIRECTORY_SYNC: "false",
          IDP_SYNC_INTERVAL_MS: "300000",
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
          ATTACHMENTS_DIR: tempAttachmentsDir,
          ...extraEnv,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    child.stdout.on("data", (chunk) => logs.push(chunk.toString("utf8")));
    child.stderr.on("data", (chunk) => logs.push(chunk.toString("utf8")));

    nodes.push({ id: `test-node-${i}`, port, baseUrl, child, logs });
  }

  try {
    await Promise.all(nodes.map((n) => waitForHealth(n.baseUrl, n.child, n.logs)));
  } catch (error) {
    await stopNodes(nodes);
    await respServer.stop();
    await appPool.end();
    await dbPool.end();
    fs.rmSync(tempAttachmentsDir, { recursive: true, force: true });
    throw error;
  }

  return {
    dbPool,
    appPool,
    respServer,
    redisPort,
    nodes,
    node1: nodes[0],
    node2: nodes[1] ?? nodes[0],
    client: (nodeIndex = 0) => createClient(nodes[nodeIndex].baseUrl),
    async restore(clearRedis = true) {
      if (clearRedis) respServer.clearAllData();
      return restoreSeed(dbPool, { allowTruncate: true });
    },
    async stop() {
      await stopNodes(nodes);
      await respServer.stop();
      await appPool.end();
      await dbPool.end();
      fs.rmSync(tempAttachmentsDir, { recursive: true, force: true });
    },
  };
}

async function stopNodes(nodes) {
  await Promise.all(
    nodes.map(
      (n) =>
        new Promise((resolve) => {
          if (n.child.exitCode !== null) return resolve();
          const timer = setTimeout(() => {
            n.child.kill("SIGKILL");
            resolve();
          }, 3000);
          n.child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
          n.child.kill("SIGTERM");
        })
    )
  );
}
