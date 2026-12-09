import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { TEST_API_KEY, startTestCluster } from "./helpers/harness.js";

describe("ST-10 API externa de integración (notificaciones e idempotencia)", () => {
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

  it("rechaza con 401 credenciales ausentes/inválidas y separa tokens internos vs API Key externa", async () => {
    const anon = cluster.client(0);

    assert.equal(
      (
        await anon.request("/api/v1/integracion/notificaciones", {
          method: "POST",
          body: {
            origen_sistema_externo: "BIBLIOTECA",
            asunto: "Aviso",
            cuerpo: "Detalle",
            destinatarios: ["vr24001@ues.edu.sv"],
          },
        })
      ).status,
      401
    );

    assert.equal(
      (
        await anon.request("/api/v1/integracion/notificaciones", {
          method: "POST",
          headers: { "X-API-Key": "clave-incorrecta" },
          body: {
            origen_sistema_externo: "BIBLIOTECA",
            asunto: "Aviso",
            cuerpo: "Detalle",
            destinatarios: ["vr24001@ues.edu.sv"],
          },
        })
      ).status,
      401
    );

    // La API Key externa NO debe autorizar rutas internas de usuario
    assert.equal(
      (
        await anon.request("/api/v1/mensajes/entrada", {
          headers: { "X-API-Key": TEST_API_KEY },
        })
      ).status,
      401
    );

    // La sesión de usuario interno NO debe autorizar integración externa
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");
    assert.equal(
      (
        await ana.request("/api/v1/integracion/notificaciones", {
          method: "POST",
          body: {
            origen_sistema_externo: "BIBLIOTECA",
            asunto: "Aviso",
            cuerpo: "Detalle",
            destinatarios: ["vr24001@ues.edu.sv"],
          },
        })
      ).status,
      401
    );
  });

  it("crea notificación externa desde Biblioteca, garantiza idempotencia y valida 415/422", async () => {
    const ext = cluster.client(0);

    // Content-Type distinto a application/json -> 415
    const nonJson = await ext.request("/api/v1/integracion/notificaciones", {
      method: "POST",
      headers: { "X-API-Key": TEST_API_KEY, "Content-Type": "text/plain" },
      body: "hola",
    });
    assert.equal(nonJson.status, 415);

    // Consultar directorio de usuarios por API externa
    const searchRes = await ext.request("/api/v1/integracion/usuarios/buscar?q=VR24001", {
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
    });
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.data.items.some((u) => u.identificador_externo === "VR24001"));

    // Notificación nueva con idempotencia (probando identificador_externo)
    const payload = {
      origen: "BIBLIOTECA",
      clave_idempotencia: "bib-reserva-2026-001",
      asunto: "Confirmación de reserva exitosa",
      cuerpo: "Tu reserva del libro Algoritmos fue confirmada correctamente.",
      destinatarios: ["VR24001"],
    };
    const createRes = await ext.request("/api/v1/integracion/notificaciones", {
      method: "POST",
      headers: { "X-API-Key": TEST_API_KEY },
      body: payload,
    });
    assert.equal(createRes.status, 201);
    assert.ok(createRes.data.id_mensaje);

    // Reintento idempotente -> 200 sin duplicar mensaje en BD
    const replayRes = await ext.request("/api/v1/integracion/notificaciones", {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
      body: payload,
    });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.data.deduplicated, true);
    assert.equal(String(replayRes.data.id_mensaje), String(createRes.data.id_mensaje));

    // Reutilizar clave_idempotencia con contenido o destinatarios distintos -> 409 (EF-21)
    const conflictBodyRes = await ext.request("/api/v1/integracion/notificaciones", {
      method: "POST",
      headers: { "X-API-Key": TEST_API_KEY },
      body: {
        ...payload,
        cuerpo: "Otro contenido diferente reutilizando la misma clave.",
      },
    });
    assert.equal(conflictBodyRes.status, 409);
    assert.equal(conflictBodyRes.data.codigo, "CONFLICTO_IDEMPOTENCIA");

    const conflictRecipientRes = await ext.request("/api/v1/integracion/notificaciones", {
      method: "POST",
      headers: { "X-API-Key": TEST_API_KEY },
      body: {
        ...payload,
        destinatarios: ["PA24015"],
      },
    });
    assert.equal(conflictRecipientRes.status, 409);
    assert.equal(conflictRecipientRes.data.codigo, "CONFLICTO_IDEMPOTENCIA");

    // Destinatario inexistente o inactivo -> 422
    const badTarget = await ext.request("/api/v1/integracion/notificaciones", {
      method: "POST",
      headers: { "X-API-Key": TEST_API_KEY },
      body: {
        origen: "BIBLIOTECA",
        clave_idempotencia: "bib-invalido-001",
        asunto: "Aviso",
        cuerpo: "No debe enviarse",
        destinatarios: ["INACT-008"],
      },
    });
    assert.equal(badTarget.status, 422);

    // Límite > 50 destinatarios -> 422
    const fiftyOne = Array.from({ length: 51 }, (_, i) => `USR-${i}`);
    const overflow = await ext.request("/api/v1/integracion/notificaciones", {
      method: "POST",
      headers: { "X-API-Key": TEST_API_KEY },
      body: {
        origen: "BIBLIOTECA",
        clave_idempotencia: "bib-overflow-001",
        asunto: "Lote",
        cuerpo: "Excede límite",
        destinatarios: fiftyOne,
      },
    });
    assert.equal(overflow.status, 422);
  });
});
