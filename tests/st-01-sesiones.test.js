import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { SESSION_COOKIE_NAME, TEST_AUTH_SECRET, startTestCluster } from "./helpers/harness.js";

function signTestSession(payload, secret = TEST_AUTH_SECRET) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

describe("ST-01 Autenticación, sesiones distribuidas Redis y RBAC", () => {
  let cluster;

  before(async () => {
    cluster = await startTestCluster({ nodeCount: 2 });
  });

  after(async () => {
    await cluster.stop();
  });

  beforeEach(async () => {
    await cluster.restore();
  });

  it("inicia sesión con bcrypt, oculta la contraseña y comparte sesión entre nodo 1 y nodo 2", async () => {
    const c1 = cluster.client(0);
    const login = await c1.login("ana.estudiante@example.test", "Prueba123!");
    assert.equal(login.status, 200);
    assert.equal(login.data.user.email, "ana.estudiante@example.test");
    assert.equal(login.data.user.role, "ESTUDIANTE");
    assert.equal("password" in login.data.user, false);

    const cookieLine = login.setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`)) || "";
    assert.match(cookieLine, /HttpOnly/i);
    assert.match(cookieLine, /SameSite=Strict/i);

    const token = c1.getCookieToken();
    assert.ok(token.includes("."));

    // Misma sesión vía Cookie en nodo 2
    const c2Cookie = cluster.client(1);
    c2Cookie.setCookieHeader(c1.getCookieHeader());
    const sess2 = await c2Cookie.request("/api/v1/auth/session");
    assert.equal(sess2.status, 200);
    assert.equal(sess2.data.user.id, "1");

    // Misma sesión vía Bearer en nodo 2 y perfil sin password
    const c2Bearer = cluster.client(1);
    c2Bearer.setBearerToken(token);
    const perfil = await c2Bearer.request("/api/v1/auth/perfil");
    assert.equal(perfil.status, 200);
    assert.equal(perfil.data.user.correo_institucional, "ana.estudiante@example.test");
    assert.equal("password" in perfil.data.user, false);
  });

  it("rechaza credenciales inválidas (401) y cuentas inactivas (403)", async () => {
    const c1 = cluster.client(0);

    const badPass = await c1.login("ana.estudiante@example.test", "ClaveIncorrecta!");
    assert.equal(badPass.status, 401);

    const unknownUser = await c1.login("noexiste@example.test", "Prueba123!");
    assert.equal(unknownUser.status, 401);

    const inactive = await c1.login("inactivo@example.test", "Prueba123!");
    assert.equal(inactive.status, 403);
  });

  it("rechaza con 401 peticiones sin token, con token manipulado o con token expirado", async () => {
    const anon = cluster.client(0);
    assert.equal((await anon.request("/api/v1/auth/session")).status, 401);
    assert.equal((await anon.request("/api/v1/mensajes/entrada")).status, 401);
    assert.equal((await anon.request("/api/v1/admin/resumen")).status, 401);

    // Token manipulado (alterar firma o payload)
    const login = await anon.login("ana.estudiante@example.test", "Prueba123!");
    assert.equal(login.status, 200);
    const token = anon.getCookieToken();
    const [payloadB64, sigB64] = token.split(".");
    const tamperedSig = `${payloadB64}.${sigB64.slice(0, -1)}${sigB64.endsWith("a") ? "b" : "a"}`;

    const cTampered = cluster.client(1);
    cTampered.setBearerToken(tamperedSig);
    const resTampered = await cTampered.request("/api/v1/auth/session");
    assert.equal(resTampered.status, 401);

    // Token expirado firmado válidamente
    const expiredToken = signTestSession({
      jti: "00000000-0000-4000-8000-000000000001",
      user: {
        id: "1",
        name: "Ana Pérez",
        email: "ana.estudiante@example.test",
        role: "ESTUDIANTE",
      },
      expiresAt: Math.floor(Date.now() / 1000) - 30,
    });
    const cExpired = cluster.client(0);
    cExpired.setBearerToken(expiredToken);
    const resExpired = await cExpired.request("/api/v1/auth/session");
    assert.equal(resExpired.status, 401);
  });

  it("revoca la sesión en Redis al cerrar en nodo 1 y bloquea reutilización en nodo 2", async () => {
    const c1 = cluster.client(0);
    await c1.login("luis.estudiante@example.test", "Prueba123!");
    const cookieBefore = c1.getCookieHeader();
    const tokenBefore = c1.getCookieToken();

    const logoutRes = await c1.logout();
    assert.equal(logoutRes.status, 200);

    const c2Cookie = cluster.client(1);
    c2Cookie.setCookieHeader(cookieBefore);
    const reuseCookie = await c2Cookie.request("/api/v1/mensajes/entrada");
    assert.equal(reuseCookie.status, 401);
    assert.equal(reuseCookie.data.codigo, "SESION_REVOCADA");

    const c2Bearer = cluster.client(1);
    c2Bearer.setBearerToken(tokenBefore);
    const reuseBearer = await c2Bearer.request("/api/v1/auth/session");
    assert.equal(reuseBearer.status, 401);
  });

  it("devuelve 403 y audita cuando un usuario no administrador accede a /admin", async () => {
    const c1 = cluster.client(0);
    await c1.login("ana.estudiante@example.test", "Prueba123!");

    const adminRes = await c1.request("/api/v1/admin/resumen");
    assert.equal(adminRes.status, 403);

    const audit = await cluster.dbPool.query(
      `SELECT tipo_evento, resultado
       FROM public.registros_auditoria
       WHERE id_usuario = 1 AND tipo_evento = 'ADMIN_ACCESO_DENEGADO'
       ORDER BY id_registro DESC LIMIT 1`
    );
    assert.equal(audit.rowCount, 1);
    assert.equal(audit.rows[0].resultado, "DENEGADO");
  });
});
