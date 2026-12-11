import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  mapIdpRolesToLocalRole,
  normalizeIdpApiBaseUrl,
  normalizeIdpUser,
  verifyIdpAccessToken,
} from "../server/idp.js";
import { TEST_API_KEY, startTestCluster } from "./helpers/harness.js";

function signRs256Jwt(payload, privateKeyPem, kid = "campus-2026-test") {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid }), "utf8").toString("base64url");
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  signer.end();
  const sig = signer.sign(privateKeyPem, "base64url");
  return `${header}.${body}.${sig}`;
}

async function startMockIdpServer({ apiKey, privateKeyPem, audience = "campus-api" }) {
  let users = [];
  let forceDown = false;
  let forceUpStatus = 200;
  let lastIssuer = "";

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && reqUrl.pathname === "/up") {
      res.writeHead(forceDown ? 503 : forceUpStatus, { "Content-Type": "text/plain" });
      res.end(forceDown ? "down" : "ok");
      return;
    }

    if (forceDown) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error_code: "ERR_IDP_CAIDO", mensaje: "IdP en mantenimiento" }));
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/v1/auth/login") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        const email = String(body.correo ?? "").trim().toLowerCase();
        const password = String(body.password ?? "");
        const match = users.find((u) => u.correo.toLowerCase() === email && u.password === password);
        if (!match) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error_code: "ERR_CREDENCIALES_INVALIDAS", mensaje: "Correo o contraseña incorrectos." }));
          return;
        }
        if (match.estado !== "ACTIVO") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error_code: "ERR_CUENTA_NO_ACTIVA", mensaje: "Tu cuenta no está activa." }));
          return;
        }
        const now = Math.floor(Date.now() / 1000);
        const accessToken = signRs256Jwt(
          {
            iss: lastIssuer,
            aud: audience,
            sub: match.id,
            iat: now,
            nbf: now,
            exp: now + 900,
            jti: `jti-${match.id}`,
            correo: match.correo,
            rol: match.rol,
            roles: match.roles,
          },
          privateKeyPem,
        );
        const { password: _pw, ...publicUser } = match;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: 900,
          usuario: publicUser,
        }));
      });
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/v1/auth/me") {
      const auth = String(req.headers.authorization ?? "");
      const token = auth.replace(/^bearer\s+/i, "").trim();
      const parts = token.split(".");
      if (parts.length !== 3) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error_code: "ERR_TOKEN_INVALIDO", mensaje: "Token inválido." }));
        return;
      }
      try {
        const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        const match = users.find((u) => u.id === claims.sub);
        if (!match || match.estado !== "ACTIVO") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error_code: "ERR_TOKEN_INVALIDO", mensaje: "Sesión revocada." }));
          return;
        }
        const { password: _pw, ...publicUser } = match;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ usuario: publicUser }));
      } catch {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error_code: "ERR_TOKEN_INVALIDO" }));
      }
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/v1/integraciones/usuarios") {
      if (req.headers["x-api-key"] !== apiKey) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error_code: "ERR_CREDENCIAL", mensaje: "Llave inválida." }));
        return;
      }

      const buscar = String(reqUrl.searchParams.get("buscar") ?? "").trim().toLowerCase();
      const estado = String(reqUrl.searchParams.get("estado") ?? "").trim().toUpperCase();
      const idsRaw = String(reqUrl.searchParams.get("ids") ?? "").trim();
      const ids = idsRaw ? idsRaw.split(",").map((s) => s.trim().toLowerCase()) : [];
      const page = Math.max(1, Number.parseInt(reqUrl.searchParams.get("page") ?? "1", 10));
      const perPage = Math.max(1, Math.min(100, Number.parseInt(reqUrl.searchParams.get("per_page") ?? "50", 10)));

      let filtered = users.map(({ password: _pw, ...u }) => u);
      if (estado) filtered = filtered.filter((u) => u.estado === estado);
      if (ids.length > 0) filtered = filtered.filter((u) => ids.includes(u.id.toLowerCase()));
      if (buscar) {
        filtered = filtered.filter((u) =>
          u.correo.toLowerCase().includes(buscar)
          || u.codigo.toLowerCase().includes(buscar)
          || `${u.nombres} ${u.apellidos}`.toLowerCase().includes(buscar),
        );
      }

      const total = filtered.length;
      const lastPage = Math.max(1, Math.ceil(total / perPage));
      const slice = filtered.slice((page - 1) * perPage, page * perPage);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        data: slice,
        meta: { page, per_page: perPage, total, last_page: lastPage },
      }));
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  lastIssuer = `http://127.0.0.1:${port}`;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    apiBase: `http://127.0.0.1:${port}/api/v1`,
    setUsers(list) {
      users = list;
    },
    setDown(down) {
      forceDown = down;
    },
    async stop() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe("ST-16 Integración con Proveedor de Identidad Campus (Grupo 01)", () => {
  const idpApiKey = "idp_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  let tmpDir;
  let pubKeyPath;
  let mockIdp;
  let cluster;

  const baseIdpUsers = () => [
    {
      id: "11111111-1111-4111-8111-111111111111",
      codigo: "G07-ADM1",
      correo: "roberto.admin@ues.edu.sv",
      nombres: "Roberto",
      apellidos: "Martínez",
      estado: "ACTIVO",
      rol: "DOCENTE",
      roles: ["DOCENTE", "G07_ADMIN_MENSAJERIA"],
      unidad_id: null,
      password: "IdpPassword123!",
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      codigo: "IDP-ADM9",
      correo: "soporte.idp@ues.edu.sv",
      nombres: "Admin",
      apellidos: "SoloIdp",
      estado: "ACTIVO",
      rol: "ADMIN",
      roles: ["ADMIN"],
      unidad_id: null,
      password: "IdpPassword123!",
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      codigo: "EST-2026099",
      correo: "lucia.nueva@ues.edu.sv",
      nombres: "Lucía",
      apellidos: "Membreno",
      estado: "ACTIVO",
      rol: "ESTUDIANTE",
      roles: ["ESTUDIANTE"],
      unidad_id: null,
      password: "IdpPassword123!",
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      codigo: "CAR-2026100",
      correo: "carlos.bib@ues.edu.sv",
      nombres: "Carlos",
      apellidos: "Rivas",
      estado: "ACTIVO",
      rol: "ESTUDIANTE",
      roles: ["ESTUDIANTE"],
      unidad_id: null,
      password: "IdpPassword123!",
    },
    {
      id: "55555555-5555-4555-8555-555555555555",
      codigo: "PEND-001",
      correo: "pendiente@ues.edu.sv",
      nombres: "Usuario",
      apellidos: "Pendiente",
      estado: "PENDIENTE",
      rol: "ESTUDIANTE",
      roles: ["ESTUDIANTE"],
      unidad_id: null,
      password: "IdpPassword123!",
    },
  ];

  before(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "ues-idp-test-"));
    pubKeyPath = path.join(tmpDir, "idp_public.pem");
    writeFileSync(pubKeyPath, keys.publicKey, "utf8");

    mockIdp = await startMockIdpServer({ apiKey: idpApiKey, privateKeyPem: keys.privateKey });
    cluster = await startTestCluster({
      nodeCount: 2,
      extraEnv: {
        AUTH_MODE: "HYBRID",
        IDP_BASE_URL: mockIdp.baseUrl,
        IDP_API_KEY: idpApiKey,
        IDP_PUBLIC_KEY_PATH: pubKeyPath,
        IDP_ISSUER: mockIdp.baseUrl,
        IDP_AUDIENCE: "campus-api",
        IDP_TIMEOUT_MS: "1500",
        IDP_DIRECTORY_SYNC: "true",
      },
    });
  });

  after(async () => {
    await cluster?.stop();
    await mockIdp?.stop();
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    mockIdp.setDown(false);
    mockIdp.setUsers(baseIdpUsers());
    await cluster.restore();
  });

  it("mapea roles de campus-idp-catalogos (evitando escalar ADMIN del IdP) y normaliza URLs y perfiles", async () => {
    assert.equal(normalizeIdpApiBaseUrl("http://10.77.1.10:8010/"), "http://10.77.1.10:8010/api/v1");
    assert.equal(normalizeIdpApiBaseUrl("https://idp.ues.edu.sv/api/v1/"), "https://idp.ues.edu.sv/api/v1");

    assert.equal(mapIdpRolesToLocalRole(["DOCENTE", "G07_ADMIN_MENSAJERIA"]), "ADMINISTRADOR");
    assert.equal(mapIdpRolesToLocalRole(["ADMIN"]), "EMPLEADO");
    assert.equal(mapIdpRolesToLocalRole(["DOCENTE"]), "DOCENTE");
    assert.equal(mapIdpRolesToLocalRole(["VICEDECANO"]), "EMPLEADO");
    assert.equal(mapIdpRolesToLocalRole(["G04_BIBLIOTECARIO"]), "EMPLEADO");
    assert.equal(mapIdpRolesToLocalRole(["EGRESADO"]), "ESTUDIANTE");

    const normalized = normalizeIdpUser({
      id: "11111111-1111-4111-8111-111111111111",
      codigo: "est-100",
      correo: "Test@UES.EDU.SV",
      nombres: "Ana",
      apellidos: "Solis",
      estado: "ACTIVO",
      roles: ["ESTUDIANTE"],
    });
    assert.equal(normalized.externalId, "EST-100");
    assert.equal(normalized.email, "test@ues.edu.sv");
    assert.equal(normalized.name, "Ana Solis");
    assert.equal(normalized.role, "ESTUDIANTE");

    // Verificación JWT offline con public.pem cuando AUTH_MODE no depende de API_URL
    const prevBase = process.env.IDP_BASE_URL;
    const prevKey = process.env.IDP_PUBLIC_KEY_PATH;
    const prevIss = process.env.IDP_ISSUER;
    const prevAud = process.env.IDP_AUDIENCE;
    try {
      process.env.IDP_BASE_URL = "";
      process.env.IDP_PUBLIC_KEY_PATH = pubKeyPath;
      process.env.IDP_ISSUER = mockIdp.baseUrl;
      process.env.IDP_AUDIENCE = "campus-api";
      const now = Math.floor(Date.now() / 1000);
      const jwt = signRs256Jwt(
        {
          iss: mockIdp.baseUrl,
          aud: "campus-api",
          sub: "33333333-3333-4333-8333-333333333333",
          correo: "lucia.nueva@ues.edu.sv",
          name: "Lucía Membreno",
          roles: ["ESTUDIANTE"],
          iat: now,
          exp: now + 300,
        },
        keys.privateKey,
      );
      const offlineUser = await verifyIdpAccessToken(jwt);
      assert.equal(offlineUser.idpId, "33333333-3333-4333-8333-333333333333");
      assert.equal(offlineUser.email, "lucia.nueva@ues.edu.sv");
    } finally {
      process.env.IDP_BASE_URL = prevBase;
      process.env.IDP_PUBLIC_KEY_PATH = prevKey;
      process.env.IDP_ISSUER = prevIss;
      process.env.IDP_AUDIENCE = prevAud;
    }
  });

  it("autentica cuentas del IdP, aprovisiona buzones/roles y maneja cuentas locales y caída 503", async () => {
    const anon = cluster.client(0);
    const cfgRes = await anon.request("/api/v1/auth/config");
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.authMode, "HYBRID");
    assert.equal(cfgRes.data.idpHabilitado, true);
    assert.equal(cfgRes.data.directorioConfigurado, true);
    assert.equal("apiKey" in cfgRes.data, false);

    // 1. Login exitoso con G07_ADMIN_MENSAJERIA desde IdP -> crea usuario ADMINISTRADOR + buzones
    const g07Admin = cluster.client(0);
    const adminLogin = await g07Admin.login("roberto.admin@ues.edu.sv", "IdpPassword123!");
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.role, "ADMINISTRADOR");

    // Sesión funciona en nodo 2 y accede a /admin/config (servicios.idp = "up")
    const node2Admin = cluster.client(1);
    node2Admin.setCookieHeader(g07Admin.getCookieHeader());
    const adminCfg = await node2Admin.request("/api/v1/admin/config");
    assert.equal(adminCfg.status, 200);
    assert.equal(adminCfg.data.servicios.idp, "up");
    assert.equal(adminCfg.data.idp.idpHabilitado, true);

    // 2. ADMIN exclusivo del IdP (sin G07_ADMIN_MENSAJERIA) NO recibe rol ADMINISTRADOR en Mensajería
    const idpOnlyAdmin = cluster.client(0);
    const nonAdminLogin = await idpOnlyAdmin.login("soporte.idp@ues.edu.sv", "IdpPassword123!");
    assert.equal(nonAdminLogin.status, 200);
    assert.equal(nonAdminLogin.data.user.role, "EMPLEADO");
    assert.equal((await idpOnlyAdmin.request("/api/v1/admin/config")).status, 403);

    // 3. Cuenta PENDIENTE del IdP rechaza con 403
    const pendingRes = await cluster.client(0).login("pendiente@ues.edu.sv", "IdpPassword123!");
    assert.equal(pendingRes.status, 403);
    assert.equal(pendingRes.data.codigo, "ACCESO_DENEGADO");

    // 4. Cuenta local semilla (ana) sigue funcionando en modo HYBRID
    const ana = cluster.client(0);
    assert.equal((await ana.login("ana.estudiante@example.test", "Prueba123!")).status, 200);

    // 5. Intercambio de Bearer token emitido por IdP (POST /api/v1/auth/idp/token)
    const tokenRes = await cluster.client(0).login("lucia.nueva@ues.edu.sv", "IdpPassword123!");
    assert.equal(tokenRes.status, 200);
    const idpDirectLogin = await fetch(`${mockIdp.apiBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ correo: "lucia.nueva@ues.edu.sv", password: "IdpPassword123!" }),
    }).then((r) => r.json());
    const exchangeClient = cluster.client(1);
    const exchange = await exchangeClient.request("/api/v1/auth/idp/token", {
      method: "POST",
      headers: { Authorization: `Bearer ${idpDirectLogin.access_token}` },
    });
    assert.equal(exchange.status, 200);
    assert.equal(exchange.data.user.email, "lucia.nueva@ues.edu.sv");
    assert.equal((await exchangeClient.request("/api/v1/auth/session")).status, 200);

    // 6. Caída del IdP: cuenta IdP falla cerrado con 503, cuenta local híbrida sigue entrando
    mockIdp.setDown(true);
    const healthDown = await anon.request("/api/v1/health");
    assert.equal(healthDown.status, 200);
    assert.equal(healthDown.data.services.idp, "down");

    const idpUserOutage = await cluster.client(0).login("roberto.admin@ues.edu.sv", "IdpPassword123!");
    assert.equal(idpUserOutage.status, 503);
    assert.equal(idpUserOutage.data.codigo, "IDP_NO_DISPONIBLE");

    const localDuringOutage = await cluster.client(0).login("ana.estudiante@example.test", "Prueba123!");
    assert.equal(localDuringOutage.status, 200);
  });

  it("sincroniza directorio del IdP bajo demanda, en notificaciones Biblioteca y /correo-institucional", async () => {
    // 1. Destinatarios bajo demanda trae usuario del IdP aún no logueado (lucia.nueva@ues.edu.sv)
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");
    const searchRes = await ana.request("/api/v1/mensajes/destinatarios?q=lucia");
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.data.items.some((u) => u.correo_institucional === "lucia.nueva@ues.edu.sv"));

    // 2. Biblioteca notifica por código CAR-2026100 a un estudiante que aún solo existe en IdP -> auto-sincroniza y entrega
    const bibRes = await cluster.client(0).request("/api/v1/integracion/notificaciones", {
      method: "POST",
      headers: { "X-API-Key": TEST_API_KEY },
      body: {
        origen: "BIBLIOTECA",
        clave_idempotencia: "idp-bib-auto-01",
        asunto: "Confirmación de reserva",
        cuerpo: "Tu reserva fue registrada correctamente.",
        destinatario: "CAR-2026100",
      },
    });
    assert.equal(bibRes.status, 201);

    // El usuario nuevo inicia sesión y ya tiene el mensaje de Biblioteca en su buzón de entrada
    const carlos = cluster.client(1);
    assert.equal((await carlos.login("carlos.bib@ues.edu.sv", "IdpPassword123!")).status, 200);
    const carlosInbox = await carlos.request("/api/v1/mensajes/entrada");
    assert.equal(carlosInbox.status, 200);
    assert.ok(carlosInbox.data.items.some((m) => m.asunto === "Confirmación de reserva"));

    // 3. Compatibilidad CorreoInstitucionalAdapter del IdP ({ para, asunto, html, texto })
    const idpMailRes = await cluster.client(0).request("/api/v1/integracion/correo-institucional", {
      method: "POST",
      headers: { "X-API-Key": TEST_API_KEY },
      body: {
        para: "33333333-3333-4333-8333-333333333333",
        asunto: "Recuperación de contraseña",
        html: "<p>Hola <strong>Lucía</strong>,<br>Usa tu enlace institucional.</p>",
        texto: "",
      },
    });
    assert.equal(idpMailRes.status, 201);

    // 4. Sincronización administrativa + actualización de correo/baja conservando mismo id_usuario vía idp_id
    const admin = cluster.client(0);
    await admin.login("diego.admin@example.test", "AdminPrueba123!");
    assert.equal((await ana.request("/api/v1/admin/idp/sincronizar", { method: "POST" })).status, 403);

    const updatedUsers = baseIdpUsers();
    updatedUsers[2].correo = "lucia.actualizada@ues.edu.sv";
    updatedUsers[3].estado = "INACTIVO";
    mockIdp.setUsers(updatedUsers);

    const syncRes = await admin.request("/api/v1/admin/idp/sincronizar", { method: "POST", body: {} });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.data.ok, true);
    assert.ok(syncRes.data.totalSynced >= 5);

    const dbCheck = await cluster.dbPool.query(
      `SELECT idp_id::text AS idp_id, correo_institucional, activo
         FROM public.usuarios
        WHERE idp_id IN ('33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444')
        ORDER BY idp_id`,
    );
    assert.equal(dbCheck.rows[0].correo_institucional, "lucia.actualizada@ues.edu.sv");
    assert.equal(dbCheck.rows[0].activo, true);
    assert.equal(dbCheck.rows[1].activo, false);
  });
});

describe("ST-16 Modo estricto AUTH_MODE=IDP vs AUTH_MODE=LOCAL", () => {
  const keys = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  it("en modo IDP rechaza cuentas solo locales y bloquea /idp/token en modo LOCAL", async () => {
    const mockIdp = await startMockIdpServer({
      apiKey: "idp_strict_key",
      privateKeyPem: keys.privateKey,
    });
    mockIdp.setUsers([
      {
        id: "66666666-6666-4666-8666-666666666666",
        codigo: "DOC-010",
        correo: "docente.campus@ues.edu.sv",
        nombres: "Marco",
        apellidos: "Pérez",
        estado: "ACTIVO",
        rol: "DOCENTE",
        roles: ["DOCENTE"],
        unidad_id: null,
        password: "IdpPassword123!",
      },
    ]);

    const strictCluster = await startTestCluster({
      nodeCount: 1,
      extraEnv: {
        AUTH_MODE: "IDP",
        IDP_BASE_URL: mockIdp.baseUrl,
        IDP_API_KEY: "idp_strict_key",
        IDP_TIMEOUT_MS: "1500",
        IDP_DIRECTORY_SYNC: "false",
      },
    });
    try {
      await strictCluster.restore();
      const c = strictCluster.client(0);

      // Cuenta exclusivamente local no puede autenticarse en modo IDP
      const localAttempt = await c.login("ana.estudiante@example.test", "Prueba123!");
      assert.equal(localAttempt.status, 401);

      // Cuenta del IdP sí entra como DOCENTE
      const idpAttempt = await c.login("docente.campus@ues.edu.sv", "IdpPassword123!");
      assert.equal(idpAttempt.status, 200);
      assert.equal(idpAttempt.data.user.role, "DOCENTE");

      // Si el IdP cae, modo IDP rechaza todo con 503
      mockIdp.setDown(true);
      const downAttempt = await strictCluster.client(0).login("ana.estudiante@example.test", "Prueba123!");
      assert.equal(downAttempt.status, 503);
      assert.equal(downAttempt.data.codigo, "IDP_NO_DISPONIBLE");
    } finally {
      await strictCluster.stop();
      await mockIdp.stop();
    }

    const localCluster = await startTestCluster({
      nodeCount: 1,
      extraEnv: { AUTH_MODE: "LOCAL" },
    });
    try {
      await localCluster.restore();
      const tokenRejected = await localCluster.client(0).request("/api/v1/auth/idp/token", {
        method: "POST",
        body: { access_token: "token-cualquiera-mayor-a-veinte-caracteres" },
      });
      assert.equal(tokenRejected.status, 403);
      assert.equal(tokenRejected.data.codigo, "IDP_NO_HABILITADO");
    } finally {
      await localCluster.stop();
    }
  });
});
