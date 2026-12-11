import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { deflateRawSync } from "node:zlib";
import { createEicarTestBuffer, inspectBufferForThreats } from "../server/antivirus-scanner.js";
import { getFreePort, PROJECT_ROOT, startTestCluster } from "./helpers/harness.js";

function buildMessageFormData(payload, files) {
  const fd = new FormData();
  fd.append("message", JSON.stringify(payload));
  for (const file of files) {
    fd.append("attachments", new Blob([file.data], { type: file.mime || "application/octet-stream" }), file.name);
  }
  return fd;
}

function createStoredZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8");
    const data = entry.deflate ? deflateRawSync(raw) : raw;
    const method = entry.deflate ? 8 : 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

const VALID_PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n", "utf8");
const MALICIOUS_LAUNCH_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj << /Type /Catalog /OpenAction << /S /Launch /Win << /F (cmd.exe) >> >> >> endobj\n%%EOF\n",
  "utf8",
);
const CLEAN_TXT = Buffer.from("Constancia académica UES sin código activo.\n", "utf8");
const THREAT_DROPPER_TXT = Buffer.from("powershell -EncodedCommand SQBFAFgAIAAoAE4AZQB3AC0ATwBiAGoAZQBjAHQAKQ==\n", "utf8");

async function startStubAntivirusServer(token) {
  let behavior = () => ({ status: 200, body: { resultado: "LIMPIO", amenaza: null } });
  const calls = [];

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === "POST" && req.url === "/api/v1/scan") {
      const auth = req.headers.authorization || "";
      if (auth !== `Bearer ${token}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ codigo: "NO_AUTENTICADO" }));
        return;
      }

      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        calls.push({
          nombreOriginal: payload.nombreOriginal,
          extension: payload.extension,
          tamanoBytes: payload.tamanoBytes,
          sha256: payload.sha256,
        });

        const outcome = behavior(payload, calls.length);
        if (outcome?.hangMs) {
          setTimeout(() => {
            if (!res.writableEnded) res.destroy();
          }, outcome.hangMs);
          return;
        }
        res.writeHead(outcome.status, { "Content-Type": "application/json" });
        res.end(typeof outcome.body === "string" ? outcome.body : JSON.stringify(outcome.body));
      });
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    scanUrl: `http://127.0.0.1:${port}/api/v1/scan`,
    calls,
    setBehavior(fn) {
      behavior = fn;
    },
    resetCalls() {
      calls.length = 0;
    },
    async stop() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

describe("ST-06 Análisis antivirus de archivos (INT-03 y CU-11)", () => {
  const avToken = "test-av-token-ues-2026";
  let stubAv;
  let cluster;

  before(async () => {
    stubAv = await startStubAntivirusServer(avToken);
    cluster = await startTestCluster({
      nodeCount: 2,
      extraEnv: {
        AV_MODO: "HABILITADO",
        AV_API_URL: stubAv.scanUrl,
        AV_API_TOKEN: avToken,
        AV_TIMEOUT_MS: "350",
        AV_MAX_REINTENTOS: "2",
      },
    });
  });

  after(async () => {
    await cluster?.stop();
    await stubAv?.stop();
  });

  beforeEach(async () => {
    stubAv.resetCalls();
    stubAv.setBehavior(() => ({ status: 200, body: { resultado: "LIMPIO", amenaza: null } }));
    await cluster.restore();
  });

  it("motor local detecta EICAR, PDF malicioso (/Launch), dropper texto y macro VBA sin falsos positivos", () => {
    assert.equal(inspectBufferForThreats({ extension: ".pdf", buffer: VALID_PDF }).status, "LIMPIO");
    assert.equal(inspectBufferForThreats({ extension: ".txt", buffer: CLEAN_TXT }).status, "LIMPIO");

    const cleanDocx = createStoredZip([
      { name: "[Content_Types].xml", data: "<Types/>", deflate: true },
      { name: "word/document.xml", data: "<w:document>Contenido UES</w:document>", deflate: true },
    ]);
    assert.equal(inspectBufferForThreats({ extension: ".docx", buffer: cleanDocx }).status, "LIMPIO");

    const eicarScan = inspectBufferForThreats({ extension: ".txt", buffer: createEicarTestBuffer() });
    assert.equal(eicarScan.status, "AMENAZA");
    assert.equal(eicarScan.amenaza, "Eicar-Test-Signature");

    const pdfScan = inspectBufferForThreats({ extension: ".pdf", buffer: MALICIOUS_LAUNCH_PDF });
    assert.equal(pdfScan.status, "AMENAZA");
    assert.equal(pdfScan.amenaza, "PDF.Exploit.LaunchAction");

    const scriptScan = inspectBufferForThreats({ extension: ".txt", buffer: THREAT_DROPPER_TXT });
    assert.equal(scriptScan.status, "AMENAZA");

    const macroDocx = createStoredZip([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "word/document.xml", data: "<w:document/>" },
      { name: "word/vbaProject.bin", data: Buffer.from([0xd0, 0xcf, 0x11, 0xe0]) },
    ]);
    const macroScan = inspectBufferForThreats({ extension: ".docx", buffer: macroDocx });
    assert.equal(macroScan.status, "AMENAZA");
    assert.equal(macroScan.amenaza, "Office.Macro.VBAProject");
  });

  it("DS-06.1..06.3 entrega adjunto limpio y rechaza con 422 AMENAZA_DETECTADA en archivo individual o lote mixto", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");

    // DS-06.1: archivo limpio -> 1 llamada y envío exitoso
    const okRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "Documento limpio", body: "PDF revisado por AV." },
        [{ name: "documento.pdf", data: VALID_PDF, mime: "application/pdf" }],
      ),
    });
    assert.equal(okRes.status, 201);
    assert.equal(stubAv.calls.length, 1);
    assert.equal(okRes.data.antivirus?.analizado, true);

    const beforeMessages = (await cluster.dbPool.query("SELECT COUNT(*)::int AS c FROM public.mensajes")).rows[0].c;

    // DS-06.2: archivo EICAR -> 422 AMENAZA_DETECTADA sin insertar mensaje ni entregas
    stubAv.resetCalls();
    stubAv.setBehavior((payload) => {
      if (payload.nombreOriginal === "eicar.txt") {
        return { status: 200, body: { resultado: "AMENAZA", amenaza: "Eicar-Test-Signature" } };
      }
      return { status: 200, body: { resultado: "LIMPIO", amenaza: null } };
    });

    const threatRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "Amenaza", body: "No debe enviarse." },
        [{ name: "eicar.txt", data: createEicarTestBuffer(), mime: "text/plain" }],
      ),
    });
    assert.equal(threatRes.status, 422);
    assert.equal(threatRes.data.codigo, "AMENAZA_DETECTADA");
    assert.equal(stubAv.calls.length, 1);
    assert.equal(threatRes.data.detalle?.[0]?.archivo, "eicar.txt");

    const afterMessages = (await cluster.dbPool.query("SELECT COUNT(*)::int AS c FROM public.mensajes")).rows[0].c;
    assert.equal(afterMessages, beforeMessages);

    const audit = await cluster.dbPool.query(
      `SELECT tipo_evento, resultado, detalle
         FROM public.registros_auditoria
        WHERE id_usuario = 1 AND tipo_evento = 'ANTIVIRUS_AMENAZA_DETECTADA'
        ORDER BY id_registro DESC LIMIT 1`,
    );
    assert.equal(audit.rowCount, 1);
    assert.equal(audit.rows[0].resultado, "DENEGADO");
    assert.match(audit.rows[0].detalle, /amenaza/i);

    const admin = cluster.client(1);
    await admin.login("diego.admin@example.test", "AdminPrueba123!");
    const yesterday = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
    const repRes = await admin.request(`/api/v1/admin/reportes?desde=${yesterday}&hasta=${tomorrow}`);
    assert.equal(repRes.status, 200);
    assert.equal(Number(repRes.data.resumen.adjuntos_rechazados), 1);
    assert.equal(repRes.data.archivos_rechazados[0]?.nombre_original, "eicar.txt");

    // DS-06.3: lote mixto [documento.pdf, eicar.txt] -> 2 llamadas y reversión total
    stubAv.resetCalls();
    const mixedRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "Lote mixto", body: "Debe revertirse completo." },
        [
          { name: "documento.pdf", data: VALID_PDF, mime: "application/pdf" },
          { name: "eicar.txt", data: createEicarTestBuffer(), mime: "text/plain" },
        ],
      ),
    });
    assert.equal(mixedRes.status, 422);
    assert.equal(mixedRes.data.codigo, "AMENAZA_DETECTADA");
    assert.equal(stubAv.calls.length, 2);
    assert.equal((await cluster.dbPool.query("SELECT COUNT(*)::int AS c FROM public.mensajes")).rows[0].c, beforeMessages);
  });

  it("DS-06.4..06.7 reintenta hasta 2 veces ante timeout/500, bloquea 503 si falla o invalida y entrega tras fallo transitorio", async () => {
    const ana = cluster.client(0);
    await ana.login("ana.estudiante@example.test", "Prueba123!");
    const beforeMessages = (await cluster.dbPool.query("SELECT COUNT(*)::int AS c FROM public.mensajes")).rows[0].c;

    // DS-06.4: sin respuesta (timeout) -> 3 intentos totales (1 + 2 reintentos) y 503 ANTIVIRUS_NO_DISPONIBLE
    stubAv.setBehavior(() => ({ hangMs: 2000 }));
    const timeoutRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "AV Timeout", body: "Prueba timeout" },
        [{ name: "documento.pdf", data: VALID_PDF, mime: "application/pdf" }],
      ),
    });
    assert.equal(timeoutRes.status, 503);
    assert.equal(timeoutRes.data.codigo, "ANTIVIRUS_NO_DISPONIBLE");
    assert.equal(stubAv.calls.length, 3);
    assert.equal((await cluster.dbPool.query("SELECT COUNT(*)::int AS c FROM public.mensajes")).rows[0].c, beforeMessages);

    // DS-06.5: error 500 persistente -> 3 intentos y 503 ANTIVIRUS_NO_DISPONIBLE
    stubAv.resetCalls();
    stubAv.setBehavior(() => ({ status: 500, body: { message: "error interno" } }));
    const err500Res = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "AV 500", body: "Prueba 500" },
        [{ name: "documento.pdf", data: VALID_PDF, mime: "application/pdf" }],
      ),
    });
    assert.equal(err500Res.status, 503);
    assert.equal(err500Res.data.codigo, "ANTIVIRUS_NO_DISPONIBLE");
    assert.equal(stubAv.calls.length, 3);

    // DS-06.6: respuesta inválida -> 1 llamada y bloqueo fail-closed 503
    stubAv.resetCalls();
    stubAv.setBehavior(() => ({ status: 200, body: "respuesta-no-json" }));
    const invalidRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "AV inválido", body: "Prueba respuesta inválida" },
        [{ name: "documento.pdf", data: VALID_PDF, mime: "application/pdf" }],
      ),
    });
    assert.equal(invalidRes.status, 503);
    assert.equal(invalidRes.data.codigo, "ANTIVIRUS_NO_DISPONIBLE");
    assert.equal(stubAv.calls.length, 1);

    // DS-06.7: falla 1 vez y luego responde LIMPIO -> 2 llamadas y 201 entregado
    stubAv.resetCalls();
    stubAv.setBehavior((_payload, attempt) => (
      attempt === 1
        ? { status: 503, body: { codigo: "OCUPADO" } }
        : { status: 200, body: { resultado: "LIMPIO", amenaza: null } }
    ));
    const retryOkRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "Reintento exitoso", body: "Recuperado al segundo intento" },
        [{ name: "documento.pdf", data: VALID_PDF, mime: "application/pdf" }],
      ),
    });
    assert.equal(retryOkRes.status, 201);
    assert.equal(stubAv.calls.length, 2);

    // DS-06.9: lista negra bloquea .zip agregado por admin ANTES de llamar al antivirus (0 llamadas)
    const admin = cluster.client(1);
    await admin.login("diego.admin@example.test", "AdminPrueba123!");
    assert.equal(
      (await admin.request("/api/v1/admin/extensiones", {
        method: "POST",
        body: { extension: ".txt", motivo: "Prueba orden lista negra antes que AV" },
      })).status,
      201,
    );
    stubAv.resetCalls();
    const blockedExtRes = await ana.request("/api/v1/mensajes/enviar", {
      method: "POST",
      body: buildMessageFormData(
        { to: ["luis.estudiante@example.test"], subject: "Bloqueado por lista", body: "No debe llegar al AV" },
        [{ name: "bloqueado.txt", data: CLEAN_TXT, mime: "text/plain" }],
      ),
    });
    assert.equal(blockedExtRes.status, 422);
    assert.equal(stubAv.calls.length, 0);

    // Verificar reporte administrativo incluye rechazos de lista negra y antivirus, y /admin/config es solo lectura
    const cfgRes = await admin.request("/api/v1/admin/config");
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.data.antivirus.modo, "HABILITADO");
    assert.equal((await admin.request("/api/v1/admin/config", { method: "PUT", body: { modo: "INHABILITADO" } })).status, 405);
    assert.equal((await ana.request("/api/v1/admin/config")).status, 403);
  });

  it("opera extremo a extremo contra el microservicio real server/antivirus-service.js y soporta AV_MODO=INHABILITADO auditado", async () => {
    const realAvPort = await getFreePort();
    const realAvToken = "real-service-av-token-2026";
    const avLogs = [];
    const avChild = spawn(
      process.execPath,
      [path.join(PROJECT_ROOT, "server", "antivirus-service.js")],
      {
        cwd: PROJECT_ROOT,
        env: {
          ...process.env,
          AV_PORT: String(realAvPort),
          AV_SERVICE_HOST: "127.0.0.1",
          AV_API_TOKEN: realAvToken,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    avChild.stdout.on("data", (c) => avLogs.push(c.toString("utf8")));
    avChild.stderr.on("data", (c) => avLogs.push(c.toString("utf8")));

    const deadline = Date.now() + 10000;
    let healthy = false;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${realAvPort}/health`);
        if (r.ok) {
          healthy = true;
          break;
        }
      } catch {
        // Esperando inicio
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(healthy, true, `antivirus-service no arrancó:\n${avLogs.join("")}`);

    // Verificar rechazo 401 sin token válido directo en el servicio INT-03
    const unauthScan = await fetch(`http://127.0.0.1:${realAvPort}/api/v1/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nombreOriginal: "a.txt", contenidoBase64: CLEAN_TXT.toString("base64") }),
    });
    assert.equal(unauthScan.status, 401);

    const liveCluster = await startTestCluster({
      nodeCount: 2,
      extraEnv: {
        AV_MODO: "HABILITADO",
        AV_API_URL: `http://127.0.0.1:${realAvPort}/api/v1/scan`,
        AV_API_TOKEN: realAvToken,
      },
    });
    const disabledCluster = await startTestCluster({
      nodeCount: 1,
      extraEnv: {
        AV_MODO: "INHABILITADO",
      },
    });

    try {
      const anaLive = liveCluster.client(0);
      await anaLive.login("ana.estudiante@example.test", "Prueba123!");

      const cleanSend = await anaLive.request("/api/v1/mensajes/enviar", {
        method: "POST",
        body: buildMessageFormData(
          { to: ["luis.estudiante@example.test"], subject: "Real AV limpio", body: "PDF válido" },
          [{ name: "constancia.pdf", data: VALID_PDF, mime: "application/pdf" }],
        ),
      });
      assert.equal(cleanSend.status, 201);
      assert.equal(cleanSend.data.antivirus?.analizado, true);

      const badPdfSend = await anaLive.request("/api/v1/mensajes/enviar", {
        method: "POST",
        body: buildMessageFormData(
          { to: ["luis.estudiante@example.test"], subject: "Real AV PDF /Launch", body: "Debe bloquearse" },
          [{ name: "malicioso.pdf", data: MALICIOUS_LAUNCH_PDF, mime: "application/pdf" }],
        ),
      });
      assert.equal(badPdfSend.status, 422);
      assert.equal(badPdfSend.data.codigo, "AMENAZA_DETECTADA");

      const badTxtSend = await anaLive.request("/api/v1/mensajes/enviar", {
        method: "POST",
        body: buildMessageFormData(
          { to: ["luis.estudiante@example.test"], subject: "Real AV dropper txt", body: "Debe bloquearse" },
          [{ name: "payload.txt", data: THREAT_DROPPER_TXT, mime: "text/plain" }],
        ),
      });
      assert.equal(badTxtSend.status, 422);
      assert.equal(badTxtSend.data.codigo, "AMENAZA_DETECTADA");

      // DS-06.8: AV_MODO=INHABILITADO entrega y audita omisión explícita
      const anaDisabled = disabledCluster.client(0);
      await anaDisabled.login("ana.estudiante@example.test", "Prueba123!");
      const skippedSend = await anaDisabled.request("/api/v1/mensajes/enviar", {
        method: "POST",
        body: buildMessageFormData(
          { to: ["luis.estudiante@example.test"], subject: "AV inhabilitado", body: "Envío con omisión auditada" },
          [{ name: "sin-analisis.txt", data: CLEAN_TXT, mime: "text/plain" }],
        ),
      });
      assert.equal(skippedSend.status, 201);
      assert.equal(skippedSend.data.antivirus?.modo, "INHABILITADO");
      assert.equal(skippedSend.data.antivirus?.analizado, false);

      const skippedAudit = await disabledCluster.dbPool.query(
        `SELECT tipo_evento, resultado, detalle
           FROM public.registros_auditoria
          WHERE id_usuario = 1 AND tipo_evento = 'ANTIVIRUS_OMITIDO'
          ORDER BY id_registro DESC LIMIT 1`,
      );
      assert.equal(skippedAudit.rowCount, 1);
      assert.match(skippedAudit.rows[0].detalle, /INHABILITADO/);
    } finally {
      await liveCluster.stop();
      await disabledCluster.stop();
      avChild.kill("SIGTERM");
    }
  });
});
