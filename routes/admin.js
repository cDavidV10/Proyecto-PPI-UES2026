import { Router } from "express";
import { z } from "zod";
import { pool } from "../server/database.js";
import { requireApiAuth } from "../server/session.js";

export const admin = Router();

admin.use(requireApiAuth);
admin.use((req, res, next) => {
  if (req.authenticatedUser.role !== "ADMINISTRADOR") {
    return res.status(403).json({ message: "Esta sección está disponible solo para administradores." });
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

admin.get("/resumen", async (_req, res) => {
  try {
    const [statsResult, extensionsResult, termsResult] = await Promise.all([
      pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM public.usuarios WHERE activo = TRUE) AS usuarios_activos,
           (SELECT COUNT(*)::int FROM public.extensiones_prohibidas WHERE activa = TRUE) AS extensiones_bloqueadas,
           (SELECT COUNT(*)::int FROM public.terminos_prohibidos WHERE activo = TRUE) AS terminos_activos,
           (SELECT COUNT(*)::int FROM public.mensajes
            WHERE es_notificacion_externa = FALSE AND fecha_envio >= date_trunc('day', NOW())) AS mensajes_hoy,
           (SELECT COUNT(*)::int FROM public.adjuntos WHERE estado_seguridad = 'RECHAZADO') AS adjuntos_rechazados`,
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
      entorno: {
        aplicacion: process.env.APP_ENTORNO?.trim() || "No definido",
        sslPostgres: process.env.DB_SSLMODE?.trim() || "No definido",
      },
    });
  } catch (error) {
    console.error("No se pudo cargar el panel administrativo:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar la información administrativa." });
  }
});
