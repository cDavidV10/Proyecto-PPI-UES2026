import { pathToFileURL } from "node:url";
import { createMigrationPool } from "./migration-pool.js";
import { hashPassword } from "../server/passwords.js";

/**
 * Datos semilla deterministas para entornos de desarrollo y pruebas (S0).
 * Ninguna credencial aquí corresponde a cuentas productivas reales.
 */
export const SEED_USERS = [
  {
    id_usuario: 1,
    identificador_externo: "ANA-001",
    nombre_completo: "Ana Pérez",
    correo_institucional: "ana.estudiante@example.test",
    rol: "ESTUDIANTE",
    passwordPlain: "Prueba123!",
    activo: true,
  },
  {
    id_usuario: 2,
    identificador_externo: "LUIS-002",
    nombre_completo: "Luis Gómez",
    correo_institucional: "luis.estudiante@example.test",
    rol: "ESTUDIANTE",
    passwordPlain: "Prueba123!",
    activo: true,
  },
  {
    id_usuario: 3,
    identificador_externo: "MARTA-003",
    nombre_completo: "Marta López",
    correo_institucional: "marta.docente@example.test",
    rol: "DOCENTE",
    passwordPlain: "Prueba123!",
    activo: true,
  },
  {
    id_usuario: 4,
    identificador_externo: "ELENA-004",
    nombre_completo: "Elena Ruiz",
    correo_institucional: "elena.empleada@example.test",
    rol: "EMPLEADO",
    passwordPlain: "Prueba123!",
    activo: true,
  },
  {
    id_usuario: 5,
    identificador_externo: "DIEGO-005",
    nombre_completo: "Diego Castro",
    correo_institucional: "diego.admin@example.test",
    rol: "ADMINISTRADOR",
    passwordPlain: "AdminPrueba123!",
    activo: true,
  },
  {
    id_usuario: 6,
    identificador_externo: "VR24001",
    nombre_completo: "Valeria Ramírez",
    correo_institucional: "vr24001@ues.edu.sv",
    rol: "ESTUDIANTE",
    passwordPlain: "Prueba123!",
    activo: true,
  },
  {
    id_usuario: 7,
    identificador_externo: "PA24015",
    nombre_completo: "Pedro Alvarado",
    correo_institucional: "pa24015@ues.edu.sv",
    rol: "ESTUDIANTE",
    passwordPlain: "Prueba123!",
    activo: true,
  },
  {
    id_usuario: 8,
    identificador_externo: "INACT-008",
    nombre_completo: "Usuario Inactivo",
    correo_institucional: "inactivo@example.test",
    rol: "ESTUDIANTE",
    passwordPlain: "Prueba123!",
    activo: false,
  },
];

export const SEED_EXTENSIONES = [
  { extension: ".exe", motivo: "Ejecutable Windows no permitido" },
  { extension: ".bat", motivo: "Script por lotes no permitido" },
  { extension: ".sh", motivo: "Script de shell no permitido" },
  { extension: ".js", motivo: "Script JavaScript no permitido" },
  { extension: ".msi", motivo: "Instalador no permitido" },
];

export const SEED_TERMINOS = [
  { termino: "idiota", mascara: "******" },
  { termino: "estupido", mascara: "********" },
  { termino: "pedazo de inutil", mascara: "**** ******" },
];

const passwordHashCache = new Map();

async function getHashedPassword(plainText) {
  if (!passwordHashCache.has(plainText)) {
    passwordHashCache.set(plainText, await hashPassword(plainText));
  }
  return passwordHashCache.get(plainText);
}

/**
 * Restaura la base de datos al estado semilla determinista (S0).
 * Por seguridad exige que el nombre de BD termine en `_test` o `_dev`, o que el
 * operador autorice explícitamente ALLOW_SEED_RESET=true / `force: true`.
 */
export async function restoreSeed(dbPool, options = {}) {
  const { allowTruncate = true, force = process.env.ALLOW_SEED_RESET === "true" } = options;
  const client = await dbPool.connect();

  try {
    const dbInfo = await client.query("SELECT current_database() AS db_name");
    const dbName = String(dbInfo.rows[0]?.db_name || "");
    const isIsolatedDb = /_(test|dev)$/i.test(dbName);

    if (!isIsolatedDb && !force) {
      throw new Error(
        `Operación abortada: restoreSeed solo puede reiniciar bases terminadas en _test o _dev (actual: "${dbName}"). ` +
          `Si deseas poblar una BD nueva vacía manualmente, define ALLOW_SEED_RESET=true.`
      );
    }

    await client.query("BEGIN");

    if (allowTruncate) {
      await client.query(`
        TRUNCATE TABLE
          public.mensajes_chat,
          public.participantes_chat,
          public.conversaciones_chat,
          public.registros_auditoria,
          public.borradores_mensaje,
          public.miembros_grupo,
          public.grupos_contactos,
          public.contactos_personales,
          public.adjuntos_datos,
          public.adjuntos,
          public.entregas_mensaje,
          public.mensajes,
          public.buzones,
          public.terminos_prohibidos,
          public.extensiones_prohibidas,
          public.usuarios
        RESTART IDENTITY CASCADE
      `);
    }

    for (const user of SEED_USERS) {
      const passwordHash = await getHashedPassword(user.passwordPlain);
      await client.query(
        `INSERT INTO public.usuarios (
          id_usuario, identificador_externo, nombre_completo, correo_institucional, rol, password, activo
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          user.id_usuario,
          user.identificador_externo,
          user.nombre_completo,
          user.correo_institucional,
          user.rol,
          passwordHash,
          user.activo,
        ]
      );

      await client.query(
        `INSERT INTO public.buzones (id_usuario, tipo_buzon)
         VALUES ($1, 'ENTRADA'), ($1, 'SALIDA')`,
        [user.id_usuario]
      );
    }

    await client.query(`
      SELECT setval(pg_get_serial_sequence('public.usuarios', 'id_usuario'), COALESCE((SELECT MAX(id_usuario) FROM public.usuarios), 1));
      SELECT setval(pg_get_serial_sequence('public.buzones', 'id_buzon'), COALESCE((SELECT MAX(id_buzon) FROM public.buzones), 1));
    `);

    const mailboxMap = new Map();
    const { rows: mailboxRows } = await client.query(
      `SELECT id_buzon, id_usuario, tipo_buzon FROM public.buzones`
    );
    for (const row of mailboxRows) {
      mailboxMap.set(`${Number(row.id_usuario)}:${row.tipo_buzon}`, Number(row.id_buzon));
    }

    // Contactos personales deterministas (Ana tiene a Luis, Marta, Elena; Luis tiene a Ana)
    await client.query(`
      INSERT INTO public.contactos_personales (id_propietario, id_usuario_contacto, alias) VALUES
        (1, 2, 'Luis Lab'),
        (1, 3, 'Ing. Marta'),
        (1, 4, 'Elena Finanzas'),
        (2, 1, 'Ana')
    `);

    // Grupos de contactos de Ana
    await client.query(`
      INSERT INTO public.grupos_contactos (id_propietario, nombre_grupo) VALUES
        (1, 'Equipo PPI'),
        (1, 'Docencia'),
        (1, 'Grupo Vacio')
    `);

    await client.query(`
      INSERT INTO public.miembros_grupo (id_grupo, id_contacto, id_propietario) VALUES
        (1, 1, 1),
        (1, 2, 1),
        (2, 2, 1),
        (2, 3, 1)
    `);

    for (const item of SEED_EXTENSIONES) {
      await client.query(
        `INSERT INTO public.extensiones_prohibidas (extension, motivo, activa)
         VALUES ($1, $2, TRUE)`,
        [item.extension, item.motivo]
      );
    }

    for (const item of SEED_TERMINOS) {
      await client.query(
        `INSERT INTO public.terminos_prohibidos (termino, mascara, activo)
         VALUES ($1, $2, TRUE)`,
        [item.termino, item.mascara]
      );
    }

    // Mensajes semilla (interno múltiple, interno con anexo, y notificación externa)
    const msg1 = await client.query(
      `INSERT INTO public.mensajes (
        id_remitente_usuario, asunto, cuerpo, es_notificacion_externa, fecha_envio
      ) VALUES ($1, $2, $3, FALSE, NOW() - INTERVAL '2 days')
      RETURNING id_mensaje`,
      [1, "Bienvenida al semestre", "Saludos cordiales para el inicio de ciclo."]
    );
    const idMsg1 = Number(msg1.rows[0].id_mensaje);

    await client.query(
      `INSERT INTO public.entregas_mensaje (id_mensaje, id_buzon, rol_participante, estado_lectura, fecha_lectura)
       VALUES
         ($1, $2, 'REMITENTE', 'LEIDO', NOW() - INTERVAL '2 days'),
         ($1, $3, 'PARA', 'NO_LEIDO', NULL),
         ($1, $4, 'CC', 'LEIDO', NOW() - INTERVAL '1 day')`,
      [idMsg1, mailboxMap.get("1:SALIDA"), mailboxMap.get("2:ENTRADA"), mailboxMap.get("4:ENTRADA")]
    );

    const msg2 = await client.query(
      `INSERT INTO public.mensajes (
        id_remitente_usuario, asunto, cuerpo, es_notificacion_externa, fecha_envio
      ) VALUES ($1, $2, $3, FALSE, NOW() - INTERVAL '1 day')
      RETURNING id_mensaje`,
      [3, "Entrega de avance", "Por favor revisar el documento de avance adjunto."]
    );
    const idMsg2 = Number(msg2.rows[0].id_mensaje);

    await client.query(
      `INSERT INTO public.entregas_mensaje (id_mensaje, id_buzon, rol_participante, estado_lectura, fecha_lectura)
       VALUES
         ($1, $2, 'REMITENTE', 'LEIDO', NOW() - INTERVAL '1 day'),
         ($1, $3, 'PARA', 'NO_LEIDO', NULL)`,
      [idMsg2, mailboxMap.get("3:SALIDA"), mailboxMap.get("1:ENTRADA")]
    );

    const seedAttachmentBuffer = Buffer.from("Contenido de prueba para anexo semilla UES.", "utf8");
    const adjRes = await client.query(
      `INSERT INTO public.adjuntos (
        id_mensaje, nombre_original, extension, tamano_bytes, ruta_almacenamiento, estado_seguridad
      ) VALUES ($1, 'guia-avance.txt', '.txt', $2, 'db://seed-guia-avance.txt', 'APROBADO')
      RETURNING id_adjunto`,
      [idMsg2, seedAttachmentBuffer.length]
    );
    await client.query(
      `INSERT INTO public.adjuntos_datos (id_adjunto, contenido) VALUES ($1, $2)`,
      [Number(adjRes.rows[0].id_adjunto), seedAttachmentBuffer]
    );

    const msg3 = await client.query(
      `INSERT INTO public.mensajes (
        id_remitente_usuario, origen_sistema_externo, asunto, cuerpo, es_notificacion_externa, clave_idempotencia, fecha_envio
      ) VALUES ($1, 'BIBLIOTECA', $2, $3, TRUE, 'seed-bib-001', NOW() - INTERVAL '12 hours')
      RETURNING id_mensaje`,
      [
        null,
        "Recordatorio de devolución",
        "Tienes un ejemplar próximo a vencer en biblioteca.",
      ]
    );
    const idMsg3 = Number(msg3.rows[0].id_mensaje);

    await client.query(
      `INSERT INTO public.entregas_mensaje (id_mensaje, id_buzon, rol_participante, estado_lectura)
       VALUES ($1, $2, 'PARA', 'NO_LEIDO')`,
      [idMsg3, mailboxMap.get("6:ENTRADA")]
    );

    await client.query(`
      INSERT INTO public.registros_auditoria (id_usuario, tipo_evento, resultado, detalle, fecha_evento) VALUES
        (1, 'LOGIN_EXITO', 'EXITO', 'Inicio de sesión semilla', NOW() - INTERVAL '2 days'),
        (1, 'MENSAJE_ENVIADO', 'EXITO', 'Envío semilla a luis.estudiante@example.test', NOW() - INTERVAL '2 days'),
        (5, 'ADMIN_EXTENSION_LISTA', 'EXITO', 'Blacklist inicial cargada', NOW() - INTERVAL '1 day')
    `);

    await client.query("COMMIT");
    return {
      database: dbName,
      users: SEED_USERS.length,
      messages: 3,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const isEntryPoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  const migrationPool = createMigrationPool();
  restoreSeed(migrationPool)
    .then(async (result) => {
      console.log(JSON.stringify({ ok: true, ...result }));
      await migrationPool.end();
    })
    .catch(async (error) => {
      console.error("Error al ejecutar seed:", error.message);
      await migrationPool.end().catch(() => {});
      process.exit(1);
    });
}
