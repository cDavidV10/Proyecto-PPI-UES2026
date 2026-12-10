import { Router } from "express";
import { pool } from "../server/database.js";
import { requireApiAuth } from "../server/session.js";

export const notificaciones = Router();

notificaciones.use(requireApiAuth);

notificaciones.get("/", async (req, res) => {
  const userId = req.authenticatedUser.id;

  try {
    const [countResult, itemsResult] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total
         FROM public.buzones b
         JOIN public.usuarios propietario
           ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
         JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
         WHERE b.id_usuario = $1
           AND b.tipo_buzon = 'ENTRADA'
           AND e.visible = TRUE
           AND e.estado_lectura = 'NO_LEIDO'
           AND e.rol_participante IN ('PARA', 'CC')`,
        [userId],
      ),
      pool.query(
        `SELECT m.id_mensaje::text AS id_mensaje,
                m.asunto,
                LEFT(m.cuerpo, 180) AS vista_previa,
                m.fecha_envio,
                m.es_notificacion_externa,
                COALESCE(remitente.nombre_completo, m.origen_sistema_externo) AS remitente
         FROM public.buzones b
         JOIN public.usuarios propietario
           ON propietario.id_usuario = b.id_usuario AND propietario.activo = TRUE
         JOIN public.entregas_mensaje e ON e.id_buzon = b.id_buzon
         JOIN public.mensajes m ON m.id_mensaje = e.id_mensaje
         LEFT JOIN public.usuarios remitente ON remitente.id_usuario = m.id_remitente_usuario
         WHERE b.id_usuario = $1
           AND b.tipo_buzon = 'ENTRADA'
           AND e.visible = TRUE
           AND e.estado_lectura = 'NO_LEIDO'
           AND e.rol_participante IN ('PARA', 'CC')
         ORDER BY m.fecha_envio DESC, e.id_entrega DESC
         LIMIT 8`,
        [userId],
      ),
    ]);

    return res.status(200).json({
      unreadCount: countResult.rows[0].total,
      items: itemsResult.rows,
    });
  } catch (error) {
    console.error("No se pudieron cargar las notificaciones:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudieron cargar las notificaciones. Intenta de nuevo." });
  }
});
