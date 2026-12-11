import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

describe("ST-02 Envío de mensajes directos, destinatarios y límites", () => {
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

  it("rechaza con 401 el envío sin sesión autentificada", async () => {
    const anon = cluster.client(0);
    const res = await anon.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: ["luis.estudiante@example.test"], subject: "Hola", body: "Prueba" },
    });
    assert.equal(res.status, 401);
  });

  it("envía mensaje a múltiples destinatarios PARA y CC y verifica entregas en BD", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    const sendRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: {
        to: ["luis.estudiante@example.test", "marta.docente@example.test"],
        cc: ["elena.empleada@example.test"],
        subject: "Reunión de laboratorio",
        body: "Nos reunimos el viernes a las 10:00 AM.",
      },
    });
    assert.equal(sendRes.status, 201);
    assert.ok(sendRes.data.id_mensaje);

    const deliveries = await cluster.dbPool.query(
      `SELECT b.id_usuario, b.tipo_buzon, e.rol_participante, e.estado_lectura
       FROM public.entregas_mensaje e
       JOIN public.buzones b ON b.id_buzon = e.id_buzon
       WHERE e.id_mensaje = $1
       ORDER BY b.id_usuario`,
      [sendRes.data.id_mensaje]
    );
    assert.equal(deliveries.rowCount, 4);
    assert.deepEqual(
      deliveries.rows.map((r) => [Number(r.id_usuario), r.tipo_buzon, r.rol_participante, r.estado_lectura]),
      [
        [1, "SALIDA", "REMITENTE", "LEIDO"],
        [2, "ENTRADA", "PARA", "NO_LEIDO"],
        [3, "ENTRADA", "PARA", "NO_LEIDO"],
        [4, "ENTRADA", "CC", "NO_LEIDO"],
      ]
    );
  });

  it("valida longitudes límite de asunto (1..150) y cuerpo (1..10000) y campos vacíos", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    // Vacíos o sin destinatarios -> 422
    const emptyTo = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: [], subject: "Valido", body: "Cuerpo valido" },
    });
    assert.equal(emptyTo.status, 422);

    const blankSubject = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: ["luis.estudiante@example.test"], subject: "   ", body: "Cuerpo valido" },
    });
    assert.equal(blankSubject.status, 422);

    const blankBody = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: ["luis.estudiante@example.test"], subject: "Asunto", body: "   " },
    });
    assert.equal(blankBody.status, 422);

    // Fronteras aceptadas: asunto = 1, asunto = 150, cuerpo = 10000
    const s1 = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: ["luis.estudiante@example.test"], subject: "A", body: "B" },
    });
    assert.equal(s1.status, 201);

    const s150 = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: ["luis.estudiante@example.test"], subject: "X".repeat(150), body: "C".repeat(10000) },
    });
    assert.equal(s150.status, 201);

    // Fronteras excedidas -> 422
    const s151 = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: ["luis.estudiante@example.test"], subject: "X".repeat(151), body: "Ok" },
    });
    assert.equal(s151.status, 422);

    const b10001 = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: ["luis.estudiante@example.test"], subject: "Ok", body: "C".repeat(10001) },
    });
    assert.equal(b10001.status, 422);
  });

  it("rechaza destinatarios inexistentes o inactivos y aplica el máximo de 50 destinatarios", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    const unknown = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: ["no.existe@example.test"], subject: "Prueba", body: "Cuerpo" },
    });
    assert.equal(unknown.status, 422);

    const inactive = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: ["inactivo@example.test"], subject: "Prueba", body: "Cuerpo" },
    });
    assert.equal(inactive.status, 422);

    // Poblar dataset de prueba con 51 cuentas extra activas para probar frontera 50 vs 51
    const bulkEmails = [];
    for (let i = 1; i <= 51; i += 1) {
      const email = `lote${i}@example.test`;
      bulkEmails.push(email);
      const u = await cluster.dbPool.query(
        `INSERT INTO public.usuarios (identificador_externo, nombre_completo, correo_institucional, rol, activo)
         VALUES ($1, $2, $3, 'ESTUDIANTE', TRUE)
         RETURNING id_usuario`,
        [`LOT-${i}`, `Usuario Lote ${i}`, email]
      );
      await cluster.dbPool.query(
        `INSERT INTO public.buzones (id_usuario, tipo_buzon) VALUES ($1, 'ENTRADA'), ($1, 'SALIDA')`,
        [u.rows[0].id_usuario]
      );
    }

    const ok50 = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: bulkEmails.slice(0, 50), subject: "Envio 50", body: "Límite máximo permitido." },
    });
    assert.equal(ok50.status, 201);

    const fail51 = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { to: bulkEmails.slice(0, 51), subject: "Envio 51", body: "Excede límite máximo." },
    });
    assert.equal(fail51.status, 422);
  });
});
