import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { startTestCluster } from "./helpers/harness.js";

function buildMessageFormData(payload, files) {
  const fd = new FormData();
  fd.append("message", JSON.stringify(payload));
  for (const file of files) {
    fd.append("attachments", new Blob([file.data], { type: file.mime || "application/octet-stream" }), file.name);
  }
  return fd;
}

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const VALID_PDF = Buffer.from("%PDF-1.4\n%Prueba UES\n%%EOF\n", "utf8");

describe("ST-05 Adjuntos válidos, blacklist, límites de tamaño/cantidad y spoofing", () => {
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

  it("acepta adjuntos PDF/PNG válidos y permite descarga multi-nodo", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    const fd = buildMessageFormData(
      { to: ["luis.estudiante@example.test"], subject: "Con anexos", body: "Adjunto PNG y PDF." },
      [
        { name: "captura.png", data: VALID_PNG, mime: "image/png" },
        { name: "constancia.pdf", data: VALID_PDF, mime: "application/pdf" },
      ]
    );

    const res = await ana.request("/api/v1/mensajes/enviar", { method: "POST", body: fd });
    assert.equal(res.status, 201);
    assert.equal(Number(res.data.adjuntos), 2);

    // Luis consulta detalle en nodo 2 y descarga el PNG
    const luis = cluster.client(1);
    await luis.login("luis.estudiante@example.test", "Prueba123!");
    const detail = await luis.request(`/api/v1/mensajes/entrada/${res.data.id_mensaje}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.adjuntos.length, 2);

    const dl = await luis.request(
      `/api/v1/mensajes/entrada/${res.data.id_mensaje}/anexos/${detail.data.adjuntos[0].id_adjunto}`,
      { binary: true }
    );
    assert.equal(dl.status, 200);
    assert.deepEqual(dl.buffer, VALID_PNG);
  });

  it("rechaza extensiones en blacklist (.exe, .bat) y suplantación PE/MZ renombrada a .pdf", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    const exeFd = buildMessageFormData(
      { to: ["luis.estudiante@example.test"], subject: "Bloqueado", body: "Archivo ejecutable" },
      [{ name: "malware.exe", data: Buffer.from("MZ\x90\x00"), mime: "application/octet-stream" }]
    );
    const exeRes = await ana.request("/api/v1/mensajes/enviar", { method: "POST", body: exeFd });
    assert.equal(exeRes.status, 422);

    const batFd = buildMessageFormData(
      { to: ["luis.estudiante@example.test"], subject: "Bloqueado bat", body: "Batch script" },
      [{ name: "script.BAT", data: Buffer.from("@echo off"), mime: "text/plain" }]
    );
    const batRes = await ana.request("/api/v1/mensajes/enviar", { method: "POST", body: batFd });
    assert.equal(batRes.status, 422);

    // Spoofing: ejecutable MZ renombrado a .pdf
    const spoofFd = buildMessageFormData(
      { to: ["luis.estudiante@example.test"], subject: "Spoof", body: "PDF falso" },
      [{ name: "falso.pdf", data: Buffer.from("MZ\x90\x00payload"), mime: "application/pdf" }]
    );
    const spoofRes = await ana.request("/api/v1/mensajes/enviar", { method: "POST", body: spoofFd });
    assert.equal(spoofRes.status, 422);
  });

  it("rechaza archivos vacíos (0 bytes), >10 MB y más de 5 archivos por mensaje", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    const emptyFd = buildMessageFormData(
      { to: ["luis.estudiante@example.test"], subject: "Vacio", body: "0 bytes" },
      [{ name: "vacio.txt", data: Buffer.alloc(0), mime: "text/plain" }]
    );
    const emptyRes = await ana.request("/api/v1/mensajes/enviar", { method: "POST", body: emptyFd });
    assert.equal(emptyRes.status, 422);

    // 5 archivos válidos -> OK
    const fiveFiles = Array.from({ length: 5 }, (_, i) => ({
      name: `doc${i + 1}.txt`,
      data: Buffer.from(`Archivo ${i + 1}`),
      mime: "text/plain",
    }));
    const ok5 = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "5 anexos", body: "Dentro del límite." },
        fiveFiles
      ),
    });
    assert.equal(ok5.status, 201);

    // 6 archivos -> rechazado (422 o 400/413)
    const sixFiles = [
      ...fiveFiles,
      { name: "doc6.txt", data: Buffer.from("Sexto archivo"), mime: "text/plain" },
    ];
    const fail6 = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "6 anexos", body: "Excede límite." },
        sixFiles
      ),
    });
    assert.ok([400, 413, 422].includes(fail6.status));

    // > 10 MB (10*1024*1024 + 1) -> rechazado
    const over10Mb = Buffer.alloc(10 * 1024 * 1024 + 1, 0x41);
    const failBig = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "Gigante", body: "Archivo > 10 MB." },
        [{ name: "grande.txt", data: over10Mb, mime: "text/plain" }]
      ),
    });
    assert.ok([413, 422].includes(failBig.status));
  });
});
