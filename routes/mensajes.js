import { Router } from "express";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { pool } from "../server/database.js";
import { requireApiAuth } from "../server/session.js";

export const mensajes = Router();

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  q: z.string().trim().max(100).optional(),
  unreadOnly: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
  withAttachments: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
}).strict();

const messageIdSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const mailboxSchema = z.enum(["entrada", "salida"]);
const recipientQuerySchema = z.object({ q: z.string().trim().min(2).max(100) }).strict();
const recipientEmailSchema = z.string().trim().email().max(180).transform((email) => email.toLowerCase());
const groupIdSchema = z.string().regex(/^[1-9]\d{0,18}$/);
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

function normalizedTextWithOffsets(value) {
  let normalized = "";
  const starts = [];
  const ends = [];

  for (let offset = 0; offset < value.length;) {
    const character = String.fromCodePoint(value.codePointAt(offset));
    const nextOffset = offset + character.length;
    const folded = character.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es-SV");
    for (const foldedCharacter of folded) {
      if (/\s/u.test(foldedCharacter)) {
        if (normalized.endsWith(" ")) {
          ends[ends.length - 1] = nextOffset;
        } else {
          normalized += " ";
          starts.push(offset);
          ends.push(nextOffset);
        }
        continue;
      }
      normalized += foldedCharacter;
      for (let index = 0; index < foldedCharacter.length; index += 1) {
        starts.push(offset);
        ends.push(nextOffset);
      }
    }
    offset = nextOffset;
  }

  return { normalized, starts, ends };
}

function maskProhibitedTerms(value, terms) {
  const mappedText = normalizedTextWithOffsets(value);
  const spans = [];
  const orderedTerms = terms
    .map((term) => ({ ...term, pattern: normalizedTextWithOffsets(term.termino.trim()).normalized.trim() }))
    .filter((term) => term.pattern.length > 0)
    .sort((left, right) => right.pattern.length - left.pattern.length);

  for (const term of orderedTerms) {
    const escapedPattern = term.pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
    const matcher = new RegExp(`(?<![\\p{L}\\p{N}])${escapedPattern}(?![\\p{L}\\p{N}])`, "gu");
    for (const match of mappedText.normalized.matchAll(matcher)) {
      const start = mappedText.starts[match.index];
      const end = mappedText.ends[match.index + match[0].length - 1];
      if (start === undefined || end === undefined) continue;
      if (spans.some((span) => start < span.end && end > span.start)) continue;
      spans.push({ start, end, mask: term.mascara || "****" });
    }
  }

  let masked = value;
  for (const span of spans.sort((left, right) => right.start - left.start)) {
    masked = `${masked.slice(0, span.start)}${span.mask}${masked.slice(span.end)}`;
  }
  return { value: masked, changed: spans.length > 0 };
}

mensajes.use(requireApiAuth);

mensajes.get("/destinatarios", async (req, res) => {
  const parsed = recipientQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(422).json({ message: "Escribe al menos dos caracteres para buscar destinatarios." });
  }

  try {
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

mensajes.post("/enviar", async (req, res) => {
  const parsed = sendMessageSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(422).json({ message: "Revisa destinatarios, asunto y contenido del mensaje." });
  }

  const { to, cc, toGroups, ccGroups, subject, body } = parsed.data;
  const uniqueTo = [...new Set(to)];
  const uniqueCc = [...new Set(cc)];
  const uniqueToGroups = [...new Set(toGroups)];
  const uniqueCcGroups = [...new Set(ccGroups)];
  const senderId = req.authenticatedUser.id;
  let client;

  try {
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

    const termsResult = await client.query(
      `SELECT termino, mascara
       FROM public.terminos_prohibidos
       WHERE activo = TRUE
       ORDER BY char_length(termino) DESC`,
    );
    const subjectResult = maskProhibitedTerms(subject, termsResult.rows);
    const bodyResult = maskProhibitedTerms(body, termsResult.rows);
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

    await client.query(
      `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
       VALUES ($1, 'ENVIO_MENSAJE', 'EXITO', $2)`,
      [senderId, `id_mensaje=${message.id_mensaje}; destinatarios=${deliveryResult.rowCount}; terminos_enmascarados=${subjectResult.changed || bodyResult.changed}`],
    );

    await client.query("COMMIT");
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
      terminos_enmascarados: subjectResult.changed || bodyResult.changed,
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("No se pudo enviar el mensaje:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo enviar el mensaje. Intenta de nuevo." });
  } finally {
    client?.release();
  }
});

mensajes.get("/entrada", async (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(422).json({ message: "Los filtros o la paginación no son válidos." });
  }

  const { page, pageSize, q, unreadOnly = false, withAttachments = false } = parsed.data;
  const userId = req.authenticatedUser.id;
  const search = q || null;
  const offset = (page - 1) * pageSize;

  try {
    const statsResult = await pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE e.estado_lectura = 'NO_LEIDO')::int AS no_leidos,
              COUNT(*) FILTER (
                WHERE EXISTS (
                  SELECT 1 FROM public.adjuntos a WHERE a.id_mensaje = m.id_mensaje
                )
              )::int AS con_adjuntos
       FROM public.buzones b
       JOIN public.usuarios propietario
         ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
       JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
       JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
       WHERE b.id_usuario = $1
         AND b.tipo_buzon = 'ENTRADA'
         AND e.visible = TRUE
         AND e.rol_participante IN ('PARA', 'CC')`,
      [userId],
    );

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total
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
              OR m.asunto ILIKE '%' || $2 || '%'
              OR m.cuerpo ILIKE '%' || $2 || '%'
              OR COALESCE(remitente.nombre_completo, m.origen_sistema_externo, '') ILIKE '%' || $2 || '%'
              OR COALESCE(remitente.correo_institucional, '') ILIKE '%' || $2 || '%')
         AND ($3::boolean IS NOT TRUE OR e.estado_lectura = 'NO_LEIDO')
         AND ($4::boolean IS NOT TRUE OR adjuntos.total > 0)`,
      [userId, search, unreadOnly, withAttachments],
    );

    const itemsResult = await pool.query(
      `SELECT e.id_entrega::text AS id_entrega,
              m.id_mensaje::text AS id_mensaje,
              COALESCE(remitente.nombre_completo, m.origen_sistema_externo) AS remitente,
              COALESCE(remitente.correo_institucional, m.origen_sistema_externo) AS correo_remitente,
              m.asunto,
              LEFT(m.cuerpo, 220) AS vista_previa,
              m.fecha_envio,
              e.estado_lectura,
              e.rol_participante,
              (adjuntos.total > 0) AS tiene_adjuntos,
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
              OR m.asunto ILIKE '%' || $2 || '%'
              OR m.cuerpo ILIKE '%' || $2 || '%'
              OR COALESCE(remitente.nombre_completo, m.origen_sistema_externo, '') ILIKE '%' || $2 || '%'
              OR COALESCE(remitente.correo_institucional, '') ILIKE '%' || $2 || '%')
         AND ($3::boolean IS NOT TRUE OR e.estado_lectura = 'NO_LEIDO')
         AND ($4::boolean IS NOT TRUE OR adjuntos.total > 0)
       ORDER BY m.fecha_envio DESC, e.id_entrega DESC
       LIMIT $5 OFFSET $6`,
      [userId, search, unreadOnly, withAttachments, pageSize, offset],
    );

    const stats = statsResult.rows[0];
    const filteredTotal = countResult.rows[0].total;
    return res.status(200).json({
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
    console.error("No se pudo cargar la bandeja:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar la bandeja. Intenta de nuevo." });
  }
});

mensajes.get("/salida", async (req, res) => {
  const parsed = listQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(422).json({ message: "Los filtros o la paginación no son válidos." });
  }

  const { page, pageSize, q, withAttachments = false } = parsed.data;
  const userId = req.authenticatedUser.id;
  const search = q || null;
  const offset = (page - 1) * pageSize;

  try {
    const statsResult = await pool.query(
      `SELECT COUNT(*)::int AS total,
              COALESCE(SUM(destinatarios.cantidad), 0)::int AS destinatarios,
              COUNT(*) FILTER (
                WHERE EXISTS (
                  SELECT 1 FROM public.adjuntos a WHERE a.id_mensaje = m.id_mensaje
                )
              )::int AS con_adjuntos
       FROM public.buzones b
       JOIN public.usuarios propietario
         ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
       JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
       JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS cantidad
         FROM public.entregas_mensaje destinatario
         WHERE destinatario.id_mensaje = m.id_mensaje
           AND destinatario.visible = TRUE
           AND destinatario.rol_participante IN ('PARA', 'CC')
       ) destinatarios ON TRUE
       WHERE b.id_usuario = $1
         AND b.tipo_buzon = 'SALIDA'
         AND e.visible = TRUE
         AND e.rol_participante = 'REMITENTE'
         AND m.id_remitente_usuario = $1`,
      [userId],
    );

    const countResult = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM public.buzones b
       JOIN public.usuarios propietario
         ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
       JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
       JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
       WHERE b.id_usuario = $1
         AND b.tipo_buzon = 'SALIDA'
         AND e.visible = TRUE
         AND e.rol_participante = 'REMITENTE'
         AND m.id_remitente_usuario = $1
         AND ($2::text IS NULL
              OR m.asunto ILIKE '%' || $2 || '%'
              OR m.cuerpo ILIKE '%' || $2 || '%'
              OR EXISTS (
                SELECT 1
                FROM public.entregas_mensaje destinatario
                JOIN public.buzones buzon_destinatario ON buzon_destinatario.id_buzon = destinatario.id_buzon
                JOIN public.usuarios usuario_destinatario ON usuario_destinatario.id_usuario = buzon_destinatario.id_usuario
                WHERE destinatario.id_mensaje = m.id_mensaje
                  AND destinatario.visible = TRUE
                  AND destinatario.rol_participante IN ('PARA', 'CC')
                  AND (usuario_destinatario.nombre_completo ILIKE '%' || $2 || '%'
                       OR usuario_destinatario.correo_institucional ILIKE '%' || $2 || '%')
              ))
         AND ($3::boolean IS NOT TRUE OR EXISTS (
           SELECT 1 FROM public.adjuntos a WHERE a.id_mensaje = m.id_mensaje
         ))`,
      [userId, search, withAttachments],
    );

    const itemsResult = await pool.query(
      `SELECT e.id_entrega::text AS id_entrega,
              m.id_mensaje::text AS id_mensaje,
              COALESCE(remitente.nombre_completo, m.origen_sistema_externo) AS remitente,
              COALESCE(remitente.correo_institucional, m.origen_sistema_externo) AS correo_remitente,
              COALESCE(destinatarios.resumen, 'Sin destinatarios') AS destinatarios_resumen,
              destinatarios.cantidad::int AS cantidad_destinatarios,
              m.asunto,
              LEFT(m.cuerpo, 220) AS vista_previa,
              m.fecha_envio,
              e.estado_lectura,
              e.rol_participante,
              (adjuntos.total > 0) AS tiene_adjuntos,
              adjuntos.total::int AS cantidad_adjuntos
       FROM public.buzones b
       JOIN public.usuarios propietario
         ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
       JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
       JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
       LEFT JOIN public.usuarios remitente ON remitente.id_usuario = m.id_remitente_usuario
       LEFT JOIN LATERAL (
         SELECT string_agg(
                  COALESCE(usuario.nombre_completo, m.origen_sistema_externo),
                  ', ' ORDER BY lower(COALESCE(usuario.nombre_completo, m.origen_sistema_externo))
                ) AS resumen,
                COUNT(*) AS cantidad
         FROM public.entregas_mensaje entrega_destinatario
         JOIN public.buzones buzon_destinatario ON buzon_destinatario.id_buzon = entrega_destinatario.id_buzon
         LEFT JOIN public.usuarios usuario ON usuario.id_usuario = buzon_destinatario.id_usuario
         WHERE entrega_destinatario.id_mensaje = m.id_mensaje
           AND entrega_destinatario.visible = TRUE
           AND entrega_destinatario.rol_participante IN ('PARA', 'CC')
       ) destinatarios ON TRUE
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
              OR m.asunto ILIKE '%' || $2 || '%'
              OR m.cuerpo ILIKE '%' || $2 || '%'
              OR EXISTS (
                SELECT 1
                FROM public.entregas_mensaje destinatario
                JOIN public.buzones buzon_destinatario ON buzon_destinatario.id_buzon = destinatario.id_buzon
                JOIN public.usuarios usuario_destinatario ON usuario_destinatario.id_usuario = buzon_destinatario.id_usuario
                WHERE destinatario.id_mensaje = m.id_mensaje
                  AND destinatario.visible = TRUE
                  AND destinatario.rol_participante IN ('PARA', 'CC')
                  AND (usuario_destinatario.nombre_completo ILIKE '%' || $2 || '%'
                       OR usuario_destinatario.correo_institucional ILIKE '%' || $2 || '%')
              ))
         AND ($3::boolean IS NOT TRUE OR EXISTS (
           SELECT 1 FROM public.adjuntos a WHERE a.id_mensaje = m.id_mensaje
         ))
       ORDER BY m.fecha_envio DESC, e.id_entrega DESC
       LIMIT $4 OFFSET $5`,
      [userId, search, withAttachments, pageSize, offset],
    );

    const stats = statsResult.rows[0];
    const filteredTotal = countResult.rows[0].total;
    return res.status(200).json({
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
    console.error("No se pudo cargar la bandeja de salida:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar la bandeja de salida. Intenta de nuevo." });
  }
});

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
      `SELECT a.nombre_original, a.ruta_almacenamiento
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

    const storageRoot = resolve(process.env.ATTACHMENTS_DIRECTORY?.trim() || "storage/attachments");
    const storedPath = result.rows[0].ruta_almacenamiento;
    const targetPath = isAbsolute(storedPath) ? resolve(storedPath) : resolve(storageRoot, storedPath);
    const rootRealPath = await realpath(storageRoot);
    const targetRealPath = await realpath(targetPath);
    const relativePath = relative(rootRealPath, targetRealPath);
    if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
      return res.status(404).json({ message: "No se encontró el archivo solicitado." });
    }
    const fileInfo = await stat(targetRealPath);
    if (!fileInfo.isFile()) return res.status(404).json({ message: "No se encontró el archivo solicitado." });

    res.setHeader("Cache-Control", "private, no-store");
    return res.download(targetRealPath, result.rows[0].nombre_original, (error) => {
      if (error && !res.headersSent) {
        res.status(404).json({ message: "No se pudo descargar el anexo." });
      }
    });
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
