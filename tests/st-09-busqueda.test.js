import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

describe("ST-09 Búsqueda por ámbito (general, entrada, salida) y filtros avanzados", () => {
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

  it("filtra en ámbito general, entrada y salida por palabra clave, asunto, cuerpo y anexos", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    // Ámbito general debe encontrar enviados (Msg 1 "Bienvenida") y recibidos (Msg 2 "Entrega de avance")
    const generalAll = await ana.request("/api/v1/mensajes/buscar?ambito=general");
    assert.equal(generalAll.status, 200);
    assert.equal(generalAll.data.items.length, 2);

    // Ámbito entrada solo encuentra recibidos (Msg 2 con anexo)
    const soloEntrada = await ana.request("/api/v1/mensajes/buscar?ambito=entrada&withAttachments=true");
    assert.equal(soloEntrada.status, 200);
    assert.equal(soloEntrada.data.items.length, 1);
    assert.equal(soloEntrada.data.items[0].id_mensaje, "2");

    // Ámbito salida no debe traer recibidos aunque tengan anexos
    const salidaAnexos = await ana.request("/api/v1/mensajes/buscar?ambito=salida&withAttachments=true");
    assert.equal(salidaAnexos.status, 200);
    assert.equal(salidaAnexos.data.items.length, 0);

    // Filtro por asunto específico en general
    const porAsunto = await ana.request("/api/v1/mensajes/buscar?ambito=general&asunto=Bienvenida");
    assert.equal(porAsunto.status, 200);
    assert.equal(porAsunto.data.items.length, 1);
    assert.equal(porAsunto.data.items[0].id_mensaje, "1");

    // Filtro por cuerpo específico + unreadOnly
    const porCuerpo = await ana.request("/api/v1/mensajes/buscar?ambito=entrada&cuerpo=documento%20de%20avance&unreadOnly=true");
    assert.equal(porCuerpo.status, 200);
    assert.equal(porCuerpo.data.items.length, 1);
    assert.equal(porCuerpo.data.items[0].id_mensaje, "2");

    // Palabra inexistente -> lista vacía
    const noMatch = await ana.request("/api/v1/mensajes/buscar?ambito=general&q=TerminoInexistente999");
    assert.equal(noMatch.status, 200);
    assert.equal(noMatch.data.items.length, 0);
  });

  it("rechaza paginación inválida y ámbito no permitido (422) y exige sesión (401)", async () => {
    const anon = cluster.client(0);
    assert.equal((await anon.request("/api/v1/mensajes/buscar?ambito=general")).status, 401);

    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");
    assert.equal((await ana.request("/api/v1/mensajes/buscar?page=0")).status, 422);
    assert.equal((await ana.request("/api/v1/mensajes/buscar?pageSize=101")).status, 422);
    assert.equal((await ana.request("/api/v1/mensajes/buscar?ambito=otro")).status, 422);
  });
});
