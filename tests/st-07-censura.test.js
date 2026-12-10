import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

describe("ST-07 Censura automática de vocabulario no institucional", () => {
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

  it("censura términos y frases prohibidas insensibles a mayúsculas/acentos y preserva palabras válidas", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    const sendRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: {
        to: ["luis.estudiante@example.test"],
        subject: "Eres un IDIOTA en clase",
        body: "No seas Estúpido ni un PEDAZO DE INÚTIL; el concepto idiotismo es distinto.",
      },
    });
    assert.equal(sendRes.status, 201);

    const { rows } = await cluster.dbPool.query(
      `SELECT asunto, cuerpo FROM public.mensajes WHERE id_mensaje = $1`,
      [sendRes.data.id_mensaje]
    );
    assert.equal(rows.length, 1);

    const { asunto, cuerpo } = rows[0];
    assert.doesNotMatch(asunto, /idiota/i);
    assert.ok(asunto.includes("******"));
    assert.doesNotMatch(cuerpo, /est[uú]pido/i);
    assert.doesNotMatch(cuerpo, /pedazo de in[uú]til/i);
    assert.ok(cuerpo.includes("********"));
    assert.ok(cuerpo.includes("**** ******"));
    assert.ok(cuerpo.includes("idiotismo"));
  });
});
