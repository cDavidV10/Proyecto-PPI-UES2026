import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

describe("ST-03 Envío a grupos de contactos, CC y deduplicación", () => {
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

  it("expande grupos en PARA/CC y prioriza PARA cuando un usuario aparece en ambos", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    // Grupo 1 (Equipo PPI): Luis(2), Marta(3)
    // Grupo 2 (Docencia): Marta(3), Elena(4)
    const sendRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: {
        toGroups: ["1"],
        ccGroups: ["2"],
        cc: ["luis.estudiante@example.test"], // ya está en Grupo 1 (PARA)
        subject: "Aviso coordinado",
        body: "Confirmando rol prioritario PARA sobre CC.",
      },
    });
    assert.equal(sendRes.status, 201);

    const { rows } = await cluster.dbPool.query(
      `SELECT b.id_usuario, b.tipo_buzon, e.rol_participante
       FROM public.entregas_mensaje e
       JOIN public.buzones b ON b.id_buzon = e.id_buzon
       WHERE e.id_mensaje = $1
       ORDER BY b.id_usuario`,
      [sendRes.data.id_mensaje]
    );

    assert.deepEqual(
      rows.map((r) => [Number(r.id_usuario), r.tipo_buzon, r.rol_participante]),
      [
        [1, "SALIDA", "REMITENTE"],
        [2, "ENTRADA", "PARA"],
        [3, "ENTRADA", "PARA"],
        [4, "ENTRADA", "CC"],
      ]
    );
  });

  it("rechaza grupo vacío, grupo ajeno y expansión que supere 50 destinatarios", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    // Grupo 3 es "Grupo Vacio"
    const emptyGroup = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { toGroups: ["3"], subject: "Sin miembros", body: "Cuerpo válido." },
    });
    assert.equal(emptyGroup.status, 422);

    // Luis (usuario 2) no puede enviar usando grupo 1 de Ana
    const luis = cluster.client(1);
    await luis.login("luis.estudiante@example.test", "Prueba123!");
    const foreignGroup = await luis.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { toGroups: ["1"], subject: "Grupo ajeno", body: "Intento no autorizado." },
    });
    assert.ok([403, 404, 422].includes(foreignGroup.status));

    // Expandir grupo con > 50 usuarios -> 422
    const bulkGroup = await cluster.dbPool.query(
      `INSERT INTO public.grupos_contactos (id_propietario, nombre_grupo)
       VALUES (1, 'Grupo Masivo') RETURNING id_grupo`
    );
    const idGrupoMasivo = Number(bulkGroup.rows[0].id_grupo);

    for (let i = 1; i <= 51; i += 1) {
      const u = await cluster.dbPool.query(
        `INSERT INTO public.usuarios (identificador_externo, nombre_completo, correo_institucional, rol, activo)
         VALUES ($1, $2, $3, 'ESTUDIANTE', TRUE) RETURNING id_usuario`,
        [`GM-${i}`, `Miembro ${i}`, `gm${i}@example.test`]
      );
      const idU = Number(u.rows[0].id_usuario);
      await cluster.dbPool.query(
        `INSERT INTO public.buzones (id_usuario, tipo_buzon) VALUES ($1, 'ENTRADA'), ($1, 'SALIDA')`,
        [idU]
      );
      const c = await cluster.dbPool.query(
        `INSERT INTO public.contactos_personales (id_propietario, id_usuario_contacto, alias)
         VALUES (1, $1, $2) RETURNING id_contacto`,
        [idU, `GM ${i}`]
      );
      await cluster.dbPool.query(
        `INSERT INTO public.miembros_grupo (id_grupo, id_contacto, id_propietario) VALUES ($1, $2, 1)`,
        [idGrupoMasivo, Number(c.rows[0].id_contacto)]
      );
    }

    const overflowRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: { toGroups: [String(idGrupoMasivo)], subject: "Masivo", body: "Demasiados destinatarios." },
    });
    assert.equal(overflowRes.status, 422);
  });
});
