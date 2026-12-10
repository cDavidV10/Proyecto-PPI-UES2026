import { createConnection } from "node:net";
import { clamavConfig } from "./config.js";

const STREAM_CHUNK_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 4096;

function writeSocket(socket, chunk) {
  return new Promise((resolve, reject) => {
    socket.write(chunk, (error) => (error ? reject(error) : resolve()));
  });
}

function parseScanResponse(buffer) {
  const response = buffer.toString("utf8").replace(/[\0\r\n]+$/g, "").trim();
  if (!response.startsWith("stream:")) {
    throw new Error("ClamAV devolvió una respuesta no válida.");
  }
  if (response.endsWith(" OK")) return { infected: false };
  if (response.endsWith(" FOUND")) return { infected: true };
  throw new Error("ClamAV no pudo analizar el archivo.");
}

/** Sends a file buffer to clamd with the INSTREAM protocol and waits for its verdict. */
export function scanAttachment(data) {
  if (!clamavConfig.enabled) return Promise.resolve({ infected: false, skipped: true });

  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: clamavConfig.host, port: clamavConfig.port });
    let responseBuffer = Buffer.alloc(0);
    let settled = false;

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(result);
    };

    socket.setTimeout(clamavConfig.timeoutMs, () => {
      const error = new Error("ClamAV excedió el tiempo de análisis.");
      error.code = "CLAMAV_TIMEOUT";
      finish(error);
    });
    socket.on("error", (error) => finish(error));
    socket.on("close", () => {
      if (!settled) finish(new Error("ClamAV cerró la conexión antes de responder."));
    });
    socket.on("data", (chunk) => {
      responseBuffer = Buffer.concat([responseBuffer, chunk]);
      if (responseBuffer.length > MAX_RESPONSE_BYTES) {
        finish(new Error("ClamAV devolvió una respuesta demasiado larga."));
        return;
      }

      const terminator = responseBuffer.indexOf(0);
      if (terminator < 0) return;
      try {
        finish(null, parseScanResponse(responseBuffer.subarray(0, terminator)));
      } catch (error) {
        finish(error);
      }
    });

    socket.once("connect", async () => {
      try {
        await writeSocket(socket, Buffer.from("zINSTREAM\0"));
        for (let offset = 0; offset < data.length; offset += STREAM_CHUNK_BYTES) {
          const chunk = data.subarray(offset, Math.min(offset + STREAM_CHUNK_BYTES, data.length));
          const length = Buffer.alloc(4);
          length.writeUInt32BE(chunk.length);
          await writeSocket(socket, length);
          await writeSocket(socket, chunk);
        }
        await writeSocket(socket, Buffer.alloc(4));
        socket.end();
      } catch (error) {
        finish(error);
      }
    });
  });
}
