import { Router } from "express";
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
