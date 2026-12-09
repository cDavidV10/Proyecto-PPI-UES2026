import { pathToFileURL } from "node:url";
import { createMigrationPool } from "./migration-pool.js";

function quoteIdent(name) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/i.test(name)) {
    throw new Error(`Identificador PostgreSQL inválido: ${name}`);
  }
  return `"${name}"`;
}

function quoteLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

/**
 * Configura el rol de aplicación (por defecto `app_user`) sin privilegios DDL ni
 * TRUNCATE, con acceso SELECT/INSERT/UPDATE y DELETE limitado únicamente a las
 * tablas funcionales que requieren borrado (manteniendo registros_auditoria inmutable).
 */
export async function applyMinimalPrivilegeAppUser(
  adminPool,
  {
    appUser = process.env.DB_APP_USER?.trim() || process.env.DB_USER?.trim() || "app_user",
    appPassword = process.env.DB_APP_PASS || process.env.DB_PASS || "",
    migrationUser = process.env.DB_MIGRATION_USER?.trim() || "ues",
  } = {},
) {
  if (!appUser || appUser === migrationUser) {
    throw new Error("DB_USER para app_user debe ser distinto al usuario de migraciones.");
  }
  if (!appPassword) {
    throw new Error("Se requiere contraseña para configurar el rol app_user.");
  }

  const roleIdent = quoteIdent(appUser);
  const migIdent = quoteIdent(migrationUser);
  const passLit = quoteLiteral(appPassword);

  const client = await adminPool.connect();
  try {
    await client.query("BEGIN");

    const roleExists = await client.query(
      "SELECT 1 FROM pg_roles WHERE rolname = $1",
      [appUser],
    );
    if (roleExists.rowCount === 0) {
      await client.query(
        `CREATE ROLE ${roleIdent} WITH LOGIN PASSWORD ${passLit} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION`,
      );
    } else {
      await client.query(
        `ALTER ROLE ${roleIdent} WITH LOGIN PASSWORD ${passLit} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION`,
      );
    }

    await client.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
    await client.query(`REVOKE ALL ON SCHEMA public FROM ${roleIdent}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${roleIdent}`);

    await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${roleIdent}`);
    await client.query(`GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ${roleIdent}`);

    await client.query(
      `GRANT DELETE ON
         public.contactos_personales,
         public.grupos_contactos,
         public.miembros_grupo,
         public.extensiones_prohibidas,
         public.terminos_prohibidos,
         public.borradores_mensaje
       TO ${roleIdent}`,
    );

    // Auditoría estrictamente inmutable para app_user
    await client.query(
      `REVOKE UPDATE, DELETE, TRUNCATE ON public.registros_auditoria FROM ${roleIdent}`,
    );

    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${roleIdent}`);

    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${migIdent} IN SCHEMA public
       REVOKE ALL ON TABLES FROM ${roleIdent}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${migIdent} IN SCHEMA public
       GRANT SELECT, INSERT, UPDATE ON TABLES TO ${roleIdent}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${migIdent} IN SCHEMA public
       GRANT USAGE, SELECT ON SEQUENCES TO ${roleIdent}`,
    );

    await client.query("COMMIT");
    return { appUser, ok: true };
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
  const pool = createMigrationPool();
  applyMinimalPrivilegeAppUser(pool)
    .then(async (result) => {
      console.log(JSON.stringify(result));
      await pool.end();
    })
    .catch(async (error) => {
      console.error("Error configurando app_user:", error.message);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
