import { readFileSync } from "node:fs";
import pg from "pg";
import { databaseConfig } from "../server/config.js";

function resolveSslOption(sslMode, sslRootCert) {
  const mode = String(sslMode || "disable").toLowerCase();
  if (mode === "disable" || mode === "allow" || mode === "prefer") {
    return false;
  }
  if (mode === "verify-full" && sslRootCert) {
    return {
      rejectUnauthorized: true,
      ca: readFileSync(sslRootCert, "utf8"),
    };
  }
  return { rejectUnauthorized: false };
}

/**
 * Crea un Pool con el rol administrativo/migraciones configurado
 * (DB_MIGRATION_USER / DB_MIGRATION_PASS) o usa DB_USER / DB_PASS por defecto.
 */
export function createMigrationPool(databaseOverride) {
  return new pg.Pool({
    host: databaseConfig.host,
    port: databaseConfig.port,
    database: databaseOverride ?? databaseConfig.database,
    user: process.env.DB_MIGRATION_USER?.trim() || databaseConfig.user,
    password: process.env.DB_MIGRATION_PASS ?? databaseConfig.password,
    ssl: resolveSslOption(databaseConfig.sslMode, databaseConfig.sslRootCert),
    max: 5,
    connectionTimeoutMillis: databaseConfig.connectionTimeoutMillis,
  });
}
