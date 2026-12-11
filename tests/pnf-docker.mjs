import assert from "node:assert/strict";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import https from "node:https";
import { performance } from "node:perf_hooks";
import { createMigrationPool } from "../db/migration-pool.js";
import { hashPassword } from "../server/passwords.js";

const NGINX_HOST = process.env.PNF_TARGET_HOST || "127.0.0.1";
const NGINX_PORT = Number(process.env.NGINX_HTTPS_PORT || 9443);
const EXTERNAL_API_KEY = process.env.EXTERNAL_API_KEY || "";
const SESSION_COOKIE_NAME = "ues_mensajeria_session";
const PNF_EMAIL = "pnf.runner@example.test";
const PNF_EXTERNAL_ID = "PNF-RUNNER-01";
const PNF_IDEM_PREFIX = "pnf-docker-";

const tlsAgent = new https.Agent({
  rejectUnauthorized: false,
  keepAlive: false,
});

function summarizeLatencies(samples) {
  if (samples.length === 0) {
    return { count: 0, minMs: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const atPct = (pct) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(pct * sorted.length) - 1));
    return Number(sorted[idx].toFixed(2));
  };
  return {
    count: sorted.length,
    minMs: Number(sorted[0].toFixed(2)),
    avgMs: Number((sum / sorted.length).toFixed(2)),
    p50Ms: atPct(0.5),
    p95Ms: atPct(0.95),
    maxMs: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function httpsRequest(reqPath, { method = "GET", headers = {}, body = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let payload = null;
    const reqHeaders = { Connection: "close", ...headers };
    if (body !== null && body !== undefined) {
      payload = typeof body === "string" ? Buffer.from(body, "utf8") : Buffer.from(JSON.stringify(body), "utf8");
      if (!reqHeaders["Content-Type"]) reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = String(payload.length);
    }

    const started = performance.now();
    const req = https.request(
      {
        hostname: NGINX_HOST,
        port: NGINX_PORT,
        path: reqPath,
        method,
        headers: reqHeaders,
        agent: tlsAgent,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const durationMs = performance.now() - started;
          const rawBody = Buffer.concat(chunks).toString("utf8");
          let data = null;
          if ((res.headers["content-type"] || "").includes("application/json") && rawBody) {
            try {
              data = JSON.parse(rawBody);
            } catch {
              data = null;
            }
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            node: String(res.headers["x-app-node"] || "unknown"),
            loadBalancer: String(res.headers["x-load-balancer"] || ""),
            data,
            rawBody,
            durationMs,
          });
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Timeout after ${timeoutMs}ms on ${method} ${reqPath}`));
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function extractSessionCookie(setCookieHeader) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  for (const raw of list) {
    const first = raw.split(";")[0];
    const eq = first.indexOf("=");
    if (eq > 0 && first.slice(0, eq).trim() === SESSION_COOKIE_NAME) {
      return first.trim();
    }
  }
  return "";
}

function countBy(items, keyFn) {
  const counts = {};
  for (const item of items) {
    const k = keyFn(item);
    counts[k] = (counts[k] || 0) + 1;
  }
  return counts;
}

async function cleanupPnfArtifacts(migrationPool) {
  const runnerRes = await migrationPool.query(
    `SELECT id_usuario FROM public.usuarios WHERE correo_institucional = $1`,
    [PNF_EMAIL],
  );
  const runnerId = runnerRes.rows[0]?.id_usuario || null;

  await migrationPool.query(
    `DELETE FROM public.registros_auditoria
      WHERE detalle LIKE $1 ${runnerId ? "OR id_usuario = $2" : ""}`,
    runnerId ? [`%${PNF_IDEM_PREFIX}%`, runnerId] : [`%${PNF_IDEM_PREFIX}%`],
  );

  await migrationPool.query(
    `DELETE FROM public.mensajes
      WHERE clave_idempotencia LIKE $1 ${runnerId ? "OR id_remitente_usuario = $2" : ""}`,
    runnerId ? [`${PNF_IDEM_PREFIX}%`, runnerId] : [`${PNF_IDEM_PREFIX}%`],
  );

  if (runnerId) {
    await migrationPool.query(`DELETE FROM public.usuarios WHERE id_usuario = $1`, [runnerId]);
  }
}

async function preparePnfRunner(migrationPool) {
  await cleanupPnfArtifacts(migrationPool);

  const targetRes = await migrationPool.query(
    `SELECT id_usuario::text AS id_usuario
       FROM public.usuarios
      WHERE activo = TRUE AND correo_institucional <> $1
      ORDER BY id_usuario ASC
      LIMIT 1`,
    [PNF_EMAIL],
  );
  assert.equal(targetRes.rowCount, 1, "Se requiere al menos un usuario activo existente para pruebas PNF.");

  const pnfPassword = `${crypto.randomBytes(18).toString("hex")}Aa1!`;
  const pnfHash = await hashPassword(pnfPassword);

  const inserted = await migrationPool.query(
    `INSERT INTO public.usuarios (
       identificador_externo, nombre_completo, correo_institucional, rol, password, activo
     ) VALUES ($1, $2, $3, 'ESTUDIANTE', $4, TRUE)
     RETURNING id_usuario::text AS id_usuario`,
    [PNF_EXTERNAL_ID, "Usuario Pruebas PNF", PNF_EMAIL, pnfHash],
  );
  const runnerId = inserted.rows[0].id_usuario;

  await migrationPool.query(
    `INSERT INTO public.buzones (id_usuario, tipo_buzon) VALUES ($1, 'ENTRADA'), ($1, 'SALIDA')`,
    [runnerId],
  );

  return {
    runnerId,
    targetUserId: targetRes.rows[0].id_usuario,
    email: PNF_EMAIL,
    password: pnfPassword,
  };
}

async function loginThroughNginx(email, password) {
  const res = await httpsRequest("/api/v1/auth/login", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(res.status, 200, `Login PNF falló (${res.status}): ${res.rawBody}`);
  const cookie = extractSessionCookie(res.headers["set-cookie"]);
  assert.ok(cookie.startsWith(`${SESSION_COOKIE_NAME}=`), "Falta cookie HttpOnly de sesión");
  return { cookie, node: res.node, durationMs: Number(res.durationMs.toFixed(2)) };
}

async function waitForAllThreeNodes(timeoutMs = 35000) {
  const deadline = Date.now() + timeoutMs;
  const seen = new Set();
  while (Date.now() < deadline) {
    try {
      const res = await httpsRequest("/api/v1/health", { timeoutMs: 3000 });
      if (res.status === 200 && res.node !== "unknown") {
        seen.add(res.node);
        if (seen.has("node-1") && seen.has("node-2") && seen.has("node-3")) {
          return Array.from(seen).sort();
        }
      }
    } catch {
      // Esperar arranque del contenedor
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return Array.from(seen).sort();
}

async function run() {
  assert.ok(EXTERNAL_API_KEY, "EXTERNAL_API_KEY debe estar definida en .env.pnf.");

  const migrationPool = createMigrationPool();
  let node1Stopped = false;
  let pnfArtifactsTouched = false;

  try {
    const dbInfo = await migrationPool.query("SELECT current_database() AS db_name");
    const actualDbName = String(dbInfo.rows[0]?.db_name || "");
    assert.match(
      actualDbName,
      /_(test|dev)$/i,
      `Por seguridad, las PNF solo pueden ejecutarse en una BD terminada en _test o _dev. BD conectada: ${actualDbName}. No se modificaron datos.`
    );

    const authConfig = await httpsRequest("/api/v1/auth/config");
    assert.equal(authConfig.status, 200, `No se pudo consultar configuración de autenticación: ${authConfig.rawBody}`);
    assert.equal(authConfig.data?.authMode, "LOCAL", `El stack PNF debe usar AUTH_MODE=LOCAL; recibido: ${authConfig.data?.authMode}`);
    assert.equal(authConfig.data?.oidcEnabled, false, "El stack PNF debe tener OIDC_ISSUER vacío para no depender de Campus.");

    const nginxHealth = await httpsRequest("/nginx-health");
    assert.equal(nginxHealth.status, 200, "Nginx /nginx-health debe responder 200.");

    const initialNodes = await waitForAllThreeNodes(15000);
    assert.deepEqual(
      initialNodes,
      ["node-1", "node-2", "node-3"],
      `Se esperaban los 3 nodos activos detrás de Nginx, se observaron: ${initialNodes.join(", ")}`,
    );

    pnfArtifactsTouched = true;
    const pnfUser = await preparePnfRunner(migrationPool);
    const sessionA = await loginThroughNginx(pnfUser.email, pnfUser.password);

    // PNF-01a: 60 lecturas concurrentes de bandeja de entrada por HTTPS + Nginx
    const readStarted = performance.now();
    const readResults = await Promise.all(
      Array.from({ length: 60 }, () =>
        httpsRequest("/api/v1/mensajes/entrada?page=1&pageSize=10", {
          headers: { Cookie: sessionA.cookie },
        }),
      ),
    );
    const readWallMs = Number((performance.now() - readStarted).toFixed(2));
    const readStatuses = countBy(readResults, (r) => r.status);
    const readNodes = countBy(readResults, (r) => r.node);
    assert.equal(readStatuses[200], 60, `PNF-01a esperaba 60x200, obtuvo: ${JSON.stringify(readStatuses)}`);
    assert.ok(readNodes["node-1"] > 0 && readNodes["node-2"] > 0 && readNodes["node-3"] > 0,
      `PNF-01a no distribuyó entre los 3 nodos: ${JSON.stringify(readNodes)}`);

    // PNF-01b: 20 notificaciones externas concurrentes con la misma clave_idempotencia
    const idemKey = `${PNF_IDEM_PREFIX}${Date.now()}`;
    const notifPayload = {
      origen: "BIBLIOTECA",
      clave_idempotencia: idemKey,
      asunto: "PNF-01 Carrera de idempotencia",
      cuerpo: "Verificación de concurrencia EF-21 sobre Postgres + Nginx.",
      destinatarios: [PNF_EXTERNAL_ID],
    };
    const notifStarted = performance.now();
    const notifResults = await Promise.all(
      Array.from({ length: 20 }, () =>
        httpsRequest("/api/v1/integracion/notificaciones", {
          method: "POST",
          headers: { "X-API-Key": EXTERNAL_API_KEY },
          body: notifPayload,
        }),
      ),
    );
    const notifWallMs = Number((performance.now() - notifStarted).toFixed(2));
    const notifStatuses = countBy(notifResults, (r) => r.status);
    assert.equal(notifStatuses[201], 1, `PNF-01b esperaba 1x201, obtuvo: ${JSON.stringify(notifStatuses)}`);
    assert.equal(notifStatuses[200], 19, `PNF-01b esperaba 19x200 deduplicadas, obtuvo: ${JSON.stringify(notifStatuses)}`);
    assert.equal(
      notifResults.filter((r) => r.status === 200 && r.data?.deduplicated === true).length,
      19,
      "Todas las repeticiones 200 deben marcar deduplicated: true",
    );

    const dbMsgCount = await migrationPool.query(
      `SELECT COUNT(*)::int AS total FROM public.mensajes WHERE clave_idempotencia = $1`,
      [idemKey],
    );
    assert.equal(dbMsgCount.rows[0].total, 1, "La BD debe contener exactamente 1 fila para clave_idempotencia.");

    const conflictCheck = await httpsRequest("/api/v1/integracion/notificaciones", {
      method: "POST",
      headers: { "X-API-Key": EXTERNAL_API_KEY },
      body: { ...notifPayload, cuerpo: "Contenido distinto reutilizando la misma clave." },
    });
    assert.equal(conflictCheck.status, 409);
    assert.equal(conflictCheck.data?.codigo, "CONFLICTO_IDEMPOTENCIA");

    // PNF-01c: 15 escrituras autenticadas concurrentes del mismo contacto
    const contactStarted = performance.now();
    const contactResults = await Promise.all(
      Array.from({ length: 15 }, () =>
        httpsRequest("/api/v1/contactos", {
          method: "POST",
          headers: { Cookie: sessionA.cookie },
          body: { id_usuario: pnfUser.targetUserId, alias: "Contacto Stress PNF" },
        }),
      ),
    );
    const contactWallMs = Number((performance.now() - contactStarted).toFixed(2));
    const contactStatuses = countBy(contactResults, (r) => r.status);
    assert.equal(contactStatuses[201], 1, `PNF-01c esperaba 1x201, obtuvo: ${JSON.stringify(contactStatuses)}`);
    assert.equal(contactStatuses[409], 14, `PNF-01c esperaba 14x409, obtuvo: ${JSON.stringify(contactStatuses)}`);

    const createdContactId = contactResults.find((r) => r.status === 201)?.data?.id_contacto;
    assert.ok(createdContactId, "Faltó id_contacto en respuesta 201");
    const delContactRes = await httpsRequest(`/api/v1/contactos/${createdContactId}`, {
      method: "DELETE",
      headers: { Cookie: sessionA.cookie },
    });
    assert.equal(delContactRes.status, 204);

    // PNF-06: Revocación distribuida de sesiones en Redis vía Nginx
    const preRevoke = [];
    for (let i = 0; i < 6; i += 1) {
      preRevoke.push(await httpsRequest("/api/v1/auth/session", { headers: { Cookie: sessionA.cookie } }));
    }
    assert.equal(preRevoke.filter((r) => r.status === 200).length, 6);

    const logoutRes = await httpsRequest("/api/v1/auth/logout", {
      method: "POST",
      headers: { Cookie: sessionA.cookie },
    });
    assert.equal(logoutRes.status, 200);

    // Repetir solicitudes hasta comprobar explícitamente la revocación en cada nodo.
    // Connection: close evita reutilizar una conexión persistente del balanceador.
    const postRevoke = [];
    const revokedNodes = new Set();
    for (let i = 0; i < 60 && revokedNodes.size < 3; i += 1) {
      const result = await httpsRequest("/api/v1/auth/session", {
        headers: { Cookie: sessionA.cookie },
      });
      postRevoke.push(result);
      if (result.status === 401 && result.data?.codigo === "SESION_REVOCADA") {
        revokedNodes.add(result.node);
      }
    }
    assert.deepEqual(
      Array.from(revokedNodes).sort(),
      ["node-1", "node-2", "node-3"],
      `PNF-06 debe comprobar 401 SESION_REVOCADA en los tres nodos: ${JSON.stringify(postRevoke.map((r) => ({ s: r.status, n: r.node, c: r.data?.codigo })))}`,
    );

    // PNF-02(a): Tolerancia a fallos botando ues-mensajeria-node-1 bajo carga sin perder sesión
    const sessionB = await loginThroughNginx(pnfUser.email, pnfUser.password);
    const beforeFailover = await httpsRequest("/api/v1/auth/session", {
      headers: { Cookie: sessionB.cookie },
    });
    assert.equal(beforeFailover.status, 200);

    execFileSync("docker", ["kill", "ues-mensajeria-node-1"], { stdio: "pipe" });
    node1Stopped = true;

    const seqFailover = [];
    for (let i = 0; i < 12; i += 1) {
      const target = i % 2 === 0 ? "/api/v1/auth/session" : "/api/v1/mensajes/entrada?page=1&pageSize=10";
      seqFailover.push(await httpsRequest(target, { headers: { Cookie: sessionB.cookie } }));
    }
    const concFailover = await Promise.all(
      Array.from({ length: 15 }, () =>
        httpsRequest("/api/v1/mensajes/entrada?page=1&pageSize=10", {
          headers: { Cookie: sessionB.cookie },
        }),
      ),
    );
    const allFailover = [...seqFailover, ...concFailover];
    const failoverStatuses = countBy(allFailover, (r) => r.status);
    const failoverNodes = countBy(allFailover, (r) => r.node);
    assert.equal(
      failoverStatuses[200],
      27,
      `PNF-02(a) esperaba 27x200 sin pérdida de sesión, obtuvo: ${JSON.stringify(failoverStatuses)}`,
    );
    assert.equal(failoverNodes["node-1"] || 0, 0, "node-1 detenido no debería responder");
    assert.ok(failoverNodes["node-2"] > 0 && failoverNodes["node-3"] > 0,
      `PNF-02(a) debe balancear entre node-2 y node-3: ${JSON.stringify(failoverNodes)}`);

    const tRecoveryStart = performance.now();
    execFileSync("docker", ["start", "ues-mensajeria-node-1"], { stdio: "pipe" });
    node1Stopped = false;
    const recoveredNodes = await waitForAllThreeNodes(35000);
    const recoveryMs = Number((performance.now() - tRecoveryStart).toFixed(2));
    assert.deepEqual(recoveredNodes, ["node-1", "node-2", "node-3"], "node-1 no se reincorporó al balanceador a tiempo.");

    const report = {
      target: `https://${NGINX_HOST}:${NGINX_PORT}`,
      PNF_01: {
        concurrentReads60: {
          statuses: readStatuses,
          nodes: readNodes,
          wallMs: readWallMs,
          rps: Number(((60 / readWallMs) * 1000).toFixed(2)),
          latency: summarizeLatencies(readResults.map((r) => r.durationMs)),
        },
        concurrentNotifications20: {
          statuses: notifStatuses,
          nodes: countBy(notifResults, (r) => r.node),
          dbRowsCreated: dbMsgCount.rows[0].total,
          conflictReuseStatus: conflictCheck.status,
          conflictCode: conflictCheck.data?.codigo,
          wallMs: notifWallMs,
          latency: summarizeLatencies(notifResults.map((r) => r.durationMs)),
        },
        concurrentContacts15: {
          statuses: contactStatuses,
          nodes: countBy(contactResults, (r) => r.node),
          wallMs: contactWallMs,
          latency: summarizeLatencies(contactResults.map((r) => r.durationMs)),
        },
      },
      PNF_06: {
        preRevoke200: preRevoke.length,
        preRevokeNodes: countBy(preRevoke, (r) => r.node),
        logoutStatus: logoutRes.status,
        postRevoke401: postRevoke.filter((r) => r.status === 401 && r.data?.codigo === "SESION_REVOCADA").length,
        postRevokeNodes: countBy(postRevoke, (r) => r.node),
        allThreeNodesVerified: revokedNodes.size === 3,
      },
      PNF_02_a: {
        requestsAfterNode1Kill: allFailover.length,
        statuses: failoverStatuses,
        nodesServingTraffic: failoverNodes,
        sessionPreservedWithoutRelogin: true,
        latency: summarizeLatencies(allFailover.map((r) => r.durationMs)),
        node1RecoveryMs: recoveryMs,
        recoveredNodes,
      },
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (node1Stopped) {
      try {
        execFileSync("docker", ["start", "ues-mensajeria-node-1"], { stdio: "pipe" });
      } catch {
        // Mejor esfuerzo de recuperación
      }
    }
    if (pnfArtifactsTouched) {
      await cleanupPnfArtifacts(migrationPool).catch(() => {});
    }
    await migrationPool.end().catch(() => {});
  }
}

run().catch((error) => {
  console.error("Error en pruebas PNF Docker:", error);
  process.exit(1);
});
