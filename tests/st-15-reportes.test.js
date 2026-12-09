import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

function formatYmd(date) {
  return date.toISOString().slice(0, 10);
}

describe("ST-15 Reportes administrativos y consistencia con BD", () => {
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

  it("protege reportes con 401/403 y valida rango de fechas invertido (422)", async () => {
    const anon = cluster.client(0);
    assert.equal((await anon.request("/api/v1/admin/reportes")).status, 401);

    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");
    assert.equal((await ana.request("/api/v1/admin/reportes")).status, 403);

    const admin = cluster.client(1);
    await admin.login("diego.admin@example.test", "AdminPrueba123!");

    const inverted = await admin.request("/api/v1/admin/reportes?desde=2026-12-20&hasta=2026-12-01");
    assert.equal(inverted.status, 422);

    const invalidFmt = await admin.request("/api/v1/admin/reportes?desde=no-es-fecha&hasta=2026-12-01");
    assert.equal(invalidFmt.status, 422);
  });

  it("refleja exactamente el conteo de mensajes enviados y resumen operativo en BD", async () => {
    const admin = cluster.client(0);
    await admin.login("diego.admin@example.test", "AdminPrueba123!");

    // Enviar 1 mensaje adicional y provocar 1 rechazo de extensión para medir incremento
    const ana = cluster.client(1);
    await ana.login("ana.estudiante@example.test", "Prueba123!");
    assert.equal(
      (
        await ana.request("/api/v1/mensajes/enviar", {
          method: "POST",
          body: { to: ["luis.estudiante@example.test"], subject: "Reporte Hoy", body: "Mensaje de control." },
        })
      ).status,
      201
    );

    const fromDate = formatYmd(new Date(Date.now() - 7 * 86400_000));
    const toDate = formatYmd(new Date(Date.now() + 86400_000));

    const summary = await admin.request("/api/v1/admin/resumen");
    assert.equal(summary.status, 200);
    assert.equal(Number(summary.data.resumen.extensiones_bloqueadas), 5);
    assert.equal(Number(summary.data.resumen.terminos_activos), 3);

    const report = await admin.request(`/api/v1/admin/reportes?desde=${fromDate}&hasta=${toDate}`);
    assert.equal(report.status, 200);

    // 2 mensajes internos semilla (Msg 1 y Msg 2; Msg 3 es notificación externa) + 1 recién enviado = 3
    assert.equal(Number(report.data.resumen.mensajes_enviados), 3);
    assert.ok(Array.isArray(report.data.actividad_diaria));
  });
});
