import express, { Router } from "express";
import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import { basename, extname } from "node:path";
import { z } from "zod";
import {
  buildAttachmentHeaders,
  ensureAttachmentsDataTable,
  persistAttachment,
  resolveAttachmentBinary,
} from "../server/attachments.js";
import {
  AntivirusThreatError,
  AntivirusUnavailableError,
  scanAttachmentsWithAntivirus,
} from "../server/antivirus.js";
import { pool } from "../server/database.js";
<<<<<<< HEAD
import { syncIdpDirectoryForQuery } from "../server/idp.js";
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
import { loadActiveProhibitedTerms, maskProhibitedTerms } from "../server/moderation.js";
import { requireApiAuth } from "../server/session.js";

export const mensajes = Router();

const booleanQuerySchema = z.enum(["true", "false"]).optional().transform((value) => value === "true");
const searchScopeSchema = z.enum(["general", "entrada", "salida"]);

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).optional(),
  asunto: z.string().trim().max(150).optional(),
  subject: z.string().trim().max(150).optional(),
  cuerpo: z.string().trim().max(200).optional(),
  body: z.string().trim().max(200).optional(),
  ambito: searchScopeSchema.optional(),
  scope: searchScopeSchema.optional(),
  unreadOnly: booleanQuerySchema,
  withAttachments: booleanQuerySchema,
}).strict();

const messageIdSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const mailboxSchema = z.enum(["entrada", "salida"]);
const recipientQuerySchema = z.object({ q: z.string().trim().min(2).max(100) }).strict();
const recipientEmailSchema = z.string().trim().email().max(180).transform((email) => email.toLowerCase());
const groupIdSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHMENT_COUNT = 5;
const MAX_MULTIPART_BYTES = 55 * 1024 * 1024;

class MultipartError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}

function receiveMultipart(req, res, next) {
  express.raw({ type: "multipart/form-data", limit: MAX_MULTIPART_BYTES })(req, res, (error) => {
    if (!error) return next();
    const tooLarge = error.status === 413 || error.type === "entity.too.large";
    return res.status(tooLarge ? 413 : 400).json({
      message: tooLarge ? "El total de archivos no puede superar 50 MB." : "No se pudo leer el formulario de archivos.",
    });
  });
}

function parseMultipartBody(buffer, contentType) {
  const boundaryMatch = /boundary=(?:"([^\"]+)"|([^;\s]+))/i.exec(contentType ?? "");
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
  if (!boundary || boundary.length > 70 || !/^[0-9A-Za-z'()+_,\-./:=?]+$/.test(boundary)) {
    throw new MultipartError("El formulario de archivos no es válido.", 400);
  }

  const marker = Buffer.from(`--${boundary}`);
  const separator = Buffer.from(`\r\n--${boundary}`);
  if (!buffer.subarray(0, marker.length).equals(marker)) {
    throw new MultipartError("El formulario de archivos no es válido.", 400);
  }

  let cursor = marker.length;
  let message;
  const attachments = [];
  let partCount = 0;
  while (cursor <= buffer.length) {
    if (buffer.subarray(cursor, cursor + 2).toString() === "--") {
      cursor += 2;
      if (buffer.subarray(cursor).toString() !== "" && buffer.subarray(cursor).toString() !== "\r\n") {
        throw new MultipartError("El formulario de archivos no es válido.", 400);
      }
      break;
    }
    if (buffer.subarray(cursor, cursor + 2).toString() !== "\r\n") {
      throw new MultipartError("El formulario de archivos no es válido.", 400);
    }
    cursor += 2;
    const headerEnd = buffer.indexOf(Buffer.from("\r\n\r\n"), cursor);
    if (headerEnd < 0 || headerEnd - cursor > 8192) {
      throw new MultipartError("Las cabeceras de un archivo no son válidas.", 400);
    }
    const headers = buffer.subarray(cursor, headerEnd).toString("latin1");
    const disposition = headers.split("\r\n").find((line) => /^content-disposition:/i.test(line));
    const nameMatch = /(?:^|;)\s*name="([^\"]*)"/i.exec(disposition ?? "");
    const filenameMatch = /(?:^|;)\s*filename="((?:\\.|[^\"])*)"/i.exec(disposition ?? "");
    if (!/^content-disposition:\s*form-data/i.test(disposition ?? "") || !nameMatch) {
      throw new MultipartError("El formulario de archivos no es válido.", 400);
    }
    const fieldName = nameMatch[1];
    const dataStart = headerEnd + 4;
    const partEnd = buffer.indexOf(separator, dataStart);
    if (partEnd < 0) throw new MultipartError("El formulario de archivos está incompleto.", 400);
    const data = buffer.subarray(dataStart, partEnd);
    cursor = partEnd + separator.length;
    partCount += 1;
    if (partCount > MAX_ATTACHMENT_COUNT + 1) {
      throw new MultipartError(`Puedes adjuntar hasta ${MAX_ATTACHMENT_COUNT} archivos.`);
    }

    if (filenameMatch) {
      if (fieldName !== "attachments") throw new MultipartError("El formulario contiene un archivo inesperado.", 400);
      const headerName = filenameMatch[1].replace(/\\([\\"])/g, "$1");
      let encodedName = headerName;
      try {
        encodedName = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(headerName, "latin1"));
      } catch {
        // Keep the header text if a client sent a legacy single-byte filename.
      }
      attachments.push({
        originalName: encodedName,
        data,
      });
    } else {
      if (fieldName !== "message" || message !== undefined || data.length > 64 * 1024) {
        throw new MultipartError("El formulario del mensaje no es válido.", 400);
      }
      message = data.toString("utf8");
    }
  }

  if (message === undefined) throw new MultipartError("No se recibieron los datos del mensaje.", 400);
  let fields;
  try {
    fields = JSON.parse(message);
  } catch {
    throw new MultipartError("Los datos del mensaje no tienen un formato válido.", 400);
  }
  return { fields, attachments };
}

function safeAttachmentName(value) {
  const name = basename(String(value ?? "").replace(/\\/g, "/"))
    .replace(/[\u0000-\u001f\u007f]/g, "_")
    .trim();
  if (!name || [...name].length > 255) throw new MultipartError("El nombre de un archivo no es válido.");
  return name;
}

function hasValidFileSignature(extension, data) {
  const startsWith = (...bytes) => data.length >= bytes.length && data.subarray(0, bytes.length).equals(Buffer.from(bytes));
  if (extension === ".pdf") return data.subarray(0, 5).toString() === "%PDF-";
  if (extension === ".png") return startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (extension === ".jpg" || extension === ".jpeg") return startsWith(0xff, 0xd8, 0xff);
  if (extension === ".gif") return data.subarray(0, 6).toString() === "GIF87a" || data.subarray(0, 6).toString() === "GIF89a";
  if (extension === ".webp") return data.subarray(0, 4).toString() === "RIFF" && data.subarray(8, 12).toString() === "WEBP";
  if ([".docx", ".xlsx", ".pptx"].includes(extension)) {
    if (!startsWith(0x50, 0x4b, 0x03, 0x04) || !data.includes(Buffer.from("[Content_Types].xml"))) return false;
    const content = data.toString("latin1");
    const packageEntry = extension === ".docx" ? "word/document.xml"
      : extension === ".xlsx" ? "xl/workbook.xml" : "ppt/presentation.xml";
    return content.includes(packageEntry);
  }
  if (extension === ".txt" || extension === ".csv") {
    if (data.includes(0)) return false;
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(data);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function validateAttachments(files) {
  if (files.length > MAX_ATTACHMENT_COUNT) {
    throw new MultipartError(`Puedes adjuntar hasta ${MAX_ATTACHMENT_COUNT} archivos.`);
  }
  return files.map((file) => {
    const nombreOriginal = safeAttachmentName(file.originalName);
    const extension = extname(nombreOriginal).toLowerCase();
    if (file.data.length < 1) throw new MultipartError(`El archivo “${nombreOriginal}” está vacío.`);
    if (file.data.length > MAX_ATTACHMENT_BYTES) {
      throw new MultipartError(`Cada archivo puede pesar hasta 10 MB. “${nombreOriginal}” excede el límite.`, 413);
    }
    if (!extension || !hasValidFileSignature(extension, file.data)) {
      throw new MultipartError(`El archivo “${nombreOriginal}” tiene una extensión no admitida o un contenido que no coincide.`);
    }
    return { nombreOriginal, extension, size: file.data.length, data: file.data };
  });
}
const sendMessageSchema = z.object({
  to: z.array(recipientEmailSchema).max(50).default([]),
  cc: z.array(recipientEmailSchema).max(50).default([]),
  toGroups: z.array(groupIdSchema).max(50).default([]),
  ccGroups: z.array(groupIdSchema).max(50).default([]),
  subject: z.string().trim().min(1).max(150),
  body: z.string().trim().min(1).max(10000),
}).strict().superRefine((message, context) => {
  const uniqueTo = new Set(message.to);
  const uniqueCc = new Set(message.cc.filter((email) => !uniqueTo.has(email)));
  if (uniqueTo.size + uniqueCc.size > 50) {
    context.addIssue({ code: "custom", path: ["to"], message: "No puedes agregar más de 50 destinatarios." });
  }
  const uniqueToGroups = new Set(message.toGroups);
  const uniqueCcGroups = new Set(message.ccGroups);
  if (uniqueTo.size === 0 && uniqueToGroups.size === 0) {
    context.addIssue({ code: "custom", path: ["to"], message: "Agrega al menos un destinatario principal." });
  }
  if (uniqueToGroups.size + uniqueCcGroups.size > 50) {
    context.addIssue({ code: "custom", path: ["toGroups"], message: "No puedes seleccionar más de 50 grupos." });
  }
});

mensajes.use(requireApiAuth);

mensajes.get("/destinatarios", async (req, res) => {
  const parsed = recipientQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(422).json({ message: "Escribe al menos dos caracteres para buscar destinatarios." });
  }

  try {
<<<<<<< HEAD
    await syncIdpDirectoryForQuery(pool, parsed.data.q);
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    const result = await pool.query(
      `SELECT id_usuario::text AS id_usuario,
              nombre_completo,
              correo_institucional,
              rol
       FROM public.usuarios
       WHERE activo = TRUE
         AND (nombre_completo ILIKE '%' || $1 || '%'
              OR correo_institucional ILIKE '%' || $1 || '%')
       ORDER BY nombre_completo, correo_institucional
       LIMIT 10`,
      [parsed.data.q],
    );
    return res.status(200).json({ items: result.rows });
  } catch (error) {
    console.error("No se pudo buscar destinatarios:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudieron buscar destinatarios. Intenta de nuevo." });
  }
});

mensajes.post("/enviar", receiveMultipart, async (req, res) => {
  let submittedFields = req.body;
  let uploadedFiles = [];
  if (Buffer.isBuffer(req.body)) {
    try {
      ({ fields: submittedFields, attachments: uploadedFiles } = parseMultipartBody(req.body, req.headers["content-type"]));
    } catch (error) {
      return res.status(error.status ?? 400).json({ message: error.message ?? "El formulario de archivos no es válido." });
    }
  }

  let attachments;
  try {
    attachments = validateAttachments(uploadedFiles);
  } catch (error) {
    return res.status(error.status ?? 422).json({ message: error.message ?? "No se pudieron validar los archivos." });
  }

  const parsed = sendMessageSchema.safeParse(submittedFields);
  if (!parsed.success) {
    return res.status(422).json({ message: "Revisa destinatarios, asunto y contenido del mensaje." });
  }

  for (const file of attachments) {
    try {
      const scan = await scanAttachment(file.data);
      if (scan.infected) {
        return res.status(422).json({
          message: `El archivo “${file.nombreOriginal}” se detectó como potencialmente malicioso y no se envió el mensaje.`,
        });
      }
    } catch (error) {
      console.error("No se pudo analizar un adjunto con ClamAV:", error.code ?? error.name ?? "Error");
      return res.status(503).json({
        message: "El servicio de análisis antivirus no está disponible. No se envió el mensaje; intenta de nuevo.",
      });
    }
  }

  const { to, cc, toGroups, ccGroups, subject, body } = parsed.data;
  const uniqueTo = [...new Set(to)];
  const uniqueCc = [...new Set(cc)];
  const uniqueToGroups = [...new Set(toGroups)];
  const uniqueCcGroups = [...new Set(ccGroups)];
  const senderId = req.authenticatedUser.id;
  const storedFilePaths = [];
  let client;
  let transactionCommitted = false;

  try {
    if (attachments.length > 0) await ensureAttachmentsDataTable();
    client = await pool.connect();
    await client.query("BEGIN");

    const senderResult = await client.query(
      "SELECT id_usuario FROM public.usuarios WHERE id_usuario = $1 AND activo = TRUE",
      [senderId],
    );
    if (senderResult.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(401).json({ message: "La cuenta ya no está activa. Inicia sesión nuevamente." });
    }

    const groupIds = [...new Set([...uniqueToGroups, ...uniqueCcGroups])];
    const membersByGroup = new Map(groupIds.map((groupId) => [groupId, []]));
    if (groupIds.length > 0) {
      const groupResult = await client.query(
        `SELECT g.id_grupo::text AS id_grupo,
                lower(u.correo_institucional) AS correo_institucional
         FROM public.grupos_contactos g
         LEFT JOIN public.miembros_grupo mg
           ON mg.id_grupo = g.id_grupo AND mg.id_propietario = g.id_propietario
         LEFT JOIN public.contactos_personales c
           ON c.id_contacto = mg.id_contacto AND c.id_propietario = g.id_propietario
         LEFT JOIN public.usuarios u
           ON u.id_usuario = c.id_usuario_contacto AND u.activo = TRUE
         WHERE g.id_propietario = $1 AND g.id_grupo = ANY($2::bigint[])
         ORDER BY g.id_grupo, lower(u.correo_institucional)`,
        [senderId, groupIds],
      );
      const foundGroups = new Set(groupResult.rows.map((row) => row.id_grupo));
      if (foundGroups.size !== groupIds.length) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "Uno de los grupos seleccionados no existe en tu cuenta." });
      }
      for (const row of groupResult.rows) {
        if (row.correo_institucional) membersByGroup.get(row.id_grupo).push(row.correo_institucional);
      }
    }

    const recipientsByEmail = new Map();
    for (const email of uniqueTo) recipientsByEmail.set(email, { email, role: "PARA" });
    for (const groupId of uniqueToGroups) {
      for (const email of membersByGroup.get(groupId) ?? []) recipientsByEmail.set(email, { email, role: "PARA" });
    }
    for (const email of uniqueCc) {
      if (!recipientsByEmail.has(email)) recipientsByEmail.set(email, { email, role: "CC" });
    }
    for (const groupId of uniqueCcGroups) {
      for (const email of membersByGroup.get(groupId) ?? []) {
        if (!recipientsByEmail.has(email)) recipientsByEmail.set(email, { email, role: "CC" });
      }
    }
    const recipients = [...recipientsByEmail.values()];
    if (!recipients.some((recipient) => recipient.role === "PARA")) {
      await client.query("ROLLBACK");
      return res.status(422).json({ message: "Agrega al menos un integrante válido en Para." });
    }
    if (recipients.length > 50) {
      await client.query("ROLLBACK");
      return res.status(422).json({ message: "Los grupos seleccionados superan el límite de 50 destinatarios únicos." });
    }

    if (attachments.length > 0) {
      const extensionsResult = await client.query(
        `SELECT lower(ltrim(extension, '.')) AS extension
         FROM public.extensiones_prohibidas
         WHERE activa = TRUE`,
      );
      const blockedExtensions = new Set(extensionsResult.rows.map((row) => row.extension));
      const blocked = attachments.find((file) => blockedExtensions.has(file.extension.slice(1)));
      if (blocked) {
        await client.query("ROLLBACK");
        await pool.query(
          `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
           VALUES ($1, 'LISTA_NEGRA_RECHAZO', 'DENEGADO', $2)`,
          [senderId, JSON.stringify({ archivo: blocked.nombreOriginal, extension: blocked.extension, bytes: blocked.size })],
        ).catch(() => {});
        return res.status(422).json({
          codigo: "ARCHIVO_NO_PERMITIDO",
          message: `La extensión ${blocked.extension} está bloqueada por la institución.`,
        });
      }
    }

    const emailList = recipients.map((recipient) => recipient.email);
    const recipientResult = await client.query(
      `SELECT id_usuario::text AS id_usuario,
              lower(correo_institucional) AS correo_institucional
       FROM public.usuarios
       WHERE activo = TRUE
         AND lower(correo_institucional) = ANY($1::text[])`,
      [emailList],
    );
    const userByEmail = new Map(recipientResult.rows.map((user) => [user.correo_institucional, user]));
    const missing = emailList.filter((email) => !userByEmail.has(email));
    if (missing.length > 0) {
      await client.query("ROLLBACK");
      return res.status(422).json({
        message: "Uno o más correos no pertenecen a usuarios activos de la institución.",
        invalidRecipients: missing,
      });
    }

    let antivirusSummary = null;
    if (attachments.length > 0) {
      try {
        antivirusSummary = await scanAttachmentsWithAntivirus(attachments);
      } catch (error) {
        await client.query("ROLLBACK");
        if (error instanceof AntivirusThreatError) {
          await pool.query(
            `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
             VALUES ($1, 'ANTIVIRUS_AMENAZA_DETECTADA', 'DENEGADO', $2)`,
            [
              senderId,
              JSON.stringify({
                archivo: error.nombreOriginal,
                extension: error.extension,
                bytes: error.size,
                amenaza: error.amenaza,
                sha256: error.sha256,
              }),
            ],
          ).catch(() => {});
          return res.status(422).json({
            codigo: "AMENAZA_DETECTADA",
            message: error.message,
            detalle: [{ archivo: error.nombreOriginal, amenaza: error.amenaza }],
          });
        }
        if (error instanceof AntivirusUnavailableError) {
          await pool.query(
            `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
             VALUES ($1, 'ANTIVIRUS_NO_DISPONIBLE', 'ERROR', $2)`,
            [senderId, `motivo=${error.causeCode ?? "NO_DISPONIBLE"}`],
          ).catch(() => {});
          return res.status(503).json({
            codigo: "ANTIVIRUS_NO_DISPONIBLE",
            message: error.message,
          });
        }
        throw error;
      }
    }

    const activeTerms = await loadActiveProhibitedTerms(client);
    const subjectResult = maskProhibitedTerms(subject, activeTerms);
    const bodyResult = maskProhibitedTerms(body, activeTerms);
    if (subjectResult.value.length > 150 || bodyResult.value.length > 10000) {
      await client.query("ROLLBACK");
      return res.status(422).json({ message: "El mensaje excede el límite de caracteres al aplicar el enmascaramiento." });
    }

    const recipientIds = recipients.map((recipient) => userByEmail.get(recipient.email).id_usuario);
    const mailboxOwners = [...new Set([senderId, ...recipientIds])];
    await client.query(
      `INSERT INTO public.buzones (id_usuario, tipo_buzon)
       SELECT owners.id_usuario, mailbox.tipo_buzon
       FROM unnest($1::bigint[]) AS owners(id_usuario)
       CROSS JOIN (VALUES ('ENTRADA'::varchar(10)), ('SALIDA'::varchar(10))) AS mailbox(tipo_buzon)
       ON CONFLICT (id_usuario, tipo_buzon) DO NOTHING`,
      [mailboxOwners],
    );

    const messageResult = await client.query(
      `INSERT INTO public.mensajes (id_remitente_usuario, asunto, cuerpo)
       VALUES ($1, $2, $3)
       RETURNING id_mensaje::text AS id_mensaje, fecha_envio`,
      [senderId, subjectResult.value, bodyResult.value],
    );
    const message = messageResult.rows[0];

    if (attachments.length > 0) {
      for (const file of attachments) {
        const storageName = `${randomUUID()}${file.extension}`;
        const attachmentResult = await client.query(
          `INSERT INTO public.adjuntos
             (id_mensaje, nombre_original, extension, tamano_bytes, ruta_almacenamiento, estado_seguridad)
           VALUES ($1, $2, $3, $4, $5, 'APROBADO')
           RETURNING id_adjunto::text AS id_adjunto`,
          [message.id_mensaje, file.nombreOriginal, file.extension, file.size, storageName],
        );
        await persistAttachment({
          client,
          idAdjunto: attachmentResult.rows[0].id_adjunto,
          storageName,
          data: file.data,
          storedFilePaths,
        });
      }
    }

    const senderDeliveryResult = await client.query(
      `INSERT INTO public.entregas_mensaje
         (id_mensaje, id_buzon, rol_participante, estado_lectura, fecha_lectura)
       SELECT $1, b.id_buzon, 'REMITENTE', 'LEIDO', NOW()
       FROM public.buzones b
       WHERE b.id_usuario = $2 AND b.tipo_buzon = 'SALIDA'
       RETURNING id_entrega`,
      [message.id_mensaje, senderId],
    );
    if (senderDeliveryResult.rowCount !== 1) throw new Error("No se creó la entrega de salida del remitente.");

    const deliveryResult = await client.query(
      `INSERT INTO public.entregas_mensaje
         (id_mensaje, id_buzon, rol_participante, estado_lectura)
       SELECT $1, b.id_buzon, targets.rol_participante, 'NO_LEIDO'
       FROM unnest($2::bigint[], $3::varchar(15)[]) AS targets(id_usuario, rol_participante)
       JOIN public.buzones b
         ON b.id_usuario = targets.id_usuario AND b.tipo_buzon = 'ENTRADA'
       RETURNING id_entrega`,
      [message.id_mensaje, recipientIds, recipients.map((recipient) => recipient.role)],
    );
    if (deliveryResult.rowCount !== recipients.length) throw new Error("No se crearon todas las entregas destinatarias.");

    const avDetail = antivirusSummary
      ? `; antivirus=${antivirusSummary.modo}:${antivirusSummary.analizado ? "LIMPIO" : "OMITIDO"}`
      : "";
    await client.query(
      `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
       VALUES ($1, 'ENVIO_MENSAJE', 'EXITO', $2)`,
      [senderId, `id_mensaje=${message.id_mensaje}; destinatarios=${deliveryResult.rowCount}; adjuntos=${attachments.length}; terminos_enmascarados=${subjectResult.changed || bodyResult.changed}${avDetail}`],
    );

    if (antivirusSummary?.skipped) {
      await client.query(
        `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
         VALUES ($1, 'ANTIVIRUS_OMITIDO', 'EXITO', $2)`,
        [senderId, `id_mensaje=${message.id_mensaje}; modo=INHABILITADO; adjuntos=${attachments.length}`],
      );
    }

    await client.query("COMMIT");
    transactionCommitted = true;
    try {
      const notification = {
        id_mensaje: message.id_mensaje,
        asunto: subjectResult.value,
        fecha_envio: message.fecha_envio,
        remitente: req.authenticatedUser.name,
      };
      for (const recipientId of recipientIds) {
        req.app.locals.io?.to(`user:${recipientId}`).emit("mensaje:nuevo", notification);
      }
    } catch (error) {
      console.error("No se pudo publicar el evento de mensaje nuevo:", error.name ?? "Error");
    }
    return res.status(201).json({
      id_mensaje: message.id_mensaje,
      asunto: subjectResult.value,
      fecha_envio: message.fecha_envio,
      destinatarios: deliveryResult.rowCount,
      adjuntos: attachments.length,
      terminos_enmascarados: subjectResult.changed || bodyResult.changed,
      ...(antivirusSummary
        ? { antivirus: { modo: antivirusSummary.modo, analizado: antivirusSummary.analizado } }
        : {}),
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (!transactionCommitted) {
      await Promise.all(storedFilePaths.map((path) => unlink(path).catch(() => {})));
    }
    console.error("No se pudo enviar el mensaje:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo enviar el mensaje. Intenta de nuevo." });
  } finally {
    client?.release();
  }
});

function toIlikePattern(value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return null;
  return `%${trimmed.replace(/[\\%_]/g, "\\$&")}%`;
}

const MAILBOX_STATS_SQL = `SELECT
  COUNT(*) FILTER (WHERE b.tipo_buzon = 'ENTRADA' AND e.rol_participante IN ('PARA', 'CC'))::int AS entrada_total,
  COUNT(*) FILTER (WHERE b.tipo_buzon = 'ENTRADA' AND e.rol_participante IN ('PARA', 'CC') AND e.estado_lectura = 'NO_LEIDO')::int AS no_leidos,
  COUNT(*) FILTER (WHERE b.tipo_buzon = 'SALIDA' AND e.rol_participante = 'REMITENTE' AND m.id_remitente_usuario = $1)::int AS salida_total,
  COALESCE(SUM(CASE
    WHEN b.tipo_buzon = 'SALIDA' AND e.rol_participante = 'REMITENTE' AND m.id_remitente_usuario = $1
    THEN (
      SELECT COUNT(*)
      FROM public.entregas_mensaje d
      WHERE d.id_mensaje = m.id_mensaje
        AND d.visible = TRUE
        AND d.rol_participante IN ('PARA', 'CC')
    )
    ELSE 0
  END), 0)::int AS destinatarios,
  COUNT(*) FILTER (WHERE (
    $2::text = 'general'
    OR ($2::text = 'entrada' AND b.tipo_buzon = 'ENTRADA' AND e.rol_participante IN ('PARA', 'CC'))
    OR ($2::text = 'salida' AND b.tipo_buzon = 'SALIDA' AND e.rol_participante = 'REMITENTE' AND m.id_remitente_usuario = $1)
  ) AND EXISTS (
    SELECT 1 FROM public.adjuntos a WHERE a.id_mensaje = m.id_mensaje
  ))::int AS con_adjuntos
FROM public.buzones b
JOIN public.usuarios propietario
  ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
WHERE b.id_usuario = $1
  AND e.visible = TRUE
  AND (
    (b.tipo_buzon = 'ENTRADA' AND e.rol_participante IN ('PARA', 'CC'))
    OR (b.tipo_buzon = 'SALIDA' AND e.rol_participante = 'REMITENTE' AND m.id_remitente_usuario = $1)
  )`;

const ENTRADA_FILTERED_SELECT = `SELECT e.id_entrega,
       m.id_mensaje,
       'entrada'::text AS buzon,
       COALESCE(remitente.nombre_completo, m.origen_sistema_externo) AS remitente,
       COALESCE(remitente.correo_institucional, m.origen_sistema_externo) AS correo_remitente,
       m.origen_sistema_externo,
       m.asunto,
       LEFT(m.cuerpo, 220) AS vista_previa,
       m.fecha_envio,
       e.estado_lectura,
       e.rol_participante,
       adjuntos.total::int AS cantidad_adjuntos
FROM public.buzones b
JOIN public.usuarios propietario
  ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
LEFT JOIN public.usuarios remitente ON remitente.id_usuario = m.id_remitente_usuario
LEFT JOIN LATERAL (
  SELECT COUNT(*) AS total
  FROM public.adjuntos a
  WHERE a.id_mensaje = m.id_mensaje
) adjuntos ON TRUE
WHERE b.id_usuario = $1
  AND b.tipo_buzon = 'ENTRADA'
  AND e.visible = TRUE
  AND e.rol_participante IN ('PARA', 'CC')
  AND ($2::text IS NULL
       OR m.asunto ILIKE $2 ESCAPE '\\'
       OR m.cuerpo ILIKE $2 ESCAPE '\\'
       OR COALESCE(remitente.nombre_completo, m.origen_sistema_externo, '') ILIKE $2 ESCAPE '\\'
       OR COALESCE(remitente.correo_institucional, '') ILIKE $2 ESCAPE '\\')
  AND ($3::text IS NULL OR m.asunto ILIKE $3 ESCAPE '\\')
  AND ($4::text IS NULL OR m.cuerpo ILIKE $4 ESCAPE '\\')
  AND ($5::boolean IS NOT TRUE OR e.estado_lectura = 'NO_LEIDO')
  AND ($6::boolean IS NOT TRUE OR adjuntos.total > 0)`;

const SALIDA_FILTERED_SELECT = `SELECT e.id_entrega,
       m.id_mensaje,
       'salida'::text AS buzon,
       COALESCE(remitente.nombre_completo, m.origen_sistema_externo) AS remitente,
       COALESCE(remitente.correo_institucional, m.origen_sistema_externo) AS correo_remitente,
       m.origen_sistema_externo,
       m.asunto,
       LEFT(m.cuerpo, 220) AS vista_previa,
       m.fecha_envio,
       e.estado_lectura,
       e.rol_participante,
       adjuntos.total::int AS cantidad_adjuntos
FROM public.buzones b
JOIN public.usuarios propietario
  ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
LEFT JOIN public.usuarios remitente ON remitente.id_usuario = m.id_remitente_usuario
LEFT JOIN LATERAL (
  SELECT COUNT(*) AS total
  FROM public.adjuntos a
  WHERE a.id_mensaje = m.id_mensaje
) adjuntos ON TRUE
WHERE b.id_usuario = $1
  AND b.tipo_buzon = 'SALIDA'
  AND e.visible = TRUE
  AND e.rol_participante = 'REMITENTE'
  AND m.id_remitente_usuario = $1
  AND ($2::text IS NULL
       OR m.asunto ILIKE $2 ESCAPE '\\'
       OR m.cuerpo ILIKE $2 ESCAPE '\\'
       OR COALESCE(remitente.nombre_completo, m.origen_sistema_externo, '') ILIKE $2 ESCAPE '\\'
       OR COALESCE(remitente.correo_institucional, '') ILIKE $2 ESCAPE '\\'
       OR EXISTS (
         SELECT 1
         FROM public.entregas_mensaje destinatario
         JOIN public.buzones buzon_destinatario ON buzon_destinatario.id_buzon = destinatario.id_buzon
         JOIN public.usuarios usuario_destinatario ON usuario_destinatario.id_usuario = buzon_destinatario.id_usuario
         WHERE destinatario.id_mensaje = m.id_mensaje
           AND destinatario.visible = TRUE
           AND destinatario.rol_participante IN ('PARA', 'CC')
           AND (usuario_destinatario.nombre_completo ILIKE $2 ESCAPE '\\'
                OR usuario_destinatario.correo_institucional ILIKE $2 ESCAPE '\\')
       ))
  AND ($3::text IS NULL OR m.asunto ILIKE $3 ESCAPE '\\')
  AND ($4::text IS NULL OR m.cuerpo ILIKE $4 ESCAPE '\\')
  AND ($5::boolean IS NOT TRUE)
  AND ($6::boolean IS NOT TRUE OR adjuntos.total > 0)`;

function buildFilteredBranchSql(scope) {
  if (scope === "entrada") return ENTRADA_FILTERED_SELECT;
  if (scope === "salida") return SALIDA_FILTERED_SELECT;
  return `${ENTRADA_FILTERED_SELECT}\nUNION ALL\n${SALIDA_FILTERED_SELECT}`;
}

async function handleMailboxListing(req, res, { forcedScope = null } = {}) {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(422).json({ message: "Los filtros o la paginación no son válidos." });
  }

  const {
    page,
    pageSize,
    q,
    asunto,
    subject,
    cuerpo,
    body,
    ambito,
    scope: requestedScope,
    unreadOnly = false,
    withAttachments = false,
  } = parsed.data;

  const scope = forcedScope ?? ambito ?? requestedScope ?? "general";
  const userId = req.authenticatedUser.id;
  const keywordPattern = toIlikePattern(q);
  const subjectPattern = toIlikePattern(asunto || subject);
  const bodyPattern = toIlikePattern(cuerpo || body);
  const effectiveUnreadOnly = scope === "salida" ? false : unreadOnly;
  const offset = (page - 1) * pageSize;

  const filteredCte = `WITH filtered_messages AS (\n${buildFilteredBranchSql(scope)}\n)`;
  const countSql = `${filteredCte}\nSELECT COUNT(*)::int AS total FROM filtered_messages`;
  const itemsSql = `${filteredCte},
paged_messages AS (
  SELECT *
  FROM filtered_messages
  ORDER BY fecha_envio DESC, id_entrega DESC
  LIMIT $7 OFFSET $8
)
SELECT p.id_entrega::text AS id_entrega,
       p.id_mensaje::text AS id_mensaje,
       p.buzon,
       p.remitente,
       p.correo_remitente,
       CASE
         WHEN p.buzon = 'salida' THEN COALESCE(destinatarios.resumen, 'Sin destinatarios')
         ELSE NULL
       END AS destinatarios_resumen,
       CASE
         WHEN p.buzon = 'salida' THEN COALESCE(destinatarios.cantidad, 0)::int
         ELSE 0
       END AS cantidad_destinatarios,
       p.asunto,
       p.vista_previa,
       p.fecha_envio,
       p.estado_lectura,
       p.rol_participante,
       (p.cantidad_adjuntos > 0) AS tiene_adjuntos,
       p.cantidad_adjuntos
FROM paged_messages p
LEFT JOIN LATERAL (
  SELECT string_agg(
           COALESCE(usuario.nombre_completo, p.origen_sistema_externo),
           ', ' ORDER BY lower(COALESCE(usuario.nombre_completo, p.origen_sistema_externo))
         ) AS resumen,
         COUNT(*) AS cantidad
  FROM public.entregas_mensaje entrega_destinatario
  JOIN public.buzones buzon_destinatario ON buzon_destinatario.id_buzon = entrega_destinatario.id_buzon
  LEFT JOIN public.usuarios usuario ON usuario.id_usuario = buzon_destinatario.id_usuario
  WHERE p.buzon = 'salida'
    AND entrega_destinatario.id_mensaje = p.id_mensaje
    AND entrega_destinatario.visible = TRUE
    AND entrega_destinatario.rol_participante IN ('PARA', 'CC')
) destinatarios ON TRUE
ORDER BY p.fecha_envio DESC, p.id_entrega DESC`;

  const filterParams = [
    userId,
    keywordPattern,
    subjectPattern,
    bodyPattern,
    effectiveUnreadOnly,
    withAttachments,
  ];

  try {
    const [statsResult, countResult, itemsResult] = await Promise.all([
      pool.query(MAILBOX_STATS_SQL, [userId, scope]),
      pool.query(countSql, filterParams),
      pool.query(itemsSql, [...filterParams, pageSize, offset]),
    ]);

    const rawStats = statsResult.rows[0];
    const stats = {
      total: scope === "entrada"
        ? rawStats.entrada_total
        : scope === "salida"
          ? rawStats.salida_total
          : rawStats.entrada_total + rawStats.salida_total,
      entrada_total: rawStats.entrada_total,
      salida_total: rawStats.salida_total,
      no_leidos: rawStats.no_leidos,
      destinatarios: rawStats.destinatarios,
      con_adjuntos: rawStats.con_adjuntos,
    };
    const filteredTotal = countResult.rows[0].total;

    return res.status(200).json({
      scope,
      items: itemsResult.rows,
      stats,
      pagination: {
        page,
        pageSize,
        total: filteredTotal,
        totalPages: Math.ceil(filteredTotal / pageSize),
      },
    });
  } catch (error) {
    const label = scope === "salida" ? "la bandeja de salida" : scope === "entrada" ? "la bandeja" : "los mensajes";
    console.error(`No se pudo cargar ${label}:`, error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: `No se pudo cargar ${label}. Intenta de nuevo.` });
  }
}

mensajes.get("/buscar", (req, res) => handleMailboxListing(req, res));

mensajes.get("/entrada", (req, res) => handleMailboxListing(req, res, { forcedScope: "entrada" }));

mensajes.get("/salida", (req, res) => handleMailboxListing(req, res, { forcedScope: "salida" }));

mensajes.get("/entrada/:id", async (req, res) => {
  const id = messageIdSchema.safeParse(req.params.id);
  if (!id.success) return res.status(422).json({ message: "El identificador del mensaje no es válido." });

  try {
    const result = await pool.query(
      `SELECT m.id_mensaje::text AS id_mensaje,
              m.asunto,
              m.cuerpo,
              m.fecha_envio,
              e.estado_lectura,
              e.rol_participante,
              COALESCE(remitente.nombre_completo, m.origen_sistema_externo) AS remitente,
              COALESCE(remitente.correo_institucional, m.origen_sistema_externo) AS correo_remitente
       FROM public.buzones b
       JOIN public.usuarios propietario
         ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
       JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
       JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
       LEFT JOIN public.usuarios remitente ON remitente.id_usuario = m.id_remitente_usuario
       WHERE b.id_usuario = $1
         AND b.tipo_buzon = 'ENTRADA'
         AND e.id_mensaje = $2
         AND e.visible = TRUE
         AND e.rol_participante IN ('PARA', 'CC')
       LIMIT 1`,
      [req.authenticatedUser.id, id.data],
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: "No se encontró el mensaje en tu bandeja." });
    }

    const [recipientsResult, attachmentsResult] = await Promise.all([
      pool.query(
        `SELECT e.rol_participante AS rol,
                COALESCE(u.nombre_completo, m.origen_sistema_externo) AS nombre,
                u.correo_institucional AS correo
         FROM public.entregas_mensaje e
         JOIN public.buzones b ON b.id_buzon = e.id_buzon
         JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
         LEFT JOIN public.usuarios u ON u.id_usuario = b.id_usuario
         WHERE e.id_mensaje = $1
           AND e.visible = TRUE
           AND e.rol_participante IN ('PARA', 'CC')
         ORDER BY CASE e.rol_participante WHEN 'PARA' THEN 1 ELSE 2 END, lower(COALESCE(u.nombre_completo, m.origen_sistema_externo))`,
        [id.data],
      ),
      pool.query(
        `SELECT id_adjunto::text AS id_adjunto,
                nombre_original,
                extension,
                tamano_bytes::text AS tamano_bytes,
                estado_seguridad
         FROM public.adjuntos
         WHERE id_mensaje = $1
         ORDER BY id_adjunto`,
        [id.data],
      ),
    ]);

    return res.status(200).json({
      ...result.rows[0],
      destinatarios: recipientsResult.rows,
      adjuntos: attachmentsResult.rows,
    });
  } catch (error) {
    console.error("No se pudo abrir el mensaje:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo abrir el mensaje. Intenta de nuevo." });
  }
});

mensajes.get("/salida/:id", async (req, res) => {
  const id = messageIdSchema.safeParse(req.params.id);
  if (!id.success) return res.status(422).json({ message: "El identificador del mensaje no es válido." });

  try {
    const result = await pool.query(
      `SELECT m.id_mensaje::text AS id_mensaje,
              m.asunto,
              m.cuerpo,
              m.fecha_envio,
              e.estado_lectura,
              e.rol_participante,
              remitente.nombre_completo AS remitente,
              remitente.correo_institucional AS correo_remitente
       FROM public.buzones b
       JOIN public.usuarios propietario
         ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
       JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
       JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
       JOIN public.usuarios remitente ON remitente.id_usuario = m.id_remitente_usuario
       WHERE b.id_usuario = $1
         AND b.tipo_buzon = 'SALIDA'
         AND e.id_mensaje = $2
         AND e.visible = TRUE
         AND e.rol_participante = 'REMITENTE'
         AND m.id_remitente_usuario = $1
       LIMIT 1`,
      [req.authenticatedUser.id, id.data],
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: "No se encontró el mensaje en tu bandeja de salida." });
    }

    const [recipientsResult, attachmentsResult] = await Promise.all([
      pool.query(
        `SELECT e.rol_participante AS rol,
                u.nombre_completo AS nombre,
                u.correo_institucional AS correo
         FROM public.entregas_mensaje e
         JOIN public.buzones b ON b.id_buzon = e.id_buzon
         JOIN public.usuarios u ON u.id_usuario = b.id_usuario
         WHERE e.id_mensaje = $1
           AND e.visible = TRUE
           AND e.rol_participante IN ('PARA', 'CC')
         ORDER BY CASE e.rol_participante WHEN 'PARA' THEN 1 ELSE 2 END, lower(u.nombre_completo)`,
        [id.data],
      ),
      pool.query(
        `SELECT id_adjunto::text AS id_adjunto,
                nombre_original,
                extension,
                tamano_bytes::text AS tamano_bytes,
                estado_seguridad
         FROM public.adjuntos
         WHERE id_mensaje = $1
         ORDER BY id_adjunto`,
        [id.data],
      ),
    ]);

    return res.status(200).json({
      ...result.rows[0],
      destinatarios: recipientsResult.rows,
      adjuntos: attachmentsResult.rows,
    });
  } catch (error) {
    console.error("No se pudo abrir el mensaje enviado:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo abrir el mensaje enviado. Intenta de nuevo." });
  }
});

mensajes.delete("/:mailbox/:id", async (req, res) => {
  const mailbox = mailboxSchema.safeParse(req.params.mailbox);
  const id = messageIdSchema.safeParse(req.params.id);
  if (!mailbox.success || !id.success) {
    return res.status(422).json({ message: "La bandeja o el identificador del mensaje no son válidos." });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE public.entregas_mensaje e
       SET visible = FALSE
       FROM public.buzones b
       JOIN public.usuarios propietario
         ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
       WHERE e.id_buzon = b.id_buzon
         AND b.id_usuario = $1
         AND b.tipo_buzon = CASE $3::text WHEN 'entrada' THEN 'ENTRADA' ELSE 'SALIDA' END
         AND e.id_mensaje = $2
         AND e.visible = TRUE
         AND (($3::text = 'entrada' AND e.rol_participante IN ('PARA', 'CC'))
              OR ($3::text = 'salida' AND e.rol_participante = 'REMITENTE'))
       RETURNING e.id_mensaje::text AS id_mensaje`,
      [req.authenticatedUser.id, id.data, mailbox.data],
    );
    if (result.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No se encontró el mensaje en tu bandeja." });
    }

    await client.query(
      `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
       VALUES ($1, 'ELIMINAR_MENSAJE', 'EXITO', $2)`,
      [req.authenticatedUser.id, `id_mensaje=${id.data}; buzon=${mailbox.data}`],
    );
    await client.query("COMMIT");
    return res.status(204).end();
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("No se pudo eliminar el mensaje:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo eliminar el mensaje. Intenta de nuevo." });
  } finally {
    client?.release();
  }
});

mensajes.get("/:mailbox/:id/anexos/:attachmentId", async (req, res) => {
  const mailbox = mailboxSchema.safeParse(req.params.mailbox);
  const id = messageIdSchema.safeParse(req.params.id);
  const attachmentId = messageIdSchema.safeParse(req.params.attachmentId);
  if (!mailbox.success || !id.success || !attachmentId.success) {
    return res.status(422).json({ message: "La solicitud del anexo no es válida." });
  }

  try {
    const result = await pool.query(
      `SELECT a.id_adjunto::text AS id_adjunto,
              a.nombre_original,
              a.extension,
              a.ruta_almacenamiento
       FROM public.adjuntos a
       JOIN public.entregas_mensaje e ON e.id_mensaje = a.id_mensaje
       JOIN public.buzones b ON b.id_buzon = e.id_buzon
       JOIN public.usuarios propietario
         ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
       WHERE a.id_adjunto = $1
         AND a.id_mensaje = $2
         AND a.estado_seguridad = 'APROBADO'
         AND b.id_usuario = $3
         AND b.tipo_buzon = CASE $4::text WHEN 'entrada' THEN 'ENTRADA' ELSE 'SALIDA' END
         AND e.visible = TRUE
         AND (($4::text = 'entrada' AND e.rol_participante IN ('PARA', 'CC'))
              OR ($4::text = 'salida' AND e.rol_participante = 'REMITENTE'))
       LIMIT 1`,
      [attachmentId.data, id.data, req.authenticatedUser.id, mailbox.data],
    );
    if (result.rowCount === 0) {
      return res.status(404).json({ message: "No se encontró un anexo disponible para este mensaje." });
    }

    const row = result.rows[0];
    const resolved = await resolveAttachmentBinary({
      idAdjunto: row.id_adjunto,
      rutaAlmacenamiento: row.ruta_almacenamiento,
    });
    if (!resolved) {
      return res.status(404).json({ message: "No se encontró el archivo solicitado." });
    }

    const inlineRequested = req.query.disposicion === "inline" || req.query.inline === "1" || req.query.inline === "true";
    const { contentType, contentDisposition } = buildAttachmentHeaders({
      nombreOriginal: row.nombre_original,
      extension: row.extension,
      inlineRequested,
    });

    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Disposition", contentDisposition);
    res.setHeader("Content-Length", String(resolved.buffer.length));
    return res.status(200).send(resolved.buffer);
  } catch (error) {
    console.error("No se pudo descargar el anexo:", error.code ?? error.name ?? "Error");
    return res.status(404).json({ message: "No se encontró el archivo solicitado." });
  }
});

mensajes.post("/entrada/:id/leer", async (req, res) => {
  const id = messageIdSchema.safeParse(req.params.id);
  if (!id.success) return res.status(422).json({ message: "El identificador del mensaje no es válido." });

  try {
    const result = await pool.query(
      `UPDATE public.entregas_mensaje e
       SET estado_lectura = 'LEIDO',
           fecha_lectura = COALESCE(e.fecha_lectura, NOW())
       FROM public.buzones b
       JOIN public.usuarios propietario
         ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
       WHERE e.id_buzon = b.id_buzon
         AND b.id_usuario = $1
         AND b.tipo_buzon = 'ENTRADA'
         AND e.id_mensaje = $2
         AND e.visible = TRUE
         AND e.rol_participante IN ('PARA', 'CC')
       RETURNING e.id_entrega::text AS id_entrega`,
      [req.authenticatedUser.id, id.data],
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ message: "No se encontró el mensaje en tu bandeja." });
    }
    return res.status(200).json({ leido: true });
  } catch (error) {
    console.error("No se pudo marcar el mensaje como leído:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo actualizar el mensaje. Intenta de nuevo." });
  }
});
