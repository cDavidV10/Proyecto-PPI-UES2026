import { Router } from "express";
import { z } from "zod";
import { pool } from "../server/database.js";
import { censorText } from "../server/moderation.js";
import { requireApiAuth } from "../server/session.js";

export const chat = Router();
chat.use(requireApiAuth);

const idSchema = z.string().regex(/^[1-9]\d{0,18}$/);
const messageSchema = z.object({
  contenido: z.string().trim().min(1).max(10000),
}).strict();
const historyQuerySchema = z.object({
  before: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
}).strict();

function invalid(res, message) {
  return res.status(422).json({ message });
}

async function readConversation(conversationId, userId) {
  const result = await pool.query(
    `SELECT c.id_conversacion::text AS id_conversacion,
            c.tipo,
            CASE WHEN c.tipo = 'GRUPO' THEN COALESCE(g.nombre_grupo, c.titulo_grupo)
                 ELSE other.nombre_completo END AS nombre,
            CASE WHEN c.tipo = 'DIRECTA' THEN other.correo_institucional ELSE NULL END AS correo,
            COALESCE(participantes.items, '[]'::json) AS participantes
     FROM public.conversaciones_chat c
     JOIN public.participantes_chat acceso
       ON acceso.id_conversacion = c.id_conversacion
      AND acceso.id_usuario = $2 AND acceso.activo = TRUE
     LEFT JOIN public.grupos_contactos g ON g.id_grupo = c.id_grupo_origen
     LEFT JOIN public.usuarios other
       ON c.tipo = 'DIRECTA'
      AND other.id_usuario = CASE WHEN c.usuario_a = $2 THEN c.usuario_b ELSE c.usuario_a END
     LEFT JOIN LATERAL (
       SELECT json_agg(
                json_build_object(
                  'id_usuario', u.id_usuario::text,
                  'nombre', u.nombre_completo,
                  'correo', u.correo_institucional
                ) ORDER BY lower(u.nombre_completo)
              ) AS items
       FROM public.participantes_chat p
       JOIN public.usuarios u ON u.id_usuario = p.id_usuario AND u.activo = TRUE
       WHERE p.id_conversacion = c.id_conversacion AND p.activo = TRUE
     ) participantes ON TRUE
     WHERE c.id_conversacion = $1
     LIMIT 1`,
    [conversationId, userId],
  );
  return result.rows[0] ?? null;
}

chat.get("/conversaciones", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT c.id_conversacion::text AS id_conversacion,
              c.tipo,
              CASE WHEN c.tipo = 'GRUPO' THEN COALESCE(g.nombre_grupo, c.titulo_grupo)
                   ELSE other.nombre_completo END AS nombre,
              CASE WHEN c.tipo = 'DIRECTA' THEN other.correo_institucional ELSE NULL END AS correo,
              ultimo.contenido AS ultimo_mensaje,
              ultimo.fecha_envio,
              COALESCE(no_leidos.total, 0)::int AS no_leidos,
              COALESCE(cantidad.total, 0)::int AS participantes
       FROM public.conversaciones_chat c
       JOIN public.participantes_chat propio
         ON propio.id_conversacion = c.id_conversacion
        AND propio.id_usuario = $1 AND propio.activo = TRUE
       JOIN public.usuarios usuario_actual
         ON usuario_actual.id_usuario = propio.id_usuario AND usuario_actual.activo = TRUE
       LEFT JOIN public.grupos_contactos g ON g.id_grupo = c.id_grupo_origen
       LEFT JOIN public.usuarios other
         ON c.tipo = 'DIRECTA'
        AND other.id_usuario = CASE WHEN c.usuario_a = $1 THEN c.usuario_b ELSE c.usuario_a END
       LEFT JOIN LATERAL (
         SELECT m.contenido, m.fecha_envio
         FROM public.mensajes_chat m
         WHERE m.id_conversacion = c.id_conversacion
         ORDER BY m.id_mensaje_chat DESC
         LIMIT 1
       ) ultimo ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS total
         FROM public.mensajes_chat m
         WHERE m.id_conversacion = c.id_conversacion
           AND m.id_remitente <> $1
           AND m.id_mensaje_chat > propio.ultimo_visto_mensaje
       ) no_leidos ON TRUE
       LEFT JOIN LATERAL (
         SELECT COUNT(*) AS total
         FROM public.participantes_chat p
         JOIN public.usuarios u ON u.id_usuario = p.id_usuario AND u.activo = TRUE
         WHERE p.id_conversacion = c.id_conversacion AND p.activo = TRUE
       ) cantidad ON TRUE
       ORDER BY c.fecha_actividad DESC, c.id_conversacion DESC`,
      [req.authenticatedUser.id],
    );
    return res.status(200).json({ items: result.rows });
  } catch (error) {
    console.error("No se pudieron cargar las conversaciones:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudieron cargar los chats. Intenta de nuevo." });
  }
});

chat.post("/contactos/:contactId/abrir", async (req, res) => {
  const contactId = idSchema.safeParse(req.params.contactId);
  if (!contactId.success) return invalid(res, "El identificador del contacto no es válido.");

  const userId = req.authenticatedUser.id;
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const contactResult = await client.query(
      `SELECT c.id_usuario_contacto::text AS id_usuario
       FROM public.contactos_personales c
       JOIN public.usuarios destino
         ON destino.id_usuario = c.id_usuario_contacto AND destino.activo = TRUE
       JOIN public.usuarios remitente
         ON remitente.id_usuario = c.id_propietario AND remitente.activo = TRUE
       WHERE c.id_contacto = $1 AND c.id_propietario = $2`,
      [contactId.data, userId],
    );
    if (contactResult.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No se encontró un contacto activo en tu agenda." });
    }

    const targetId = contactResult.rows[0].id_usuario;
    const conversationResult = await client.query(
      `INSERT INTO public.conversaciones_chat (tipo, usuario_a, usuario_b)
       VALUES ('DIRECTA', LEAST($1::bigint, $2::bigint), GREATEST($1::bigint, $2::bigint))
       ON CONFLICT (usuario_a, usuario_b) DO NOTHING
       RETURNING id_conversacion::text AS id_conversacion`,
      [userId, targetId],
    );
    const existingResult = conversationResult.rowCount === 1
      ? conversationResult
      : await client.query(
        `SELECT id_conversacion::text AS id_conversacion
         FROM public.conversaciones_chat
         WHERE tipo = 'DIRECTA'
           AND usuario_a = LEAST($1::bigint, $2::bigint)
           AND usuario_b = GREATEST($1::bigint, $2::bigint)`,
        [userId, targetId],
      );
    const conversationId = existingResult.rows[0].id_conversacion;
    await client.query(
      `INSERT INTO public.participantes_chat (id_conversacion, id_usuario)
       VALUES ($1, $2), ($1, $3)
       ON CONFLICT (id_conversacion, id_usuario)
       DO UPDATE SET activo = TRUE`,
      [conversationId, userId, targetId],
    );
    await client.query("COMMIT");
    return res.status(200).json({ id_conversacion: conversationId });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("No se pudo abrir el chat con el contacto:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo abrir el chat. Intenta de nuevo." });
  } finally {
    client?.release();
  }
});

chat.post("/grupos/:groupId/abrir", async (req, res) => {
  const groupId = idSchema.safeParse(req.params.groupId);
  if (!groupId.success) return invalid(res, "El identificador del grupo no es válido.");

  const userId = req.authenticatedUser.id;
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const groupResult = await client.query(
      `SELECT g.id_grupo::text AS id_grupo,
              g.id_propietario::text AS id_propietario,
              g.nombre_grupo
       FROM public.grupos_contactos g
       WHERE g.id_grupo = $1
         AND EXISTS (SELECT 1 FROM public.usuarios u WHERE u.id_usuario = $2 AND u.activo = TRUE)
         AND (
           g.id_propietario = $2
           OR EXISTS (
             SELECT 1
             FROM public.miembros_grupo mg
             JOIN public.contactos_personales c
               ON c.id_contacto = mg.id_contacto AND c.id_propietario = mg.id_propietario
             JOIN public.usuarios miembro
               ON miembro.id_usuario = c.id_usuario_contacto AND miembro.activo = TRUE
             WHERE mg.id_grupo = g.id_grupo AND miembro.id_usuario = $2
           )
         )`,
      [groupId.data, userId],
    );
    if (groupResult.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No tienes acceso a ese grupo." });
    }

    const group = groupResult.rows[0];
    const memberResult = await client.query(
      `SELECT id_usuario::text AS id_usuario
       FROM (
         SELECT u.id_usuario
         FROM public.usuarios u
         WHERE u.id_usuario = $1 AND u.activo = TRUE
         UNION
         SELECT miembro.id_usuario
         FROM public.miembros_grupo mg
         JOIN public.contactos_personales c
           ON c.id_contacto = mg.id_contacto AND c.id_propietario = mg.id_propietario
         JOIN public.usuarios miembro
           ON miembro.id_usuario = c.id_usuario_contacto AND miembro.activo = TRUE
         WHERE mg.id_grupo = $2 AND mg.id_propietario = $3
       ) miembros`,
      [group.id_propietario, group.id_grupo, group.id_propietario],
    );
    const participantIds = memberResult.rows.map((member) => member.id_usuario);
    if (participantIds.length < 2) {
      await client.query("ROLLBACK");
      return res.status(422).json({ message: "Agrega al menos un contacto activo al grupo para iniciar el chat." });
    }
    const conversationResult = await client.query(
      `INSERT INTO public.conversaciones_chat (tipo, id_grupo_origen, titulo_grupo)
       VALUES ('GRUPO', $1, $2)
       ON CONFLICT DO NOTHING
       RETURNING id_conversacion::text AS id_conversacion`,
      [group.id_grupo, group.nombre_grupo],
    );
    const existingResult = conversationResult.rowCount === 1
      ? conversationResult
      : await client.query(
        `SELECT id_conversacion::text AS id_conversacion
         FROM public.conversaciones_chat
         WHERE tipo = 'GRUPO' AND id_grupo_origen = $1`,
        [group.id_grupo],
      );
    const conversationId = existingResult.rows[0].id_conversacion;
    await client.query(
      `UPDATE public.conversaciones_chat
       SET titulo_grupo = $2
       WHERE id_conversacion = $1`,
      [conversationId, group.nombre_grupo],
    );
    await client.query(
      `INSERT INTO public.participantes_chat (id_conversacion, id_usuario)
       SELECT $1, miembros.id_usuario
       FROM unnest($2::bigint[]) AS miembros(id_usuario)
       ON CONFLICT (id_conversacion, id_usuario) DO UPDATE SET activo = TRUE`,
      [conversationId, participantIds],
    );
    await client.query(
      `UPDATE public.participantes_chat
       SET activo = FALSE
       WHERE id_conversacion = $1
         AND NOT (id_usuario = ANY($2::bigint[]))`,
      [conversationId, participantIds],
    );
    await client.query("COMMIT");
    return res.status(200).json({ id_conversacion: conversationId });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("No se pudo abrir el chat del grupo:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo abrir el chat del grupo. Intenta de nuevo." });
  } finally {
    client?.release();
  }
});

chat.get("/conversaciones/:id", async (req, res) => {
  const conversationId = idSchema.safeParse(req.params.id);
  if (!conversationId.success) return invalid(res, "El identificador de la conversación no es válido.");
  try {
    const conversation = await readConversation(conversationId.data, req.authenticatedUser.id);
    if (!conversation) return res.status(404).json({ message: "No se encontró una conversación disponible." });
    return res.status(200).json(conversation);
  } catch (error) {
    console.error("No se pudo cargar la conversación:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar la conversación. Intenta de nuevo." });
  }
});

chat.get("/conversaciones/:id/mensajes", async (req, res) => {
  const conversationId = idSchema.safeParse(req.params.id);
  const parsedQuery = historyQuerySchema.safeParse(req.query);
  if (!conversationId.success || !parsedQuery.success) return invalid(res, "La solicitud del historial no es válida.");

  const userId = req.authenticatedUser.id;
  try {
    const accessResult = await pool.query(
      `SELECT p.id_conversacion
       FROM public.participantes_chat p
       JOIN public.usuarios u
         ON u.id_usuario = p.id_usuario AND u.activo = TRUE
       WHERE p.id_conversacion = $1
         AND p.id_usuario = $2
         AND p.activo = TRUE
       LIMIT 1`,
      [conversationId.data, userId],
    );
    if (accessResult.rowCount !== 1) return res.status(404).json({ message: "No tienes acceso a esa conversación." });

    const result = await pool.query(
      `SELECT m.id_mensaje_chat::text AS id_mensaje_chat,
              m.id_remitente::text AS id_remitente,
              u.nombre_completo AS remitente,
              m.contenido,
              m.fecha_envio
       FROM public.mensajes_chat m
       JOIN public.usuarios u ON u.id_usuario = m.id_remitente
       WHERE m.id_conversacion = $1
         AND ($2::bigint IS NULL OR m.id_mensaje_chat < $2::bigint)
       ORDER BY m.id_mensaje_chat DESC
       LIMIT $3`,
      [conversationId.data, parsedQuery.data.before ?? null, parsedQuery.data.limit],
    );
    const latestLoadedMessageId = result.rows[0]?.id_mensaje_chat ?? "0";
    await pool.query(
      `UPDATE public.participantes_chat
       SET ultimo_visto_mensaje = GREATEST(ultimo_visto_mensaje, $3::bigint)
       WHERE id_conversacion = $1 AND id_usuario = $2 AND activo = TRUE`,
      [conversationId.data, userId, latestLoadedMessageId],
    );
    return res.status(200).json({ items: result.rows.reverse() });
  } catch (error) {
    console.error("No se pudo cargar el historial del chat:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo cargar el historial. Intenta de nuevo." });
  }
});

chat.post("/conversaciones/:id/leido", async (req, res) => {
  const conversationId = idSchema.safeParse(req.params.id);
  if (!conversationId.success) return invalid(res, "El identificador de la conversación no es válido.");
  try {
    const result = await pool.query(
      `UPDATE public.participantes_chat p
       SET ultimo_visto_mensaje = GREATEST(
         p.ultimo_visto_mensaje,
         COALESCE((
           SELECT MAX(m.id_mensaje_chat)
           FROM public.mensajes_chat m
           WHERE m.id_conversacion = p.id_conversacion
         ), 0)
       )
       FROM public.usuarios u
       WHERE p.id_conversacion = $1
         AND p.id_usuario = $2
         AND p.activo = TRUE
         AND u.id_usuario = p.id_usuario
         AND u.activo = TRUE
       RETURNING p.id_conversacion`,
      [conversationId.data, req.authenticatedUser.id],
    );
    if (result.rowCount !== 1) return res.status(404).json({ message: "No tienes acceso a esa conversación." });
    return res.status(204).end();
  } catch (error) {
    console.error("No se pudo marcar como leído el chat:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo actualizar el chat. Intenta de nuevo." });
  }
});

chat.post("/conversaciones/:id/mensajes", async (req, res) => {
  const conversationId = idSchema.safeParse(req.params.id);
  const parsedBody = messageSchema.safeParse(req.body);
  if (!conversationId.success || !parsedBody.success) return invalid(res, "Escribe un mensaje de hasta 10,000 caracteres.");

  const userId = req.authenticatedUser.id;
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const accessResult = await client.query(
      `SELECT c.id_conversacion::text AS id_conversacion,
              u.nombre_completo
       FROM public.conversaciones_chat c
       JOIN public.participantes_chat p
         ON p.id_conversacion = c.id_conversacion
        AND p.id_usuario = $2 AND p.activo = TRUE
       JOIN public.usuarios u ON u.id_usuario = p.id_usuario AND u.activo = TRUE
       WHERE c.id_conversacion = $1
       FOR UPDATE OF c`,
      [conversationId.data, userId],
    );
    if (accessResult.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(404).json({ message: "No tienes acceso a esa conversación." });
    }

    const contentResult = await censorText(client, parsedBody.data.contenido);
    if (contentResult.value.length > 10000) {
      await client.query("ROLLBACK");
      return invalid(res, "El mensaje excede el límite de caracteres al aplicar el enmascaramiento.");
    }

    const insertedResult = await client.query(
      `INSERT INTO public.mensajes_chat (id_conversacion, id_remitente, contenido)
       VALUES ($1, $2, $3)
       RETURNING id_mensaje_chat::text AS id_mensaje_chat, fecha_envio`,
      [conversationId.data, userId, contentResult.value],
    );
    const inserted = insertedResult.rows[0];
    const participantResult = await client.query(
      `UPDATE public.conversaciones_chat
       SET fecha_actividad = $2
       WHERE id_conversacion = $1
       RETURNING tipo`,
      [conversationId.data, inserted.fecha_envio],
    );
    await client.query(
      `INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle)
       VALUES ($1, 'ENVIO_CHAT', 'EXITO', $2)`,
      [userId, `id_conversacion=${conversationId.data}; id_mensaje=${inserted.id_mensaje_chat}; terminos_enmascarados=${contentResult.changed}`],
    );
    await client.query(
      "SELECT pg_notify('chat_message', $1)",
      [JSON.stringify({ id_conversacion: conversationId.data, id_mensaje_chat: inserted.id_mensaje_chat })],
    );
    await client.query("COMMIT");

    const payload = {
      id_conversacion: conversationId.data,
      id_mensaje_chat: inserted.id_mensaje_chat,
      id_remitente: userId,
      remitente: accessResult.rows[0].nombre_completo,
      contenido: contentResult.value,
      fecha_envio: inserted.fecha_envio,
    };
    return res.status(201).json({
      ...payload,
      tipo: participantResult.rows[0].tipo,
      terminos_enmascarados: contentResult.changed,
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("No se pudo enviar el mensaje de chat:", error.code ?? error.name ?? "Error");
    return res.status(503).json({ message: "No se pudo enviar el mensaje. Intenta de nuevo." });
  } finally {
    client?.release();
  }
});
