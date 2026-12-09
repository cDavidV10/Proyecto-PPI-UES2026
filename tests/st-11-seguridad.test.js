import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

describe("ST-11 Seguridad: RBAC, SQLi/XSS, encabezados, fail-closed Redis y rate limit", () => {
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

  it("bloquea RBAC en rutas /admin y verifica cabeceras de seguridad", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    const routes = [
      ["GET", "/api/v1/admin/resumen"],
      ["GET", "/api/v1/admin/extensiones"],
      ["POST", "/api/v1/admin/extensiones"],
      ["GET", "/api/v1/admin/terminos"],
      ["POST", "/api/v1/admin/terminos"],
      ["GET", "/api/v1/admin/reportes"],
    ];

    for (const [method, url] of routes) {
      const res = await ana.request(url, { method });
      assert.equal(res.status, 403, `${method} ${url} debe devolver 403 para estudiante`);
      assert.match(res.headers.get("cache-control") || "", /no-store/i);
      assert.match(res.headers.get("content-type") || "", /application\/json/i);
    }
  });

  it("resiste payloads de inyección SQL y XSS manteniendo tablas íntegras", async () => {
    const c = cluster.client(0);

    // SQLi en campo email (rechazado por esquema Zod 422) y en password con email válido (401)
    const sqliEmail = await c.login("' OR '1'='1", "' OR 1=1 --");
    assert.equal(sqliEmail.status, 422);

    const sqliPass = await c.login("ana.estudiante@example.test", "' OR 1=1 --");
    assert.equal(sqliPass.status, 401);

    await c.login("ana.estudiante@example.test", "Prueba123!");
    // SQLi en búsqueda y directorio
    const sqliSearch = await c.request(
      `/api/v1/mensajes/buscar?ambito=general&q=${encodeURIComponent("'; DROP TABLE usuarios; --")}`
    );
    assert.equal(sqliSearch.status, 200);
    assert.equal(sqliSearch.data.items.length, 0);

    // Verificar tabla usuarios intacta
    const countUsers = await cluster.dbPool.query("SELECT COUNT(*)::int AS total FROM public.usuarios");
    assert.equal(countUsers.rows[0].total, 8);

    // XSS devuelto estrictamente como JSON seguro (application/json + no-store)
    const xssPayload = "<script>alert(1)</script><img src=x onerror=alert(2)>";
    const sendXss = await c.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: {
        to: ["luis.estudiante@example.test"],
        subject: "Prueba XSS",
        body: xssPayload,
      },
    });
    assert.equal(sendXss.status, 201);

    const luis = cluster.client(1);
    await luis.login("luis.estudiante@example.test", "Prueba123!");
    const detail = await luis.request(`/api/v1/mensajes/entrada/${sendXss.data.id_mensaje}`);
    assert.equal(detail.status, 200);
    assert.match(detail.headers.get("content-type") || "", /application\/json/);
    assert.match(detail.headers.get("cache-control") || "", /no-store/i);
    assert.equal(detail.data.cuerpo, xssPayload);
  });

  it("actúa fail-closed (503) cuando Redis cae y aplica rate limiting (429 Retry-After) en login", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    // Detener el almacén de sesiones Redis -> debe devolver 503 y NUNCA permitir bypass
    await cluster.respServer.stop();
    try {
      const duringOutageSession = await ana.request("/api/v1/auth/session");
      assert.equal(duringOutageSession.status, 503);

      const duringOutageInbox = await ana.request("/api/v1/mensajes/entrada");
      assert.equal(duringOutageInbox.status, 503);
    } finally {
      await cluster.respServer.start(cluster.redisPort);
    }

    // Dar un breve respiro de reconexión al cliente Redis y probar rate limiting de login
    await new Promise((r) => setTimeout(r, 800));

    const attacker = cluster.client(1);
    let saw429 = false;
    let retryAfter = "";
    for (let i = 0; i < 15; i += 1) {
      const attempt = await attacker.login("ana.estudiante@example.test", `BadPass-${i}`);
      if (attempt.status === 429) {
        saw429 = true;
        retryAfter = attempt.headers.get("retry-after") || "";
        break;
      }
    }
    assert.equal(saw429, true, "Debe activar rate limit 429 tras intentos repetidos de login");
    assert.ok(Number(retryAfter) > 0, "Debe incluir cabecera Retry-After");
  });

  it("ejecuta el servicio con rol PostgreSQL de mínimo privilegio (sin DDL, TRUNCATE ni borrado de auditoría)", async () => {
    const roleInfo = await cluster.appPool.query(
      `SELECT current_user AS usr, rolsuper, rolcreatedb, rolcreaterole
         FROM pg_roles
        WHERE rolname = current_user`,
    );
    assert.equal(roleInfo.rowCount, 1);
    assert.equal(roleInfo.rows[0].rolsuper, false);
    assert.equal(roleInfo.rows[0].rolcreatedb, false);
    assert.equal(roleInfo.rows[0].rolcreaterole, false);

    await assert.rejects(
      () => cluster.appPool.query("CREATE TABLE public.__tmp_ddl_forbidden (id int)"),
      (err) => err?.code === "42501",
    );
    await assert.rejects(
      () => cluster.appPool.query("TRUNCATE public.mensajes"),
      (err) => err?.code === "42501",
    );
    await assert.rejects(
      () => cluster.appPool.query("DELETE FROM public.registros_auditoria WHERE 1 = 0"),
      (err) => err?.code === "42501",
    );
    await assert.rejects(
      () => cluster.appPool.query("UPDATE public.registros_auditoria SET detalle = 'tamper' WHERE 1 = 0"),
      (err) => err?.code === "42501",
    );
  });
});
