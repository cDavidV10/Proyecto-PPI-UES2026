import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { checkAntivirusHealth } from "../server/antivirus.js";
import { appConfig, externalConfig } from "../server/config.js";
import { checkDatabaseConnection, pool } from "../server/database.js";
<<<<<<< HEAD
import { checkIdpHealth, isUuid, syncIdpDirectoryForTargets } from "../server/idp.js";
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
import { checkRedisConnection, publishIntegrationEvent } from "../server/redis.js";

export const healthRouter = Router();
export const integracion = Router();

const notificationSchema = z.object({
  origen: z.string().trim().min(1).max(100),
  asunto: z.string().trim().min(1).max(150),
  cuerpo: z.string().trim().min(1).max(10000),
  destinatario: z.string().trim().min(1).max(180).optional(),
  destinatarios: z.array(z.string().trim().min(1).max(180)).min(1).max(50).optional(),
  clave_idempotencia: z.string().trim().min(1).max(120).optional(),
}).strict().superRefine((payload, ctx) => {
  if (!payload.destinatario && (!payload.destinatarios || payload.destinatarios.length === 0)) {
    ctx.addIssue({
      code: "custom",
      path: ["destinatarios"],
      message: "Indica al menos un destinatario (correo institucional, identificador_externo o id_usuario).",
    });
  }
});

<<<<<<< HEAD
const institutionalMailSchema = z.object({
  para: z.string().trim().min(1).max(180),
  asunto: z.string().trim().min(1).max(150),
  html: z.string().max(40000).optional().default(""),
  texto: z.string().max(10000).optional().default(""),
  origen: z.string().trim().min(1).max(100).optional().default("IDP_CAMPUS"),
  clave_idempotencia: z.string().trim().min(1).max(120).optional(),
}).strict();

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
const userLookupSchema = z.object({
  q: z.string().trim().min(1).max(180),
}).strict();

function applyExternalCors(req, res, next) {
  const allowed = externalConfig.corsOrigins;
  const origin = req.headers.origin;
  if (allowed.includes("*")) {
    res.setHeader("Access-Control-Allow-Origin", "*");
  } else if (origin && allowed.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key");

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  return next();
}

function extractSuppliedApiKey(req) {
  const headerKey = req.headers["x-api-key"];
  if (typeof headerKey === "string" && headerKey.trim()) return headerKey.trim();

  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && /^bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^bearer\s+/i, "").trim();
  }
  return "";
}

function requireExternalApiKey(req, res, next) {
  if (!externalConfig.apiKey) {
    return res.status(503).json({
      message: "La integración externa no tiene EXTERNAL_API_KEY configurada en el entorno.",
    });
  }

  const supplied = extractSuppliedApiKey(req);
  if (!supplied) {
    return res.status(401).json({
      message: "Se requiere autenticación con cabecera X-API-Key o Authorization Bearer.",
    });
  }

  const expectedBuf = Buffer.from(externalConfig.apiKey, "utf8");
  const suppliedBuf = Buffer.from(supplied, "utf8");
  if (expectedBuf.length !== suppliedBuf.length || !timingSafeEqual(expectedBuf, suppliedBuf)) {
    return res.status(401).json({ message: "Clave de integración externa inválida." });
  }
  return next();
}

async function handleHealthCheck(_req, res) {
  let postgresOk = false;
  try {
    postgresOk = await checkDatabaseConnection();
  } catch {
    postgresOk = false;
  }

<<<<<<< HEAD
  const [redisStatus, antivirusStatus, idpStatus] = await Promise.all([
    checkRedisConnection(),
    checkAntivirusHealth(),
    checkIdpHealth(),
=======
  const [redisStatus, antivirusStatus] = await Promise.all([
    checkRedisConnection(),
    checkAntivirusHealth(),
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
  ]);
  const redisText = redisStatus === "disabled" ? "disabled" : redisStatus ? "up" : "down";
  const ok = postgresOk && (redisStatus === "disabled" || redisStatus === true);

  res.setHeader("Cache-Control", "no-store");
  return res.status(ok ? 200 : 503).json({
    ok,
    node: appConfig.nodeName,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    services: {
      postgres: postgresOk ? "up" : "down",
      redis: redisText,
      antivirus: antivirusStatus,
<<<<<<< HEAD
      idp: idpStatus,
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    },
  });
}

healthRouter.use(applyExternalCors);
healthRouter.get("/health", handleHealthCheck);
healthRouter.get("/api/v1/health", handleHealthCheck);

integracion.use(applyExternalCors);
integracion.use(requireExternalApiKey);

integracion.get("/usuarios/buscar", async (req, res) => {
  const parsed = userLookupSchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(422).json({ message: "Proporciona el parámetro de búsqueda q." });
  }

  try {
    const query = parsed.data.q;
<<<<<<< HEAD
    await syncIdpDirectoryForTargets(pool, [query]);
    const numericId = /^[1-9]\d{0,18}$/.test(query) ? query : null;
    const uuidValue = isUuid(query) ? query.toLowerCase() : null;
    const result = await pool.query(
      `SELECT id_usuario::text AS id_usuario,
              identificador_externo,
              idp_id::text AS idp_id,
=======
    const numericId = /^[1-9]\d{0,18}$/.test(query) ? query : null;
    const result = await pool.query(
      `SELECT id_usuario::text AS id_usuario,
              identificador_externo,
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
              nombre_completo,
              correo_institucional,
              rol,
              activo
       FROM public.usuarios
       WHERE lower(correo_institucional) = lower($1)
          OR identificador_externo = $1
          OR ($2::bigint IS NOT NULL AND id_usuario = $2::bigint)
<<<<<<< HEAD
          OR ($3::uuid IS NOT NULL AND idp_id = $3::uuid)
          OR nombre_completo ILIKE '%' || $1 || '%'
       ORDER BY activo DESC, nombre_completo
       LIMIT 20`,
      [query, numericId, uuidValue],
=======
          OR nombre_completo ILIKE '%' || $1 || '%'
       ORDER BY activo DESC, nombre_completo
       LIMIT 20`,
      [query, numericId],
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    );
    return res.status(200).json({ items: result.rows });
  } catch (error) {
    console.error("Error consultando usuarios para integración externa:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo consultar el directorio de usuarios." });
  }
});

async function inspectIdempotentNotification(queryable, claveIdempotencia, expected) {
  const existing = await queryable.query(
    `SELECT m.id_mensaje::text AS id_mensaje,
            m.fecha_envio,
            m.origen_sistema_externo,
            m.asunto,
            m.cuerpo,
            COALESCE(
              array_agg(DISTINCT b.id_usuario::bigint ORDER BY b.id_usuario::bigint)
                FILTER (WHERE b.id_usuario IS NOT NULL),
              ARRAY[]::bigint[]
            ) AS destinatarios_ids
     FROM public.mensajes m
     LEFT JOIN public.entregas_mensaje e ON e.id_mensaje = m.id_mensaje
     LEFT JOIN public.buzones b ON b.id_buzon = e.id_buzon
     WHERE m.clave_idempotencia = $1
     GROUP BY m.id_mensaje, m.fecha_envio, m.origen_sistema_externo, m.asunto, m.cuerpo
     LIMIT 1`,
    [claveIdempotencia],
  );
  if (existing.rowCount !== 1) return null;

  const row = existing.rows[0];
  const existingIds = (row.destinatarios_ids ?? []).map((id) => String(id));
  const expectedIds = [...expected.recipientIds]
    .map((id) => String(id))
    .sort((a, b) => Number(a) - Number(b));
  const sameTargets = existingIds.length === expectedIds.length
    && existingIds.every((id, index) => id === expectedIds[index]);
  const matches = row.origen_sistema_externo === expected.origen
    && row.asunto === expected.asunto
    && row.cuerpo === expected.cuerpo
    && sameTargets;

  return { matches, row };
}

<<<<<<< HEAD
function htmlToReadableText(rawHtml) {
  return String(rawHtml ?? "")
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

async function resolveExternalRecipients(queryable, rawTargets) {
  const emailTargets = rawTargets.map((target) => target.toLowerCase());
  const numericIds = rawTargets.filter((target) => /^[1-9]\d{0,18}$/.test(target));
  const uuidTargets = rawTargets.filter((target) => isUuid(target)).map((target) => target.toLowerCase());

  const usersResult = await queryable.query(
    `SELECT id_usuario::text AS id_usuario,
            idp_id::text AS idp_id,
            identificador_externo,
            lower(correo_institucional) AS correo_institucional
     FROM public.usuarios
     WHERE activo = TRUE
       AND (
         lower(correo_institucional) = ANY($1::text[])
         OR identificador_externo = ANY($2::text[])
         OR id_usuario = ANY($3::bigint[])
         OR idp_id = ANY($4::uuid[])
       )`,
    [emailTargets, rawTargets, numericIds, uuidTargets],
  );

  const matchedUsers = new Map();
  const missingTargets = [];
  for (const target of rawTargets) {
    const normalized = target.toLowerCase();
    const user = usersResult.rows.find(
      (row) => row.correo_institucional === normalized
        || row.identificador_externo === target
        || row.idp_id === normalized
        || row.id_usuario === target,
    );
    if (!user) {
      missingTargets.push(target);
    } else {
      matchedUsers.set(user.id_usuario, user);
    }
  }

  return { matchedUsers, missingTargets };
}

async function deliverExternalNotification({ req, res, origen, asunto, cuerpo, rawTargets, claveIdempotencia }) {
=======
integracion.post("/notificaciones", async (req, res) => {
  if (!req.is("application/json")) {
    return res.status(415).json({ message: "Envía la notificación externa en formato application/json." });
  }

  const parsed = notificationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(422).json({
      message: "Revisa los campos: origen, asunto, cuerpo y destinatario(s).",
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
  }

  const { origen, asunto, cuerpo, destinatario, destinatarios, clave_idempotencia } = parsed.data;
  const rawTargets = [...new Set([
    ...(destinatario ? [destinatario] : []),
    ...(destinatarios ?? []),
  ])];

>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
  if (rawTargets.length > 50) {
    return res.status(422).json({ message: "No puedes enviar una notificación a más de 50 destinatarios por solicitud." });
  }

  let client;
  let resolvedRecipientIds = null;
  try {
<<<<<<< HEAD
    const precheck = await resolveExternalRecipients(pool, rawTargets);
    if (precheck.missingTargets.length > 0) {
      await syncIdpDirectoryForTargets(pool, precheck.missingTargets);
    }

    client = await pool.connect();
    await client.query("BEGIN");

    const { matchedUsers, missingTargets } = await resolveExternalRecipients(client, rawTargets);
=======
    client = await pool.connect();
    await client.query("BEGIN");

    const emailTargets = rawTargets.map((target) => target.toLowerCase());
    const numericIds = rawTargets.filter((target) => /^[1-9]\d{0,18}$/.test(target));

    const usersResult = await client.query(
      `SELECT id_usuario::text AS id_usuario,
              identificador_externo,
              lower(correo_institucional) AS correo_institucional
       FROM public.usuarios
       WHERE activo = TRUE
         AND (
           lower(correo_institucional) = ANY($1::text[])
           OR identificador_externo = ANY($2::text[])
           OR id_usuario = ANY($3::bigint[])
         )`,
      [emailTargets, rawTargets, numericIds],
    );

    const matchedUsers = new Map();
    const missingTargets = [];
    for (const target of rawTargets) {
      const normalized = target.toLowerCase();
      const user = usersResult.rows.find(
        (row) => row.correo_institucional === normalized
          || row.identificador_externo === target
          || row.id_usuario === target,
      );
      if (!user) {
        missingTargets.push(target);
      } else {
        matchedUsers.set(user.id_usuario, user);
      }
    }

>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    if (missingTargets.length > 0) {
      await client.query("ROLLBACK");
      return res.status(422).json({
        message: "Uno o más destinatarios no existen o están inactivos.",
        invalidRecipients: missingTargets,
      });
    }

    const recipientIds = [...matchedUsers.keys()];
    resolvedRecipientIds = recipientIds;

<<<<<<< HEAD
    if (claveIdempotencia) {
      const existingCheck = await inspectIdempotentNotification(client, claveIdempotencia, {
=======
    if (clave_idempotencia) {
      const existingCheck = await inspectIdempotentNotification(client, clave_idempotencia, {
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
        origen,
        asunto,
        cuerpo,
        recipientIds,
      });
      if (existingCheck) {
        await client.query("ROLLBACK");
        if (!existingCheck.matches) {
          return res.status(409).json({
            codigo: "CONFLICTO_IDEMPOTENCIA",
            message: "La clave_idempotencia ya fue utilizada con un contenido o destinatarios diferentes.",
          });
        }
        return res.status(200).json({
          ok: true,
          deduplicated: true,
          id_mensaje: existingCheck.row.id_mensaje,
          origen: existingCheck.row.origen_sistema_externo,
          fecha_envio: existingCheck.row.fecha_envio,
        });
      }
    }

    await client.query(
      `INSERT INTO public.buzones (id_usuario, tipo_buzon)
       SELECT owners.id_usuario, 'ENTRADA'
       FROM unnest($1::bigint[]) AS owners(id_usuario)
       ON CONFLICT (id_usuario, tipo_buzon) DO NOTHING`,
      [recipientIds],
    );

    const messageResult = await client.query(
      `INSERT INTO public.mensajes
         (id_remitente_usuario, origen_sistema_externo, asunto, cuerpo, es_notificacion_externa, clave_idempotencia)
       VALUES (NULL, $1, $2, $3, TRUE, $4)
       RETURNING id_mensaje::text AS id_mensaje, fecha_envio`,
<<<<<<< HEAD
      [origen, asunto, cuerpo, claveIdempotencia ?? null],
=======
      [origen, asunto, cuerpo, clave_idempotencia ?? null],
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    );
    const message = messageResult.rows[0];

    const deliveryResult = await client.query(
      `INSERT INTO public.entregas_mensaje (id_mensaje, id_buzon, rol_participante, estado_lectura)
       SELECT $1, b.id_buzon, 'PARA', 'NO_LEIDO'
       FROM unnest($2::bigint[]) AS targets(id_usuario)
       JOIN public.buzones b
         ON b.id_usuario = targets.id_usuario AND b.tipo_buzon = 'ENTRADA'
       RETURNING id_entrega`,
      [message.id_mensaje, recipientIds],
    );

    await client.query(
      `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
       VALUES (NULL, 'NOTIFICACION_EXTERNA', 'EXITO', $1)`,
      [`id_mensaje=${message.id_mensaje}; origen=${origen}; destinatarios=${deliveryResult.rowCount}`],
    );

    await client.query("COMMIT");

    const realtimePayload = {
      id_mensaje: message.id_mensaje,
      asunto,
      fecha_envio: message.fecha_envio,
      remitente: origen,
      es_notificacion_externa: true,
    };
    for (const recipientId of recipientIds) {
      req.app.locals.io?.to(`user:${recipientId}`).emit("mensaje:nuevo", realtimePayload);
    }

    await publishIntegrationEvent("notificacion_externa", {
      id_mensaje: message.id_mensaje,
      origen,
      asunto,
      destinatarios: recipientIds,
      fecha_envio: message.fecha_envio,
    });

    return res.status(201).json({
      ok: true,
      id_mensaje: message.id_mensaje,
      origen,
      destinatarios: deliveryResult.rowCount,
      fecha_envio: message.fecha_envio,
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
<<<<<<< HEAD
    if (error.code === "23505" && claveIdempotencia) {
      try {
        const concurrentCheck = resolvedRecipientIds
          ? await inspectIdempotentNotification(pool, claveIdempotencia, {
=======
    if (error.code === "23505" && clave_idempotencia) {
      try {
        const concurrentCheck = resolvedRecipientIds
          ? await inspectIdempotentNotification(pool, clave_idempotencia, {
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
              origen,
              asunto,
              cuerpo,
              recipientIds: resolvedRecipientIds,
            })
          : null;
        if (concurrentCheck?.matches) {
          return res.status(200).json({
            ok: true,
            deduplicated: true,
            id_mensaje: concurrentCheck.row.id_mensaje,
            origen: concurrentCheck.row.origen_sistema_externo,
            fecha_envio: concurrentCheck.row.fecha_envio,
          });
        }
      } catch {
        // Fallback to 409 conflict below.
      }
      return res.status(409).json({
        codigo: "CONFLICTO_IDEMPOTENCIA",
        message: "Ya se procesó una notificación con esa clave_idempotencia y distinto contenido.",
      });
    }
    console.error("Error procesando notificación externa:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo procesar la notificación externa." });
  } finally {
    client?.release();
  }
<<<<<<< HEAD
}

integracion.post("/notificaciones", async (req, res) => {
  if (!req.is("application/json")) {
    return res.status(415).json({ message: "Envía la notificación externa en formato application/json." });
  }

  const parsed = notificationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(422).json({
      message: "Revisa los campos: origen, asunto, cuerpo y destinatario(s).",
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
  }

  const { origen, asunto, cuerpo, destinatario, destinatarios, clave_idempotencia } = parsed.data;
  const rawTargets = [...new Set([
    ...(destinatario ? [destinatario] : []),
    ...(destinatarios ?? []),
  ])];

  return deliverExternalNotification({
    req,
    res,
    origen,
    asunto,
    cuerpo,
    rawTargets,
    claveIdempotencia: clave_idempotencia,
  });
});

integracion.post("/correo-institucional", async (req, res) => {
  if (!req.is("application/json")) {
    return res.status(415).json({ message: "Envía el correo institucional en formato application/json." });
  }

  const parsed = institutionalMailSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(422).json({
      message: "Revisa los campos requeridos: para, asunto y texto o html.",
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
  }

  const { para, asunto, html, texto, origen, clave_idempotencia } = parsed.data;
  const cuerpo = (texto.trim() || htmlToReadableText(html)).slice(0, 10000);
  if (!cuerpo) {
    return res.status(422).json({ message: "El contenido de texto o html del correo no puede estar vacío." });
  }

  return deliverExternalNotification({
    req,
    res,
    origen,
    asunto,
    cuerpo,
    rawTargets: [para],
    claveIdempotencia: clave_idempotencia,
  });
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
});
