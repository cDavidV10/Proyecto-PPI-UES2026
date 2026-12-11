import { Router } from "express";
import { z } from "zod";
import { checkAntivirusHealth, getPublicAntivirusInfo } from "../server/antivirus.js";
import { checkDatabaseConnection, pool } from "../server/database.js";
<<<<<<< HEAD
import { checkIdpHealth, getIdpPublicInfo, IdpUnavailableError, syncIdpDirectoryAll } from "../server/idp.js";
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
import { checkRedisConnection } from "../server/redis.js";
import { requireApiAuth } from "../server/session.js";

export const admin = Router();

admin.use(requireApiAuth);
admin.use(async (req, res, next) => {
  if (req.authenticatedUser.role !== "ADMINISTRADOR") {
    await pool.query(
      `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
       VALUES ($1, 'ADMIN_ACCESO_DENEGADO', 'DENEGADO', $2)`,
      [req.authenticatedUser.id, `${req.method} ${req.originalUrl}`],
    ).catch(() => {});
    return res.status(403).json({
      codigo: "SIN_PERMISO",
      message: "Esta sección está disponible solo para administradores.",
    });
  }
  return next();
});

const idSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const extensionPattern = /^\.[a-z0-9]+(?:[._+-][a-z0-9]+)*$/;
const extensionInputSchema = z.string().trim().toLowerCase()
  .transform((value) => value.startsWith(".") ? value : `.${value}`)
  .pipe(z.string().min(2).max(25).regex(extensionPattern));
const extensionSchema = z.object({
  extension: extensionInputSchema,
  motivo: z.string().trim().max(250).optional().default(""),
}).strict();
const extensionStatusSchema = z.object({ activa: z.boolean() }).strict();
const termSchema = z.object({
  termino: z.string().trim().min(1).max(100).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value)),
  mascara: z.string().trim().min(1).max(100).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value)),
}).strict();
const termStatusSchema = z.object({ activo: z.boolean() }).strict();
const reportDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
});
const reportQuerySchema = z.object({ desde: reportDateSchema, hasta: reportDateSchema }).strict();

function invalid(res, message) {
  return res.status(422).json({ message });
}

async function logAdminChange(client, userId, event, detail) {
  await client.query(
    `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
     VALUES ($1, $2, 'EXITO', $3)`,
    [userId, event, detail],
  );
}

async function extensionExists(client, extension, exceptId) {
  const result = await client.query(
    `SELECT 1
     FROM public.extensiones_prohibidas
     WHERE lower(ltrim(extension, '.')) = lower(ltrim($1, '.'))
       AND ($2::bigint IS NULL OR id_extension <> $2::bigint)
     LIMIT 1`,
    [extension, exceptId ?? null],
  );
  return result.rowCount > 0;
}

async function termExists(client, term, exceptId) {
  const result = await client.query(
    `SELECT 1
     FROM public.terminos_prohibidos
     WHERE lower(termino) = lower($1)
       AND ($2::bigint IS NULL OR id_termino <> $2::bigint)
     LIMIT 1`,
    [term, exceptId ?? null],
  );
  return result.rowCount > 0;
}

async function lockTerm(client, term) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext(lower($1))::bigint)", [term]);
}

admin.get("/extensiones", async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT id_extension::text AS id_extension,
              extension,
              COALESCE(motivo, '') AS motivo,
              activa,
              fecha_creacion
       FROM public.extensiones_prohibidas
       ORDER BY activa DESC, lower(extension), id_extension`,
    );
    return res.status(200).json({ items: result.rows });
  } catch (error) {
    console.error("No se pudieron cargar las extensiones prohibidas:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar la lista de extensiones." });
  }
});

admin.post("/extensiones", async (req, res) => {
  const parsed = extensionSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, "Escribe una extensión válida y una descripción de hasta 250 caracteres.");

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    if (await extensionExists(client, parsed.data.extension)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "Esa extensión ya está registrada." });
    }
    const result = await client.query(
      `INSERT INTO public.extensiones_prohibidas (extension, motivo)
       VALUES ($1, NULLIF($2, ''))
       RETURNING id_extension::text AS id_extension, extension, COALESCE(motivo, '') AS motivo, activa`,
      [parsed.data.extension, parsed.data.motivo],
    );
    await logAdminChange(client, req.authenticatedUser.id, "ADMIN_EXTENSION_CREATE", `extension=${parsed.data.extension}`);
    await client.query("COMMIT");
    return res.status(201).json(result.rows[0]);
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ message: "Esa extensión ya está registrada." });
    console.error("No se pudo agregar la extensión:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo agregar la extensión." });
  } finally {
    client?.release();
  }
});

admin.put("/extensiones/:id", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  const parsed = extensionSchema.safeParse(req.body);
  if (!id.success || !parsed.success) return invalid(res, "Revisa el identificador, la extensión y su descripción.");

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    if (await extensionExists(client, parsed.data.extension, id.data)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "Ya existe otra regla para esa extensión." });
    }
    const result = await client.query(
      `UPDATE public.extensiones_prohibidas
       SET extension = $2, motivo = NULLIF($3, '')
       WHERE id_extension = $1
       RETURNING id_extension::text AS id_extension, extension, COALESCE(motivo, '') AS motivo, activa`,
      [id.data, parsed.data.extension, parsed.data.motivo],
    );
    if (result.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No se encontró esa extensión." });
    }
    await logAdminChange(client, req.authenticatedUser.id, "ADMIN_EXTENSION_UPDATE", `extension=${parsed.data.extension}`);
    await client.query("COMMIT");
    return res.status(200).json(result.rows[0]);
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ message: "Ya existe otra regla para esa extensión." });
    console.error("No se pudo actualizar la extensión:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo actualizar la extensión." });
  } finally {
    client?.release();
  }
});

admin.patch("/extensiones/:id/estado", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  const parsed = extensionStatusSchema.safeParse(req.body);
  if (!id.success || !parsed.success) return invalid(res, "La solicitud para cambiar el estado no es válida.");

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE public.extensiones_prohibidas
       SET activa = $2
       WHERE id_extension = $1
       RETURNING id_extension::text AS id_extension, extension, COALESCE(motivo, '') AS motivo, activa`,
      [id.data, parsed.data.activa],
    );
    if (result.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No se encontró esa extensión." });
    }
    const item = result.rows[0];
    await logAdminChange(
      client,
      req.authenticatedUser.id,
      "ADMIN_EXTENSION_STATUS",
      `extension=${item.extension}; activa=${item.activa}`,
    );
    await client.query("COMMIT");
    return res.status(200).json(item);
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("No se pudo cambiar el estado de la extensión:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cambiar el estado de la extensión." });
  } finally {
    client?.release();
  }
});

admin.delete("/extensiones/:id", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return invalid(res, "El identificador de la extensión no es válido.");

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await client.query(
      `DELETE FROM public.extensiones_prohibidas
       WHERE id_extension = $1
       RETURNING extension`,
      [id.data],
    );
    if (result.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No se encontró esa extensión." });
    }
    await logAdminChange(client, req.authenticatedUser.id, "ADMIN_EXTENSION_DELETE", `extension=${result.rows[0].extension}`);
    await client.query("COMMIT");
    return res.status(204).end();
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("No se pudo eliminar la extensión:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo eliminar la extensión." });
  } finally {
    client?.release();
  }
});

admin.get("/terminos", async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT id_termino::text AS id_termino, termino, mascara, activo, fecha_creacion
       FROM public.terminos_prohibidos
       ORDER BY activo DESC, lower(termino), id_termino`,
    );
    return res.status(200).json({ items: result.rows });
  } catch (error) {
    console.error("No se pudieron cargar los términos prohibidos:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar la lista de términos." });
  }
});

admin.post("/terminos", async (req, res) => {
  const parsed = termSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, "Escribe un término de hasta 100 caracteres y una máscara válida.");

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await lockTerm(client, parsed.data.termino);
    if (await termExists(client, parsed.data.termino)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "Ese término ya está registrado, sin distinguir mayúsculas." });
    }
    const result = await client.query(
      `INSERT INTO public.terminos_prohibidos (termino, mascara)
       VALUES ($1, $2)
       RETURNING id_termino::text AS id_termino, termino, mascara, activo`,
      [parsed.data.termino, parsed.data.mascara],
    );
    await logAdminChange(client, req.authenticatedUser.id, "ADMIN_TERM_CREATE", `termino=${parsed.data.termino}`);
    await client.query("COMMIT");
    return res.status(201).json(result.rows[0]);
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ message: "Ese término ya está registrado." });
    console.error("No se pudo agregar el término:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo agregar el término." });
  } finally {
    client?.release();
  }
});

admin.put("/terminos/:id", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  const parsed = termSchema.safeParse(req.body);
  if (!id.success || !parsed.success) return invalid(res, "Revisa el identificador, el término y la máscara.");

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await lockTerm(client, parsed.data.termino);
    if (await termExists(client, parsed.data.termino, id.data)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "Ya existe otro término igual, sin distinguir mayúsculas." });
    }
    const result = await client.query(
      `UPDATE public.terminos_prohibidos
       SET termino = $2, mascara = $3
       WHERE id_termino = $1
       RETURNING id_termino::text AS id_termino, termino, mascara, activo`,
      [id.data, parsed.data.termino, parsed.data.mascara],
    );
    if (result.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No se encontró ese término." });
    }
    await logAdminChange(client, req.authenticatedUser.id, "ADMIN_TERM_UPDATE", `termino=${parsed.data.termino}`);
    await client.query("COMMIT");
    return res.status(200).json(result.rows[0]);
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error.code === "23505") return res.status(409).json({ message: "Ya existe otro término igual." });
    console.error("No se pudo actualizar el término:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo actualizar el término." });
  } finally {
    client?.release();
  }
});

admin.patch("/terminos/:id/estado", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  const parsed = termStatusSchema.safeParse(req.body);
  if (!id.success || !parsed.success) return invalid(res, "La solicitud para cambiar el estado no es válida.");

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE public.terminos_prohibidos
       SET activo = $2
       WHERE id_termino = $1
       RETURNING id_termino::text AS id_termino, termino, mascara, activo`,
      [id.data, parsed.data.activo],
    );
    if (result.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No se encontró ese término." });
    }
    const item = result.rows[0];
    await logAdminChange(client, req.authenticatedUser.id, "ADMIN_TERM_STATUS", `termino=${item.termino}; activo=${item.activo}`);
    await client.query("COMMIT");
    return res.status(200).json(item);
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("No se pudo cambiar el estado del término:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cambiar el estado del término." });
  } finally {
    client?.release();
  }
});

admin.delete("/terminos/:id", async (req, res) => {
  const id = idSchema.safeParse(req.params.id);
  if (!id.success) return invalid(res, "El identificador del término no es válido.");

  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await client.query(
      `DELETE FROM public.terminos_prohibidos
       WHERE id_termino = $1
       RETURNING termino`,
      [id.data],
    );
    if (result.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No se encontró ese término." });
    }
    await logAdminChange(client, req.authenticatedUser.id, "ADMIN_TERM_DELETE", `termino=${result.rows[0].termino}`);
    await client.query("COMMIT");
    return res.status(204).end();
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("No se pudo eliminar el término:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo eliminar el término." });
  } finally {
    client?.release();
  }
});

admin.get("/reportes", async (req, res) => {
  const parsed = reportQuerySchema.safeParse(req.query);
  if (!parsed.success) return invalid(res, "Selecciona fechas válidas para generar el reporte.");

  const start = Date.parse(`${parsed.data.desde}T00:00:00Z`);
  const end = Date.parse(`${parsed.data.hasta}T00:00:00Z`);
  if (end < start) return invalid(res, "La fecha final debe ser igual o posterior a la fecha inicial.");
  if ((end - start) / 86_400_000 > 365) return invalid(res, "El período máximo del reporte es de 366 días.");

  try {
    const [summaryResult, dailyResult, rejectedResult] = await Promise.all([
      pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM public.mensajes
            WHERE es_notificacion_externa = FALSE
              AND fecha_envio >= ($1::date::timestamp AT TIME ZONE 'America/El_Salvador')
              AND fecha_envio < (($2::date + 1)::timestamp AT TIME ZONE 'America/El_Salvador')) AS mensajes_enviados,
           (
             (SELECT COUNT(*)::int FROM public.adjuntos
              WHERE estado_seguridad = 'RECHAZADO'
                AND fecha_registro >= ($1::date::timestamp AT TIME ZONE 'America/El_Salvador')
                AND fecha_registro < (($2::date + 1)::timestamp AT TIME ZONE 'America/El_Salvador'))
             +
             (SELECT COUNT(*)::int FROM public.registros_auditoria
              WHERE tipo_evento IN ('ANTIVIRUS_AMENAZA_DETECTADA', 'LISTA_NEGRA_RECHAZO')
                AND detalle ~ '^\\{.*\\}$'
                AND fecha_evento >= ($1::date::timestamp AT TIME ZONE 'America/El_Salvador')
                AND fecha_evento < (($2::date + 1)::timestamp AT TIME ZONE 'America/El_Salvador'))
           ) AS adjuntos_rechazados`,
        [parsed.data.desde, parsed.data.hasta],
      ),
      pool.query(
        `WITH dias AS (
           SELECT generate_series($1::date::timestamp, $2::date::timestamp, INTERVAL '1 day')::date AS fecha
         ), mensajes_diarios AS (
           SELECT (m.fecha_envio AT TIME ZONE 'America/El_Salvador')::date AS fecha,
                  COUNT(*)::int AS cantidad
           FROM public.mensajes m
           WHERE m.es_notificacion_externa = FALSE
             AND m.fecha_envio >= ($1::date::timestamp AT TIME ZONE 'America/El_Salvador')
             AND m.fecha_envio < (($2::date + 1)::timestamp AT TIME ZONE 'America/El_Salvador')
           GROUP BY 1
         ), adjuntos_diarios AS (
           SELECT fecha, SUM(cantidad)::int AS cantidad
           FROM (
             SELECT (a.fecha_registro AT TIME ZONE 'America/El_Salvador')::date AS fecha,
                    COUNT(*)::int AS cantidad
             FROM public.adjuntos a
             WHERE a.estado_seguridad = 'RECHAZADO'
               AND a.fecha_registro >= ($1::date::timestamp AT TIME ZONE 'America/El_Salvador')
               AND a.fecha_registro < (($2::date + 1)::timestamp AT TIME ZONE 'America/El_Salvador')
             GROUP BY 1
             UNION ALL
             SELECT (r.fecha_evento AT TIME ZONE 'America/El_Salvador')::date AS fecha,
                    COUNT(*)::int AS cantidad
             FROM public.registros_auditoria r
             WHERE r.tipo_evento IN ('ANTIVIRUS_AMENAZA_DETECTADA', 'LISTA_NEGRA_RECHAZO')
               AND r.detalle ~ '^\\{.*\\}$'
               AND r.fecha_evento >= ($1::date::timestamp AT TIME ZONE 'America/El_Salvador')
               AND r.fecha_evento < (($2::date + 1)::timestamp AT TIME ZONE 'America/El_Salvador')
             GROUP BY 1
           ) rechazos
           GROUP BY fecha
         )
         SELECT to_char(d.fecha, 'YYYY-MM-DD') AS fecha,
                COALESCE(m.cantidad, 0) AS mensajes_enviados,
                COALESCE(a.cantidad, 0) AS adjuntos_rechazados
         FROM dias d
         LEFT JOIN mensajes_diarios m USING (fecha)
         LEFT JOIN adjuntos_diarios a USING (fecha)
         ORDER BY d.fecha`,
        [parsed.data.desde, parsed.data.hasta],
      ),
      pool.query(
        `SELECT *
         FROM (
           SELECT a.fecha_registro,
                  a.nombre_original,
                  a.extension,
                  a.tamano_bytes::text AS tamano_bytes,
                  COALESCE(u.nombre_completo, m.origen_sistema_externo, 'Sistema externo') AS remitente
           FROM public.adjuntos a
           JOIN public.mensajes m ON m.id_mensaje = a.id_mensaje
           LEFT JOIN public.usuarios u ON u.id_usuario = m.id_remitente_usuario
           WHERE a.estado_seguridad = 'RECHAZADO'
             AND a.fecha_registro >= ($1::date::timestamp AT TIME ZONE 'America/El_Salvador')
             AND a.fecha_registro < (($2::date + 1)::timestamp AT TIME ZONE 'America/El_Salvador')
           UNION ALL
           SELECT r.fecha_evento AS fecha_registro,
                  COALESCE(NULLIF(r.detalle::jsonb ->> 'archivo', ''), 'Archivo bloqueado') AS nombre_original,
                  COALESCE(NULLIF(r.detalle::jsonb ->> 'extension', ''), '') AS extension,
                  COALESCE(NULLIF(r.detalle::jsonb ->> 'bytes', ''), '0') AS tamano_bytes,
                  COALESCE(u.nombre_completo, 'Usuario del sistema') AS remitente
           FROM public.registros_auditoria r
           LEFT JOIN public.usuarios u ON u.id_usuario = r.id_usuario
           WHERE r.tipo_evento IN ('ANTIVIRUS_AMENAZA_DETECTADA', 'LISTA_NEGRA_RECHAZO')
             AND r.detalle ~ '^\\{.*\\}$'
             AND r.fecha_evento >= ($1::date::timestamp AT TIME ZONE 'America/El_Salvador')
             AND r.fecha_evento < (($2::date + 1)::timestamp AT TIME ZONE 'America/El_Salvador')
         ) rechazados
         ORDER BY fecha_registro DESC
         LIMIT 100`,
        [parsed.data.desde, parsed.data.hasta],
      ),
    ]);

    return res.status(200).json({
      desde: parsed.data.desde,
      hasta: parsed.data.hasta,
      resumen: summaryResult.rows[0],
      actividad_diaria: dailyResult.rows,
      archivos_rechazados: rejectedResult.rows,
      limite_archivos: 100,
    });
  } catch (error) {
    console.error("No se pudo generar el reporte administrativo:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo generar el reporte. Intenta de nuevo." });
  }
});

admin.get("/config", async (_req, res) => {
  try {
<<<<<<< HEAD
    const [postgresOk, redisStatus, antivirusStatus, idpStatus] = await Promise.all([
      checkDatabaseConnection().catch(() => false),
      checkRedisConnection().catch(() => false),
      checkAntivirusHealth().catch(() => "down"),
      checkIdpHealth().catch(() => "down"),
=======
    const [postgresOk, redisStatus, antivirusStatus] = await Promise.all([
      checkDatabaseConnection().catch(() => false),
      checkRedisConnection().catch(() => false),
      checkAntivirusHealth().catch(() => "down"),
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    ]);

    return res.status(200).json({
      entorno: process.env.APP_ENTORNO?.trim() || "DESARROLLO",
      antivirus: getPublicAntivirusInfo(),
<<<<<<< HEAD
      idp: getIdpPublicInfo(),
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
      servicios: {
        postgres: postgresOk ? "up" : "down",
        redis: redisStatus === "disabled" ? "disabled" : redisStatus ? "up" : "down",
        antivirus: antivirusStatus,
<<<<<<< HEAD
        idp: idpStatus,
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
      },
    });
  } catch {
    return res.status(503).json({ message: "No se pudo consultar la configuración del entorno." });
  }
});

admin.all("/config", (_req, res) =>
  res.status(405).json({
    codigo: "METODO_NO_PERMITIDO",
    message: "La configuración del entorno es de solo lectura desde la web.",
  }),
);

<<<<<<< HEAD
const idpSyncSchema = z.object({
  estado: z.enum(["ACTIVO", "PENDIENTE", "INACTIVO"]).optional(),
}).strict();

admin.post("/idp/sincronizar", async (req, res) => {
  const parsed = idpSyncSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(422).json({ message: "El filtro de estado del IdP no es válido." });
  }

  try {
    const summary = await syncIdpDirectoryAll(pool, { estado: parsed.data.estado ?? "" });
    await pool.query(
      `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
       VALUES ($1, 'IDP_DIRECTORIO_SINCRONIZADO', 'EXITO', $2)`,
      [
        req.authenticatedUser.id,
        JSON.stringify({
          totalSynced: summary.totalSynced,
          created: summary.created,
          updated: summary.updated,
          skipped: summary.skipped,
        }),
      ],
    ).catch(() => {});
    return res.status(200).json({ ok: true, ...summary });
  } catch (error) {
    if (error instanceof IdpUnavailableError) {
      return res.status(503).json({ codigo: error.codigo, message: error.message });
    }
    console.error("Error sincronizando directorio IdP:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ codigo: "IDP_NO_DISPONIBLE", message: "No se pudo sincronizar el directorio del IdP." });
  }
});

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
admin.get("/resumen", async (_req, res) => {
  try {
    const [statsResult, extensionsResult, termsResult] = await Promise.all([
      pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM public.extensiones_prohibidas WHERE activa = TRUE) AS extensiones_bloqueadas,
           (SELECT COUNT(*)::int FROM public.terminos_prohibidos WHERE activo = TRUE) AS terminos_activos,
           (SELECT COUNT(*)::int FROM public.mensajes
            WHERE es_notificacion_externa = FALSE
              AND fecha_envio >= (date_trunc('day', NOW() AT TIME ZONE 'America/El_Salvador') AT TIME ZONE 'America/El_Salvador')
              AND fecha_envio < ((date_trunc('day', NOW() AT TIME ZONE 'America/El_Salvador') + INTERVAL '1 day') AT TIME ZONE 'America/El_Salvador')) AS mensajes_hoy,
           (
             (SELECT COUNT(*)::int FROM public.adjuntos WHERE estado_seguridad = 'RECHAZADO')
             +
             (SELECT COUNT(*)::int FROM public.registros_auditoria
              WHERE tipo_evento IN ('ANTIVIRUS_AMENAZA_DETECTADA', 'LISTA_NEGRA_RECHAZO')
                AND detalle ~ '^\\{.*\\}$')
           ) AS adjuntos_rechazados`,
      ),
      pool.query(
        `SELECT extension, COALESCE(motivo, '') AS motivo, activa
         FROM public.extensiones_prohibidas
         ORDER BY activa DESC, lower(extension)
         LIMIT 20`,
      ),
      pool.query(
        `SELECT termino, mascara, activo
         FROM public.terminos_prohibidos
         ORDER BY activo DESC, lower(termino)
         LIMIT 20`,
      ),
    ]);

    return res.status(200).json({
      resumen: statsResult.rows[0],
      extensiones: extensionsResult.rows,
      terminos: termsResult.rows,
      antivirus: getPublicAntivirusInfo(),
<<<<<<< HEAD
      idp: getIdpPublicInfo(),
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    });
  } catch (error) {
    console.error("No se pudo cargar el panel administrativo:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar la información administrativa." });
  }
});
