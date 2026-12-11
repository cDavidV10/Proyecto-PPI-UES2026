import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

describe("ST-12 Administración de listas negras (extensiones y términos prohibidos)", () => {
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

  it("permite al administrador gestionar extensiones prohibidas con efecto inmediato", async () => {
    const admin = cluster.client(0);
    await admin.login("diego.admin@example.test", "AdminPrueba123!");

    // Alta nueva extensión permitida (.csv) para probar bloqueo dinámico de blacklist
    const addExt = await admin.request("/api/v1/admin/extensiones", {
      method: "POST",
      body: { extension: ".csv", motivo: "Bloqueo temporal CSV" },
    });
    assert.equal(addExt.status, 201);
    const idExt = addExt.data.item?.id_extension ?? addExt.data.id_extension;
    assert.ok(idExt);

    // Duplicado insensible a mayúsculas -> 409
    const dupExt = await admin.request("/api/v1/admin/extensiones", {
      method: "POST",
      body: { extension: "CSV", motivo: "Duplicada" },
    });
    assert.equal(dupExt.status, 409);

    // Efecto inmediato al intentar adjuntar .csv
    const ana = cluster.client(1);
    await ana.login("ana.estudiante@example.test", "Prueba123!");
    const fd = new FormData();
    fd.append("message", JSON.stringify({ to: ["luis.estudiante@example.test"], subject: "CSV bloqueado", body: "Test" }));
    fd.append("attachments", new Blob([Buffer.from("col1,col2\n1,2\n")], { type: "text/csv" }), "reporte.csv");
    assert.equal((await ana.request("/api/v1/mensajes/enviar", { method: "POST", body: fd })).status, 422);

    // Desactivar regla y verificar que vuelve a permitir .csv
    const toggle = await admin.request(`/api/v1/admin/extensiones/${idExt}/estado`, {
      method: "PATCH",
      body: { activa: false },
    });
    assert.equal(toggle.status, 200);

    const fd2 = new FormData();
    fd2.append("message", JSON.stringify({ to: ["luis.estudiante@example.test"], subject: "CSV ok", body: "Test" }));
    fd2.append("attachments", new Blob([Buffer.from("col1,col2\n1,2\n")], { type: "text/csv" }), "reporte.csv");
    assert.equal((await ana.request("/api/v1/mensajes/enviar", { method: "POST", body: fd2 })).status, 201);

    const del = await admin.request(`/api/v1/admin/extensiones/${idExt}`, { method: "DELETE" });
    assert.ok([200, 204].includes(del.status));
  });

  it("permite al administrador gestionar términos prohibidos y validar RBAC 403/401", async () => {
    const anon = cluster.client(0);
    assert.equal((await anon.request("/api/v1/admin/terminos")).status, 401);

    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");
    assert.equal((await ana.request("/api/v1/admin/terminos")).status, 403);

    const admin = cluster.client(1);
    await admin.login("diego.admin@example.test", "AdminPrueba123!");

    const addTerm = await admin.request("/api/v1/admin/terminos", {
      method: "POST",
      body: { termino: "fraudeacademico", mascara: "***" },
    });
    assert.equal(addTerm.status, 201);
    const idTerm = addTerm.data.item?.id_termino ?? addTerm.data.id_termino;
    assert.ok(idTerm);

    const dupTerm = await admin.request("/api/v1/admin/terminos", {
      method: "POST",
      body: { termino: "FRAUDEACADEMICO", mascara: "***" },
    });
    assert.equal(dupTerm.status, 409);

    // Efecto inmediato en envío
    const send = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: {
        to: ["luis.estudiante@example.test"],
        subject: "Aviso",
        body: "Reportar fraudeacademico aquí.",
      },
    });
    assert.equal(send.status, 201);
    const msgDb = await cluster.dbPool.query("SELECT cuerpo FROM public.mensajes WHERE id_mensaje = $1", [
      send.data.id_mensaje,
    ]);
    assert.ok(msgDb.rows[0].cuerpo.includes("***"));
    assert.doesNotMatch(msgDb.rows[0].cuerpo, /fraudeacademico/i);

    // Editar y desactivar término
    assert.equal(
      (
        await admin.request(`/api/v1/admin/terminos/${idTerm}`, {
          method: "PUT",
          body: { termino: "fraudeacademico", mascara: "[CENSURADO]" },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await admin.request(`/api/v1/admin/terminos/${idTerm}/estado`, {
          method: "PATCH",
          body: { activo: false },
        })
      ).status,
      200
    );
    assert.ok([200, 204].includes((await admin.request(`/api/v1/admin/terminos/${idTerm}`, { method: "DELETE" })).status));
  });
});
