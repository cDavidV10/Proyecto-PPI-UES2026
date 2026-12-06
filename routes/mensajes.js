import { Router } from "express";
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

mensajes.use(requireApiAuth);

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
