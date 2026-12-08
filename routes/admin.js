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
const termSchema = z.object({
  termino: z.string().trim().min(1).max(100).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value)),
  mascara: z.string().trim().min(1).max(100).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value)),
}).strict();
const termStatusSchema = z.object({ activo: z.boolean() }).strict();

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
