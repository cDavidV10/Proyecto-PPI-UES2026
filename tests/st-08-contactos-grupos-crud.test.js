import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

describe("ST-08 CRUD de contactos personales y grupos de contactos", () => {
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

  it("exige autenticación (401) en rutas de contactos y grupos", async () => {
    const anon = cluster.client(0);
    assert.equal((await anon.request("/api/v1/contactos")).status, 401);
    assert.equal((await anon.request("/api/v1/contactos/directorio")).status, 401);
    assert.equal((await anon.request("/api/v1/grupos")).status, 401);
  });

  it("gestiona ciclo completo de contactos y protege aislamiento entre propietarios", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    const dir = await ana.request("/api/v1/contactos/directorio?q=valeria");
    assert.equal(dir.status, 200);
    assert.ok(dir.data.items.some((u) => u.correo_institucional === "vr24001@ues.edu.sv"));

    // Agregar Valeria (id 6)
    const add = await ana.request("/api/v1/contactos", {
      method: "POST",
      body: { id_usuario: "6", alias: "Valeria Bib" },
    });
    assert.equal(add.status, 201);
    const idContacto = add.data.id_contacto ?? add.data.contacto?.id_contacto;
    assert.ok(idContacto);

    // Duplicado -> 409
    const dup = await ana.request("/api/v1/contactos", {
      method: "POST",
      body: { id_usuario: "6", alias: "Duplicado" },
    });
    assert.equal(dup.status, 409);

    // No agregarse a sí misma -> 422 o 400
    const selfAdd = await ana.request("/api/v1/contactos", {
      method: "POST",
      body: { id_usuario: "1", alias: "Yo" },
    });
    assert.ok([400, 422].includes(selfAdd.status));

    // No agregar usuario inactivo -> 422/404
    const inactiveAdd = await ana.request("/api/v1/contactos", {
      method: "POST",
      body: { id_usuario: "8", alias: "Inactivo" },
    });
    assert.ok([404, 422].includes(inactiveAdd.status));

    // Actualizar alias
    const upd = await ana.request(`/api/v1/contactos/${idContacto}`, {
      method: "PATCH",
      body: { alias: "Valeria Actualizada" },
    });
    assert.equal(upd.status, 200);

    // Luis no puede modificar/eliminar contacto de Ana -> 404
    const luis = cluster.client(1);
    await luis.login("luis.estudiante@example.test", "Prueba123!");
    assert.equal(
      (await luis.request(`/api/v1/contactos/${idContacto}`, { method: "PATCH", body: { alias: "Hack" } })).status,
      404
    );
    assert.equal((await luis.request(`/api/v1/contactos/${idContacto}`, { method: "DELETE" })).status, 404);

    // Ana elimina contacto
    const del = await ana.request(`/api/v1/contactos/${idContacto}`, { method: "DELETE" });
    assert.ok([200, 204].includes(del.status));
  });

<<<<<<< HEAD
  it("rechaza términos prohibidos en alias de contactos y nombres de grupos al crear y editar", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    await cluster.dbPool.query(
      `INSERT INTO public.terminos_prohibidos (termino, mascara, activo)
       VALUES ('odio', '****', TRUE)
       ON CONFLICT (termino) DO UPDATE SET activo = TRUE`,
    );

    const blockedAlias = await ana.request("/api/v1/contactos", {
      method: "POST",
      body: { id_usuario: "6", alias: "Odio" },
    });
    assert.equal(blockedAlias.status, 422);
    assert.match(blockedAlias.data.message, /términos no permitidos/i);

    const validContact = await ana.request("/api/v1/contactos", {
      method: "POST",
      body: { id_usuario: "6", alias: "Valeria" },
    });
    assert.equal(validContact.status, 201);

    const blockedAliasUpdate = await ana.request(`/api/v1/contactos/${validContact.data.id_contacto}`, {
      method: "PATCH",
      body: { alias: "odio" },
    });
    assert.equal(blockedAliasUpdate.status, 422);

    const blockedGroup = await ana.request("/api/v1/grupos", {
      method: "POST",
      body: { nombre_grupo: "Grupo de ODIO" },
    });
    assert.equal(blockedGroup.status, 422);

    const validGroup = await ana.request("/api/v1/grupos", {
      method: "POST",
      body: { nombre_grupo: "Grupo de estudio" },
    });
    assert.equal(validGroup.status, 201);

    const blockedGroupRename = await ana.request(`/api/v1/grupos/${validGroup.data.id_grupo}`, {
      method: "PATCH",
      body: { nombre_grupo: "Odio" },
    });
    assert.equal(blockedGroupRename.status, 422);
  });

  it("permite agregar contactos recíprocos simultáneamente y evita duplicados concurrentes", async () => {
    const ana = cluster.client(0);
    const valeria = cluster.client(1);
    await Promise.all([
      ana.login("ana.estudiante@example.test", "Prueba123!"),
      valeria.login("vr24001@ues.edu.sv", "Prueba123!"),
    ]);

    // Ana agrega a Valeria mientras Valeria agrega a Ana: son dos relaciones independientes.
    const reciprocal = await Promise.all([
      ana.request("/api/v1/contactos", {
        method: "POST",
        body: { id_usuario: "6", alias: "Valeria" },
      }),
      valeria.request("/api/v1/contactos", {
        method: "POST",
        body: { id_usuario: "1", alias: "Ana" },
      }),
    ]);
    assert.deepEqual(reciprocal.map((response) => response.status), [201, 201]);

    const [anaCount, valeriaCount] = await Promise.all([
      cluster.dbPool.query(
        `SELECT COUNT(*)::int AS total FROM public.contactos_personales
         WHERE id_propietario = 1 AND id_usuario_contacto = 6`,
      ),
      cluster.dbPool.query(
        `SELECT COUNT(*)::int AS total FROM public.contactos_personales
         WHERE id_propietario = 6 AND id_usuario_contacto = 1`,
      ),
    ]);
    assert.equal(anaCount.rows[0].total, 1);
    assert.equal(valeriaCount.rows[0].total, 1);

    // Dos solicitudes simultáneas del mismo propietario al mismo destinatario no duplican la fila.
    const concurrentDuplicates = await Promise.all([
      ana.request("/api/v1/contactos", {
        method: "POST",
        body: { id_usuario: "7", alias: "Pedro" },
      }),
      ana.request("/api/v1/contactos", {
        method: "POST",
        body: { id_usuario: "7", alias: "Pedro duplicado" },
      }),
    ]);
    assert.deepEqual(
      concurrentDuplicates.map((response) => response.status).sort((a, b) => a - b),
      [201, 409],
    );

    const duplicateCount = await cluster.dbPool.query(
      `SELECT COUNT(*)::int AS total FROM public.contactos_personales
       WHERE id_propietario = 1 AND id_usuario_contacto = 7`,
    );
    assert.equal(duplicateCount.rows[0].total, 1);

    const concurrentGroups = await Promise.all([
      ana.request("/api/v1/grupos", {
        method: "POST",
        body: { nombre_grupo: "Grupo concurrente" },
      }),
      ana.request("/api/v1/grupos", {
        method: "POST",
        body: { nombre_grupo: "Grupo concurrente" },
      }),
    ]);
    assert.deepEqual(
      concurrentGroups.map((response) => response.status).sort((a, b) => a - b),
      [201, 409],
    );

    const groupCount = await cluster.dbPool.query(
      `SELECT COUNT(*)::int AS total FROM public.grupos_contactos
       WHERE id_propietario = 1 AND nombre_grupo = 'Grupo concurrente'`,
    );
    assert.equal(groupCount.rows[0].total, 1);
  });

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
  it("gestiona ciclo completo de grupos y valida membresías propias", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    // Crear grupo nuevo
    const created = await ana.request("/api/v1/grupos", {
      method: "POST",
      body: { nombre_grupo: "Seminario 2026" },
    });
    assert.equal(created.status, 201);
    const groupId = created.data.id_grupo;
    assert.ok(groupId);

    // Nombre duplicado -> 409
    const dupGroup = await ana.request("/api/v1/grupos", {
      method: "POST",
      body: { nombre_grupo: "Seminario 2026" },
    });
    assert.equal(dupGroup.status, 409);

    // Agregar contacto propio (id_contacto = 1: Luis)
    const addMember = await ana.request(`/api/v1/grupos/${groupId}/miembros`, {
      method: "POST",
      body: { id_contacto: "1" },
    });
    assert.ok([200, 201].includes(addMember.status));

    // Rechazar contacto ajeno (id_contacto = 4 pertenece a Luis) -> 404 o 422
    const foreignMember = await ana.request(`/api/v1/grupos/${groupId}/miembros`, {
      method: "POST",
      body: { id_contacto: "4" },
    });
    assert.ok([403, 404, 422].includes(foreignMember.status));

    // Renombrar y quitar miembro
    const rename = await ana.request(`/api/v1/grupos/${groupId}`, {
      method: "PATCH",
      body: { nombre_grupo: "Seminario Final" },
    });
    assert.equal(rename.status, 200);

    const remMember = await ana.request(`/api/v1/grupos/${groupId}/miembros/1`, { method: "DELETE" });
    assert.ok([200, 204].includes(remMember.status));

    // Eliminar grupo no elimina el contacto personal
    const delGroup = await ana.request(`/api/v1/grupos/${groupId}`, { method: "DELETE" });
    assert.ok([200, 204].includes(delGroup.status));

    const contacts = await ana.request("/api/v1/contactos");
    assert.equal(contacts.status, 200);
    assert.ok(contacts.data.items.some((c) => Number(c.id_contacto) === 1));
  });
});
