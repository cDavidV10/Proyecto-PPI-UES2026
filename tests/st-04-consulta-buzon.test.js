import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

describe("ST-04 Consulta de bandejas, lectura, descarga de anexos y eliminación lógica", () => {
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

  it("valida 401 y límites de paginación en entrada/salida", async () => {
    const anon = cluster.client(0);
    assert.equal((await anon.request("/api/v1/mensajes/entrada")).status, 401);
    assert.equal((await anon.request("/api/v1/mensajes/salida")).status, 401);

    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    assert.equal((await ana.request("/api/v1/mensajes/entrada?page=0")).status, 422);
    assert.equal((await ana.request("/api/v1/mensajes/entrada?pageSize=0")).status, 422);
    assert.equal((await ana.request("/api/v1/mensajes/entrada?pageSize=101")).status, 422);
  });

  it("permite leer detalle, marcar leído, descargar anexo íntegro y aplicar eliminación lógica por usuario", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    const inbox = await ana.request("/api/v1/mensajes/entrada");
    assert.equal(inbox.status, 200);
    assert.equal(inbox.data.items.length, 1);
    assert.equal(inbox.data.items[0].id_mensaje, "2");
    assert.equal(inbox.data.items[0].estado_lectura, "NO_LEIDO");

    // Detalle del mensaje 2
    const detail = await ana.request("/api/v1/mensajes/entrada/2");
    assert.equal(detail.status, 200);
    assert.equal(detail.data.asunto, "Entrega de avance");
    assert.equal(detail.data.adjuntos.length, 1);

    // Marcar leído
    const readRes = await ana.request("/api/v1/mensajes/entrada/2/leer", { method: "POST" });
    assert.equal(readRes.status, 200);

    const dbRead = await cluster.dbPool.query(
      `SELECT e.estado_lectura, e.fecha_lectura
       FROM public.entregas_mensaje e
       JOIN public.buzones b ON b.id_buzon = e.id_buzon
       WHERE e.id_mensaje = 2 AND b.id_usuario = 1 AND b.tipo_buzon = 'ENTRADA'`
    );
    assert.equal(dbRead.rows[0].estado_lectura, "LEIDO");
    assert.ok(dbRead.rows[0].fecha_lectura !== null);

    // Descargar anexo 1 y verificar SHA-256
    const download = await ana.request("/api/v1/mensajes/entrada/2/anexos/1", { binary: true });
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition") || "", /guia-avance\.txt/);
    const expectedHash = crypto
      .createHash("sha256")
      .update(Buffer.from("Contenido de prueba para anexo semilla UES.", "utf8"))
      .digest("hex");
    const actualHash = crypto.createHash("sha256").update(download.buffer).digest("hex");
    assert.equal(actualHash, expectedHash);

    // IDOR: Luis (usuario 2) no participa en mensaje 2 -> 404
    const luis = cluster.client(1);
    await luis.login("luis.estudiante@example.test", "Prueba123!");
    assert.equal((await luis.request("/api/v1/mensajes/entrada/2")).status, 404);
    assert.equal((await luis.request("/api/v1/mensajes/entrada/2/anexos/1")).status, 404);

    // Eliminación lógica en bandeja de Ana NO borra copia en Salida de Marta (usuario 3)
    const delRes = await ana.request("/api/v1/mensajes/entrada/2", { method: "DELETE" });
    assert.equal(delRes.status, 204);
    assert.equal((await ana.request("/api/v1/mensajes/entrada/2")).status, 404);

    const marta = cluster.client(1);
    await marta.login("marta.docente@example.test", "Prueba123!");
    const martaOut = await marta.request("/api/v1/mensajes/salida");
    assert.equal(martaOut.status, 200);
    assert.ok(martaOut.data.items.some((m) => String(m.id_mensaje) === "2"));
  });
});
