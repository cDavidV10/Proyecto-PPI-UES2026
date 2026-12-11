import { pathToFileURL } from "node:url";
import { createMigrationPool } from "./migration-pool.js";
import { hashPassword, isPasswordHash } from "../server/passwords.js";

/**
 * Convierte contraseñas heredadas en texto plano a hashes bcrypt dentro de
 * public.usuarios conservando exactamente la misma clave de acceso.
 * Es idempotente: omite filas que ya contienen hash bcrypt o NULL.
 */
export async function migratePlaintextPasswords(dbPool) {
  const client = await dbPool.connect();
  let migrated = 0;
  let alreadyHashed = 0;
  let emptyPassword = 0;

  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT id_usuario, correo_institucional, password
       FROM public.usuarios
       ORDER BY id_usuario ASC
       FOR UPDATE`
    );

    for (const row of rows) {
      if (row.password == null || row.password === "") {
        emptyPassword += 1;
        continue;
      }
      if (isPasswordHash(row.password)) {
        alreadyHashed += 1;
        continue;
      }

      const hashed = await hashPassword(row.password);
      await client.query(
        `UPDATE public.usuarios
         SET password = $1
         WHERE id_usuario = $2`,
        [hashed, row.id_usuario]
      );
      migrated += 1;
    }

    await client.query("COMMIT");
    return {
      total: rows.length,
      migrated,
      alreadyHashed,
      emptyPassword,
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
  migratePlaintextPasswords(migrationPool)
    .then(async (summary) => {
      console.log(JSON.stringify({ ok: true, ...summary }));
      await migrationPool.end();
    })
    .catch(async (error) => {
      console.error("Error al migrar contraseñas:", error.message);
      await migrationPool.end().catch(() => {});
      process.exit(1);
    });
}
