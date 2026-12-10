import { createHash } from "node:crypto";
import { antivirusConfig } from "./config.js";

export class AntivirusThreatError extends Error {
  constructor({ nombreOriginal, extension, size, sha256, amenaza, categoria = null }) {
    super(`El sistema antivirus detectó una amenaza en “${nombreOriginal}” (${amenaza}). El mensaje no fue enviado.`);
    this.name = "AntivirusThreatError";
    this.status = 422;
    this.codigo = "AMENAZA_DETECTADA";
    this.nombreOriginal = nombreOriginal;
    this.extension = extension;
    this.size = size;
    this.sha256 = sha256;
    this.amenaza = amenaza;
    this.categoria = categoria;
  }
}

export class AntivirusUnavailableError extends Error {
  constructor(message = "El sistema antivirus no está disponible en este momento. Por seguridad no se envió el mensaje.") {
    super(message);
    this.name = "AntivirusUnavailableError";
    this.status = 503;
    this.codigo = "ANTIVIRUS_NO_DISPONIBLE";
  }
}

function getScanConfig() {
  const modoRaw = String(process.env.AV_MODO ?? antivirusConfig.rawModo ?? "HABILITADO").trim().toUpperCase();
  const modo = ["HABILITADO", "STUB", "INHABILITADO"].includes(modoRaw) ? modoRaw : "INVALIDO";
  const apiUrl = process.env.AV_API_URL?.trim() || antivirusConfig.apiUrl;
  const apiToken = process.env.AV_API_TOKEN?.trim() || antivirusConfig.apiToken;
  const parsedTimeout = Number.parseInt(process.env.AV_TIMEOUT_MS ?? String(antivirusConfig.timeoutMs), 10);
  const timeoutMs = Number.isFinite(parsedTimeout) ? Math.max(100, Math.min(30000, parsedTimeout)) : antivirusConfig.timeoutMs;
  const parsedRetries = Number.parseInt(process.env.AV_MAX_REINTENTOS ?? String(antivirusConfig.maxRetries), 10);
  const maxRetries = Number.isFinite(parsedRetries) ? Math.max(0, Math.min(5, parsedRetries)) : antivirusConfig.maxRetries;

  return { modo, apiUrl, apiToken, timeoutMs, maxRetries };
}

export function getPublicAntivirusInfo() {
  const cfg = getScanConfig();
  let safeHost = null;
  try {
    safeHost = cfg.apiUrl ? new URL(cfg.apiUrl).origin : null;
  } catch {
    safeHost = null;
  }
  return {
    modo: cfg.modo,
    habilitado: cfg.modo === "HABILITADO" || cfg.modo === "STUB",
    endpointOrigen: safeHost,
    timeoutMs: cfg.timeoutMs,
    maxReintentos: cfg.maxRetries,
  };
}

function isRetryableStatus(status) {
  return status === 429 || status >= 500;
}

function validateScanResponse(payload) {
  if (!payload || typeof payload !== "object") return null;
  const resultado = String(payload.resultado ?? payload.status ?? "").trim().toUpperCase();
  if (resultado === "LIMPIO" || resultado === "CLEAN") {
    return { resultado: "LIMPIO", amenaza: null, categoria: null };
  }
  if (resultado === "AMENAZA" || resultado === "INFECTED" || resultado === "THREAT") {
    const amenaza = typeof payload.amenaza === "string" && payload.amenaza.trim()
      ? payload.amenaza.trim()
      : "Malware.Generic";
    const categoria = typeof payload.categoria === "string" && payload.categoria.trim()
      ? payload.categoria.trim()
      : null;
    return { resultado: "AMENAZA", amenaza, categoria };
  }
  return null;
}

async function scanSingleFile(file, cfg) {
  const sha256 = createHash("sha256").update(file.data).digest("hex");
  const requestBody = JSON.stringify({
    nombreOriginal: file.nombreOriginal,
    extension: file.extension,
    tamanoBytes: file.size,
    sha256,
    contenidoBase64: file.data.toString("base64"),
  });

  const maxAttempts = 1 + cfg.maxRetries;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(cfg.apiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiToken}`,
        },
        body: requestBody,
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });

      if (!response.ok) {
        const err = new AntivirusUnavailableError();
        err.causeCode = `HTTP_${response.status}`;
        if (isRetryableStatus(response.status) && attempt < maxAttempts) {
          lastError = err;
          continue;
        }
        throw err;
      }

      const rawJson = await response.json().catch(() => null);
      const verdict = validateScanResponse(rawJson);
      if (!verdict) {
        // Respuesta inválida o incompleta del antivirus: falla cerrada sin reintento infinito (DS-06.6)
        const err = new AntivirusUnavailableError("El sistema antivirus devolvió una respuesta inválida. Por seguridad no se envió el mensaje.");
        err.causeCode = "RESPUESTA_INVALIDA";
        throw err;
      }

      if (verdict.resultado === "AMENAZA") {
        throw new AntivirusThreatError({
          nombreOriginal: file.nombreOriginal,
          extension: file.extension,
          size: file.size,
          sha256,
          amenaza: verdict.amenaza,
          categoria: verdict.categoria,
        });
      }

      return {
        nombreOriginal: file.nombreOriginal,
        sha256,
        resultado: "LIMPIO",
      };
    } catch (error) {
      if (error instanceof AntivirusThreatError) throw error;
      if (error instanceof AntivirusUnavailableError) {
        lastError = error;
        if (error.causeCode === "RESPUESTA_INVALIDA") break;
        if (attempt < maxAttempts) continue;
        throw error;
      }
      lastError = new AntivirusUnavailableError();
      lastError.causeCode = error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "TIMEOUT"
        : error?.code ?? error?.name ?? "RED";
      if (attempt < maxAttempts) continue;
      throw lastError;
    }
  }

  throw lastError ?? new AntivirusUnavailableError();
}

/**
 * Analiza los adjuntos aprobados por lista negra mediante INT-03 (respeta AV_MODO).
 * En HABILITADO/STUB aplica política fail-closed si falla o detecta amenaza.
 */
export async function scanAttachmentsWithAntivirus(files) {
  const cfg = getScanConfig();
  if (!Array.isArray(files) || files.length === 0) {
    return { modo: cfg.modo, analizado: false, skipped: false, results: [] };
  }

  if (cfg.modo === "INHABILITADO") {
    return { modo: "INHABILITADO", analizado: false, skipped: true, results: [] };
  }

  if (cfg.modo === "INVALIDO" || !cfg.apiUrl || !cfg.apiToken) {
    throw new AntivirusUnavailableError("El servicio antivirus está habilitado pero su configuración es inválida o incompleta.");
  }

  const results = [];
  for (const file of files) {
    results.push(await scanSingleFile(file, cfg));
  }

  return {
    modo: cfg.modo,
    analizado: true,
    skipped: false,
    results,
  };
}

export async function checkAntivirusHealth(timeoutMs = 1500) {
  const cfg = getScanConfig();
  if (cfg.modo === "INHABILITADO") return "disabled";
  if (cfg.modo === "INVALIDO" || !cfg.apiUrl) return "down";

  try {
    const parsed = new URL(cfg.apiUrl);
    const healthUrl = `${parsed.origin}/health`;
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(timeoutMs) });
    return response.ok ? "up" : "down";
  } catch {
    return "down";
  }
}
