import { mkdir, open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pool } from "./database.js";

const ATTACHMENT_MIME_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const PREVIEWABLE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf", ".txt", ".csv"]);

let ensureTablePromise = null;

/**
 * Ensures the PostgreSQL table storing attachment binaries exists so all nodes
 * and distributed instances can serve attachments even across separate hosts.
 */
export async function ensureAttachmentsDataTable() {
  if (!ensureTablePromise) {
    ensureTablePromise = pool.query(
      "SELECT to_regclass('public.adjuntos_datos') AS table_oid",
    ).then(async (res) => {
      if (res.rows[0]?.table_oid) return;
      await pool.query(
        `CREATE TABLE IF NOT EXISTS public.adjuntos_datos (
           id_adjunto BIGINT PRIMARY KEY REFERENCES public.adjuntos(id_adjunto) ON DELETE CASCADE,
           contenido BYTEA NOT NULL,
           fecha_registro TIMESTAMPTZ NOT NULL DEFAULT NOW()
         )`,
      );
    }).catch((error) => {
      ensureTablePromise = null;
      throw error;
    });
  }
  await ensureTablePromise;
}

/**
 * Returns the configured local directory used to store and cache attachments.
 */
export function getAttachmentsDirectory() {
  return resolve(process.env.ATTACHMENTS_DIRECTORY?.trim() || "storage/attachments");
}

function isPathInsideRoot(rootPath, candidatePath) {
  const rel = relative(rootPath, candidatePath);
  return Boolean(rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * Resolves a stored attachment path within storageRoot, rejecting traversal attempts.
 */
function resolveCandidateStoragePath(storageRoot, storedPath) {
  if (!storedPath || typeof storedPath !== "string") return null;
  const candidate = isAbsolute(storedPath) ? resolve(storedPath) : resolve(storageRoot, storedPath);
  return isPathInsideRoot(storageRoot, candidate) ? candidate : null;
}

/**
 * Persists an attachment binary both to PostgreSQL and to the local disk cache
 * within the sender's transaction.
 */
export async function persistAttachment({ client, idAdjunto, storageName, data, storedFilePaths }) {
  await ensureAttachmentsDataTable();
  await client.query(
    `INSERT INTO public.adjuntos_datos (id_adjunto, contenido)
     VALUES ($1, $2)
     ON CONFLICT (id_adjunto) DO UPDATE SET contenido = EXCLUDED.contenido`,
    [idAdjunto, data],
  );

  try {
    const storageRoot = getAttachmentsDirectory();
    await mkdir(storageRoot, { recursive: true });
    const storagePath = resolve(storageRoot, storageName);
    const storageFile = await open(storagePath, "wx", 0o644);
    storedFilePaths.push(storagePath);
    try {
      await storageFile.writeFile(data);
    } finally {
      await storageFile.close();
    }
  } catch (error) {
    // Database storage remains authoritative across instances if local cache fails.
    console.warn("No se pudo guardar copia en disco del anexo:", error.code ?? error.name ?? "Error");
  }
}

/**
 * Loads an attachment binary from the local disk cache or PostgreSQL fallback,
 * caching PostgreSQL payloads back to disk when safe.
 */
export async function resolveAttachmentBinary({ idAdjunto, rutaAlmacenamiento }) {
  const storageRoot = getAttachmentsDirectory();
  await mkdir(storageRoot, { recursive: true }).catch(() => {});
  const candidatePath = resolveCandidateStoragePath(storageRoot, rutaAlmacenamiento);

  if (candidatePath) {
    try {
      const rootRealPath = await realpath(storageRoot);
      const targetRealPath = await realpath(candidatePath);
      if (isPathInsideRoot(rootRealPath, targetRealPath)) {
        const info = await stat(targetRealPath);
        if (info.isFile()) {
          return { buffer: await readFile(targetRealPath), source: "disk" };
        }
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  await ensureAttachmentsDataTable();
  const dbResult = await pool.query(
    `SELECT contenido
     FROM public.adjuntos_datos
     WHERE id_adjunto = $1`,
    [idAdjunto],
  );
  if (dbResult.rowCount === 0) return null;

  const buffer = dbResult.rows[0].contenido;
  if (candidatePath && !isAbsolute(rutaAlmacenamiento)) {
    writeFile(candidatePath, buffer, { flag: "wx", mode: 0o644 }).catch(() => {});
  }
  return { buffer, source: "database" };
}

/**
 * Formats an RFC 5987 Content-Disposition header and determines safe MIME type.
 */
export function buildAttachmentHeaders({ nombreOriginal, extension, inlineRequested }) {
  const normalizedExtension = String(extension ?? "").toLowerCase();
  const contentType = ATTACHMENT_MIME_TYPES[normalizedExtension] ?? "application/octet-stream";
  const allowInline = Boolean(inlineRequested && PREVIEWABLE_EXTENSIONS.has(normalizedExtension));
  const dispositionType = allowInline ? "inline" : "attachment";
  const cleanName = String(nombreOriginal || "anexo").replace(/[\r\n]/g, "_").trim() || "anexo";
  const asciiFallback = cleanName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\;]/g, "_");
  const encodedName = encodeURIComponent(cleanName);

  return {
    contentType,
    contentDisposition: `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
  };
}
