import express from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { inspectBufferForThreats, scanWithClamd } from "./antivirus-scanner.js";

const AV_PORT = Number.parseInt(process.env.AV_PORT ?? "3310", 10) || 3310;
const AV_HOST = process.env.AV_SERVICE_HOST?.trim() || "127.0.0.1";
const AV_API_TOKEN = process.env.AV_API_TOKEN?.trim() || "";
const CLAMD_HOST = process.env.CLAMD_HOST?.trim() || "";
const CLAMD_PORT = Number.parseInt(process.env.CLAMD_PORT ?? "3310", 10) || 3310;

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "25mb" }));

function hasValidBearerToken(req) {
  if (!AV_API_TOKEN) return false;
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== "string" || !/^bearer\s+/i.test(authHeader)) return false;
  const supplied = authHeader.replace(/^bearer\s+/i, "").trim();
  const a = Buffer.from(AV_API_TOKEN, "utf8");
  const b = Buffer.from(supplied, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

app.get("/health", (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({
    ok: true,
    service: "ues-antivirus-int03",
    engine: CLAMD_HOST ? "clamd+heuristic" : "ues-signature-heuristic",
    timestamp: new Date().toISOString(),
  });
});

app.post("/api/v1/scan", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!AV_API_TOKEN) {
    return res.status(503).json({
      codigo: "ANTIVIRUS_NO_CONFIGURADO",
      message: "El servicio antivirus no tiene AV_API_TOKEN configurado.",
    });
  }
  if (!hasValidBearerToken(req)) {
    return res.status(401).json({
      codigo: "NO_AUTENTICADO",
      message: "Token Bearer inválido para el servicio antivirus.",
    });
  }

  const { nombreOriginal, extension, sha256, contenidoBase64 } = req.body ?? {};
  if (typeof nombreOriginal !== "string" || typeof contenidoBase64 !== "string" || !contenidoBase64) {
    return res.status(400).json({
      codigo: "SOLICITUD_INVALIDA",
      message: "Se requiere nombreOriginal y contenidoBase64 para analizar el archivo.",
    });
  }

  let buffer;
  try {
    buffer = Buffer.from(contenidoBase64, "base64");
  } catch {
    return res.status(400).json({
      codigo: "SOLICITUD_INVALIDA",
      message: "El contenido codificado en base64 no es válido.",
    });
  }

  if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) {
    return res.status(422).json({
      codigo: "TAMANO_INVALIDO",
      message: "El archivo excede los límites permitidos para análisis antivirus.",
    });
  }

  const computedHash = createHash("sha256").update(buffer).digest("hex");
  if (typeof sha256 === "string" && sha256.toLowerCase() !== computedHash) {
    return res.status(400).json({
      codigo: "INTEGRIDAD_INVALIDA",
      message: "El hash SHA-256 no coincide con el archivo recibido.",
    });
  }

  try {
    if (CLAMD_HOST) {
      const clamdResult = await scanWithClamd(buffer, { host: CLAMD_HOST, port: CLAMD_PORT });
      if (clamdResult.status === "AMENAZA") {
        return res.status(200).json({
          ok: true,
          resultado: "AMENAZA",
          amenaza: clamdResult.amenaza,
          categoria: "CLAMAV",
          sha256: computedHash,
          bytes: buffer.length,
          engine: "clamd",
          scannedAt: new Date().toISOString(),
        });
      }
    }

    const staticResult = inspectBufferForThreats({ extension, buffer });
    return res.status(200).json({
      ok: true,
      resultado: staticResult.status,
      amenaza: staticResult.amenaza,
      categoria: staticResult.categoria,
      sha256: staticResult.sha256,
      bytes: buffer.length,
      engine: CLAMD_HOST ? "clamd+heuristic" : "ues-signature-heuristic",
      scannedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Error analizando archivo en antivirus INT-03:", error.message ?? "Error");
    return res.status(503).json({
      codigo: "ANTIVIRUS_NO_DISPONIBLE",
      message: "No se pudo completar el análisis antivirus.",
    });
  }
});

app.use((err, _req, res, _next) => {
  if (err?.type === "entity.too.large" || err?.status === 413) {
    return res.status(413).json({
      codigo: "ARCHIVO_DEMASIADO_GRANDE",
      message: "La carga útil excede el tamaño máximo permitido.",
    });
  }
  return res.status(400).json({
    codigo: "JSON_INVALIDO",
    message: "La solicitud enviada al antivirus no es válida.",
  });
});

app.listen(AV_PORT, AV_HOST, () => {
  console.log(`Servicio Antivirus INT-03 escuchando en ${AV_HOST}:${AV_PORT}`);
});
