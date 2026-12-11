import { Router } from "express";
import { z } from "zod";
import { pool } from "../server/database.js";
import { requireApiAuth } from "../server/session.js";
<<<<<<< HEAD
import { hasProhibitedTerms } from "../server/moderation.js";
=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896

export const grupos = Router();

grupos.use(requireApiAuth);

const idSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const listSchema = z.object({ q: z.string().trim().max(100).optional() }).strict();
const nameSchema = z.object({ nombre_grupo: z.string().trim().min(1).max(100) }).strict();
const memberSchema = z.object({ id_contacto: idSchema }).strict();

const groupSelect = `
  SELECT g.id_grupo::text AS id_grupo,
         g.nombre_grupo,
         g.fecha_creacion,
         COUNT(mg.id_miembro_grupo)::int AS total_miembros,
         COALESCE(
           json_agg(
             json_build_object(
               'id_contacto', c.id_contacto::text,
               'id_usuario', u.id_usuario::text,
               'nombre_completo', u.nombre_completo,
               'correo_institucional', u.correo_institucional,
               'rol', u.rol,
               'alias', c.alias,
               'activo', u.activo
             ) ORDER BY lower(COALESCE(c.alias, u.nombre_completo)), lower(u.nombre_completo)
           ) FILTER (WHERE mg.id_miembro_grupo IS NOT NULL),
           '[]'::json
         ) AS miembros
  FROM public.grupos_contactos g
  LEFT JOIN public.miembros_grupo mg
    ON mg.id_grupo = g.id_grupo AND mg.id_propietario = g.id_propietario
  LEFT JOIN public.contactos_personales c
    ON c.id_contacto = mg.id_contacto AND c.id_propietario = g.id_propietario
  LEFT JOIN public.usuarios u ON u.id_usuario = c.id_usuario_contacto
`;

function invalid(res, message) {
  return res.status(422).json({ message });
}

grupos.get("/", async (req, res) => {
  const parsed = listSchema.safeParse(req.query);
  if (!parsed.success) return invalid(res, "Revisa el texto de búsqueda.");

  try {
    const result = await pool.query(
      `${groupSelect}
       WHERE g.id_propietario = $1
         AND ($2::text IS NULL OR g.nombre_grupo ILIKE '%' || $2 || '%')
       GROUP BY g.id_grupo
       ORDER BY lower(g.nombre_grupo), g.id_grupo`,
      [req.authenticatedUser.id, parsed.data.q || null],
    );
    return res.status(200).json({ items: result.rows });
  } catch (error) {
    console.error("No se pudieron cargar los grupos:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudieron cargar los grupos. Intenta de nuevo." });
  }
});

grupos.post("/", async (req, res) => {
  const parsed = nameSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, "El nombre del grupo debe tener entre 1 y 100 caracteres.");

  try {
<<<<<<< HEAD
    if (await hasProhibitedTerms(pool, parsed.data.nombre_grupo)) {
      return invalid(res, "El nombre del grupo contiene términos no permitidos. Elige otro nombre.");
    }

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    const result = await pool.query(
      `INSERT INTO public.grupos_contactos (id_propietario, nombre_grupo)
       VALUES ($1, $2)
       RETURNING id_grupo::text AS id_grupo, nombre_grupo, fecha_creacion`,
      [req.authenticatedUser.id, parsed.data.nombre_grupo],
    );
    return res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ message: "Ya existe un grupo con ese nombre." });
    console.error("No se pudo crear el grupo:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo crear el grupo. Intenta de nuevo." });
  }
});

grupos.get("/:id", async (req, res) => {
  const groupId = idSchema.safeParse(req.params.id);
  if (!groupId.success) return invalid(res, "El identificador del grupo no es válido.");

  try {
    const result = await pool.query(
      `${groupSelect}
       WHERE g.id_propietario = $1 AND g.id_grupo = $2
       GROUP BY g.id_grupo`,
      [req.authenticatedUser.id, groupId.data],
    );
    if (result.rowCount !== 1) return res.status(404).json({ message: "No se encontró ese grupo." });
    return res.status(200).json(result.rows[0]);
  } catch (error) {
    console.error("No se pudo cargar el grupo:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar el grupo. Intenta de nuevo." });
  }
});

grupos.patch("/:id", async (req, res) => {
  const groupId = idSchema.safeParse(req.params.id);
  const parsed = nameSchema.safeParse(req.body);
  if (!groupId.success || !parsed.success) return invalid(res, "Revisa el identificador y el nombre del grupo.");

  try {
<<<<<<< HEAD
    if (await hasProhibitedTerms(pool, parsed.data.nombre_grupo)) {
      return invalid(res, "El nombre del grupo contiene términos no permitidos. Elige otro nombre.");
    }

=======
>>>>>>> c160d71c69867c2c94cbcc19fe2be7263445d896
    const result = await pool.query(
      `UPDATE public.grupos_contactos
       SET nombre_grupo = $3
       WHERE id_grupo = $1 AND id_propietario = $2
       RETURNING id_grupo::text AS id_grupo, nombre_grupo, fecha_creacion`,
      [groupId.data, req.authenticatedUser.id, parsed.data.nombre_grupo],
    );
    if (result.rowCount !== 1) return res.status(404).json({ message: "No se encontró ese grupo." });
    return res.status(200).json(result.rows[0]);
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({ message: "Ya existe otro grupo con ese nombre." });
    console.error("No se pudo renombrar el grupo:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo renombrar el grupo. Intenta de nuevo." });
  }
});

grupos.delete("/:id", async (req, res) => {
  const groupId = idSchema.safeParse(req.params.id);
  if (!groupId.success) return invalid(res, "El identificador del grupo no es válido.");

  try {
    const result = await pool.query(
      `DELETE FROM public.grupos_contactos
       WHERE id_grupo = $1 AND id_propietario = $2
       RETURNING id_grupo`,
      [groupId.data, req.authenticatedUser.id],
    );
    if (result.rowCount !== 1) return res.status(404).json({ message: "No se encontró ese grupo." });
    return res.status(204).end();
  } catch (error) {
    console.error("No se pudo eliminar el grupo:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo eliminar el grupo. Intenta de nuevo." });
  }
});

grupos.post("/:id/miembros", async (req, res) => {
  const groupId = idSchema.safeParse(req.params.id);
  const parsed = memberSchema.safeParse(req.body);
  if (!groupId.success || !parsed.success) return invalid(res, "Selecciona un contacto válido para agregar.");

  const ownerId = req.authenticatedUser.id;
  try {
    const result = await pool.query(
      `INSERT INTO public.miembros_grupo (id_grupo, id_contacto, id_propietario)
       SELECT g.id_grupo, c.id_contacto, $3
       FROM public.grupos_contactos g
       JOIN public.contactos_personales c
         ON c.id_contacto = $2 AND c.id_propietario = $3
       JOIN public.usuarios u
         ON u.id_usuario = c.id_usuario_contacto AND u.activo = TRUE
       WHERE g.id_grupo = $1 AND g.id_propietario = $3
       ON CONFLICT (id_grupo, id_contacto) DO NOTHING
       RETURNING id_miembro_grupo::text AS id_miembro_grupo`,
      [groupId.data, parsed.data.id_contacto, ownerId],
    );
    if (result.rowCount === 1) return res.status(201).json(result.rows[0]);

    const groupExists = await pool.query(
      "SELECT 1 FROM public.grupos_contactos WHERE id_grupo = $1 AND id_propietario = $2",
      [groupId.data, ownerId],
    );
    if (groupExists.rowCount !== 1) return res.status(404).json({ message: "No se encontró ese grupo." });

    const contactResult = await pool.query(
      `SELECT u.activo,
              EXISTS (
                SELECT 1 FROM public.miembros_grupo m
                WHERE m.id_grupo = $1 AND m.id_contacto = c.id_contacto AND m.id_propietario = $2
              ) AS ya_es_miembro
       FROM public.contactos_personales c
       JOIN public.usuarios u ON u.id_usuario = c.id_usuario_contacto
       WHERE c.id_contacto = $3 AND c.id_propietario = $2`,
      [groupId.data, ownerId, parsed.data.id_contacto],
    );
    if (contactResult.rowCount !== 1) return res.status(404).json({ message: "El contacto no pertenece a tu agenda." });
    if (contactResult.rows[0].ya_es_miembro) return res.status(409).json({ message: "Ese contacto ya forma parte del grupo." });
    return invalid(res, "No se puede agregar un contacto con una cuenta inactiva.");
  } catch (error) {
    console.error("No se pudo agregar el integrante:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo agregar el integrante. Intenta de nuevo." });
  }
});

grupos.delete("/:id/miembros/:contactId", async (req, res) => {
  const groupId = idSchema.safeParse(req.params.id);
  const contactId = idSchema.safeParse(req.params.contactId);
  if (!groupId.success || !contactId.success) return invalid(res, "El identificador no es válido.");

  try {
    const result = await pool.query(
      `DELETE FROM public.miembros_grupo m
       USING public.grupos_contactos g, public.contactos_personales c
       WHERE m.id_grupo = g.id_grupo
         AND m.id_contacto = c.id_contacto
         AND m.id_propietario = $3
         AND g.id_grupo = $1 AND g.id_propietario = $3
         AND c.id_contacto = $2 AND c.id_propietario = $3
       RETURNING m.id_miembro_grupo`,
      [groupId.data, contactId.data, req.authenticatedUser.id],
    );
    if (result.rowCount !== 1) return res.status(404).json({ message: "No se encontró el integrante en ese grupo." });
    return res.status(204).end();
  } catch (error) {
    console.error("No se pudo quitar el integrante:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo quitar el integrante. Intenta de nuevo." });
  }
});
