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
