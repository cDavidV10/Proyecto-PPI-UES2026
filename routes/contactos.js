import { Router } from "express";
import { z } from "zod";
import { pool } from "../server/database.js";
import { requireApiAuth } from "../server/session.js";
<<<<<<< HEAD
import { hasProhibitedTerms } from "../server/moderation.js";
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896

export const contactos = Router();

contactos.use(requireApiAuth);

const userIdSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const contactIdSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const roleSchema = z.enum(["ESTUDIANTE", "DOCENTE", "EMPLEADO", "ADMINISTRADOR"]);
const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  role: roleSchema.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(5),
}).strict();
const directorySchema = z.object({ q: z.string().trim().min(2).max(100) }).strict();
const addSchema = z.object({
  id_usuario: userIdSchema,
  alias: z.string().trim().max(100).nullable().optional().transform((value) => value || null),
}).strict();
const updateSchema = z.object({
  alias: z.string().trim().max(100).nullable().optional(),
  id_usuario: userIdSchema.optional(),
}).strict().refine((value) => value.alias !== undefined || value.id_usuario !== undefined);

function validationError(res, message) {
  return res.status(422).json({ message });
}

contactos.get("/directorio", async (req, res) => {
  const parsed = directorySchema.safeParse(req.query);
  if (!parsed.success) return validationError(res, "Escribe al menos dos caracteres para buscar una cuenta.");

  try {
    const result = await pool.query(
      `SELECT u.id_usuario::text AS id_usuario,
              u.nombre_completo,
              u.correo_institucional,
              u.rol,
              (c.id_contacto IS NOT NULL) AS ya_agregado
       FROM public.usuarios u
       LEFT JOIN public.contactos_personales c
         ON c.id_usuario_contacto = u.id_usuario AND c.id_propietario = $1
       WHERE u.activo = TRUE
         AND u.id_usuario <> $1
         AND (u.nombre_completo ILIKE '%' || $2 || '%'
              OR u.correo_institucional ILIKE '%' || $2 || '%')
       ORDER BY u.nombre_completo, u.correo_institucional
       LIMIT 10`,
      [req.authenticatedUser.id, parsed.data.q],
    );
    return res.status(200).json({ items: result.rows });
  } catch (error) {
    console.error("No se pudo buscar en el directorio de contactos:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo buscar la cuenta. Intenta de nuevo." });
  }
});

contactos.get("/", async (req, res) => {
  const parsed = listSchema.safeParse(req.query);
  if (!parsed.success) return validationError(res, "Revisa los filtros y la página solicitada.");

  const userId = req.authenticatedUser.id;
  const filters = ["c.id_propietario = $1"];
  const values = [userId];
  if (parsed.data.q) {
    values.push(`%${parsed.data.q}%`);
    const position = values.length;
    filters.push(`(u.nombre_completo ILIKE $${position}
                   OR u.correo_institucional ILIKE $${position}
                   OR COALESCE(c.alias, '') ILIKE $${position})`);
  }
  if (parsed.data.role) {
    values.push(parsed.data.role);
    filters.push(`u.rol = $${values.length}`);
  }
  const where = filters.join(" AND ");
  const offset = (parsed.data.page - 1) * parsed.data.pageSize;

  try {
    const [itemsResult, countResult, statsResult] = await Promise.all([
      pool.query(
        `SELECT c.id_contacto::text AS id_contacto,
                c.id_usuario_contacto::text AS id_usuario,
                c.alias,
                c.fecha_creacion,
                u.nombre_completo,
                u.correo_institucional,
                u.rol,
                u.activo
         FROM public.contactos_personales c
         JOIN public.usuarios u ON u.id_usuario = c.id_usuario_contacto
         WHERE ${where}
         ORDER BY lower(COALESCE(c.alias, u.nombre_completo)), lower(u.nombre_completo)
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, parsed.data.pageSize, offset],
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total
         FROM public.contactos_personales c
         JOIN public.usuarios u ON u.id_usuario = c.id_usuario_contacto
         WHERE ${where}`,
        values,
      ),
      pool.query(
        `SELECT
           (SELECT COUNT(*)::int FROM public.contactos_personales WHERE id_propietario = $1) AS contactos,
           (SELECT COUNT(*)::int FROM public.grupos_contactos WHERE id_propietario = $1) AS grupos,
           (SELECT COUNT(*)::int FROM public.usuarios WHERE activo = TRUE) AS cuentas_validas`,
        [userId],
      ),
    ]);

    const totalItems = countResult.rows[0].total;
    return res.status(200).json({
      items: itemsResult.rows,
      stats: statsResult.rows[0],
      pagination: {
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        totalItems,
        totalPages: Math.ceil(totalItems / parsed.data.pageSize),
      },
    });
  } catch (error) {
    console.error("No se pudieron cargar los contactos:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudieron cargar los contactos. Intenta de nuevo." });
  }
});

contactos.post("/", async (req, res) => {
  const parsed = addSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, "Selecciona una cuenta válida del campus y revisa el alias.");

  try {
<<<<<<< HEAD
    if (parsed.data.alias && await hasProhibitedTerms(pool, parsed.data.alias)) {
      return validationError(res, "El alias contiene términos no permitidos. Elige otro nombre.");
    }

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    const result = await pool.query(
      `INSERT INTO public.contactos_personales (id_propietario, id_usuario_contacto, alias)
       SELECT $1, u.id_usuario, $3
       FROM public.usuarios u
       WHERE u.id_usuario = $2 AND u.activo = TRUE AND u.id_usuario <> $1
       ON CONFLICT (id_propietario, id_usuario_contacto) DO NOTHING
       RETURNING id_contacto::text AS id_contacto`,
      [req.authenticatedUser.id, parsed.data.id_usuario, parsed.data.alias],
    );
    if (result.rowCount === 1) {
      return res.status(201).json({ id_contacto: result.rows[0].id_contacto });
    }

    const existing = await pool.query(
      `SELECT 1
       FROM public.contactos_personales
       WHERE id_propietario = $1 AND id_usuario_contacto = $2`,
      [req.authenticatedUser.id, parsed.data.id_usuario],
    );
    if (existing.rowCount === 1) return res.status(409).json({ message: "Esta cuenta ya está en tus contactos." });
    return res.status(422).json({ message: "La cuenta no existe, está inactiva o no puede agregarse." });
  } catch (error) {
    console.error("No se pudo agregar el contacto:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo agregar el contacto. Intenta de nuevo." });
  }
});

contactos.patch("/:id", async (req, res) => {
  const contactId = contactIdSchema.safeParse(req.params.id);
  const parsed = updateSchema.safeParse(req.body);
  if (!contactId.success || !parsed.success) return validationError(res, "Revisa los datos del contacto.");

  try {
    const existing = await pool.query(
      `SELECT id_contacto
       FROM public.contactos_personales
       WHERE id_contacto = $1 AND id_propietario = $2`,
      [contactId.data, req.authenticatedUser.id],
    );
    if (existing.rowCount !== 1) return res.status(404).json({ message: "No se encontró ese contacto en tu agenda." });

<<<<<<< HEAD
    if (parsed.data.alias && await hasProhibitedTerms(pool, parsed.data.alias)) {
      return validationError(res, "El alias contiene términos no permitidos. Elige otro nombre.");
    }

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    if (parsed.data.id_usuario !== undefined) {
      const validUser = await pool.query(
        `SELECT 1 FROM public.usuarios
         WHERE id_usuario = $1 AND activo = TRUE AND id_usuario <> $2`,
        [parsed.data.id_usuario, req.authenticatedUser.id],
      );
      if (validUser.rowCount !== 1) return validationError(res, "La cuenta seleccionada no está disponible.");
    }

    const assignments = [];
    const values = [contactId.data, req.authenticatedUser.id];
    if (parsed.data.id_usuario !== undefined) {
      values.push(parsed.data.id_usuario);
      assignments.push(`id_usuario_contacto = $${values.length}`);
    }
    if (parsed.data.alias !== undefined) {
      values.push(parsed.data.alias?.trim() || null);
      assignments.push(`alias = $${values.length}`);
    }
    const result = await pool.query(
      `UPDATE public.contactos_personales
       SET ${assignments.join(", ")}
       WHERE id_contacto = $1 AND id_propietario = $2
       RETURNING id_contacto::text AS id_contacto`,
      values,
    );
    if (result.rowCount !== 1) return res.status(404).json({ message: "No se encontró ese contacto en tu agenda." });
    return res.status(200).json({ id_contacto: result.rows[0].id_contacto });
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ message: "Esa cuenta ya está en tus contactos." });
    console.error("No se pudo actualizar el contacto:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo actualizar el contacto. Intenta de nuevo." });
  }
});

contactos.delete("/:id", async (req, res) => {
  const contactId = contactIdSchema.safeParse(req.params.id);
  if (!contactId.success) return validationError(res, "El identificador del contacto no es válido.");

  try {
    const result = await pool.query(
      `DELETE FROM public.contactos_personales
       WHERE id_contacto = $1 AND id_propietario = $2
       RETURNING id_contacto`,
      [contactId.data, req.authenticatedUser.id],
    );
    if (result.rowCount !== 1) return res.status(404).json({ message: "No se encontró ese contacto en tu agenda." });
    return res.status(204).end();
  } catch (error) {
    console.error("No se pudo eliminar el contacto:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo eliminar el contacto. Intenta de nuevo." });
  }
});
