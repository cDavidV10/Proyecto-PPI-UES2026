import { readFileSync } from "node:fs";
import pg from "pg";
import { databaseConfig } from "./config.js";

const { Pool, Client } = pg;

function createSslConfig() {
  const mode = databaseConfig.sslMode.toLowerCase();

  if (mode === "disable") return false;
  if (!["require", "verify-ca", "verify-full"].includes(mode)) {
    throw new Error(
      "DB_SSLMODE debe ser disable, require, verify-ca o verify-full",
    );
  }

  const ssl = { rejectUnauthorized: mode !== "require" };
  if (databaseConfig.sslRootCert) {
    ssl.ca = readFileSync(databaseConfig.sslRootCert, "utf8");
  }
  return ssl;
}

export const pool = new Pool({
  host: databaseConfig.host,
  port: databaseConfig.port,
  database: databaseConfig.database,
  user: databaseConfig.user,
  password: databaseConfig.password,
  ssl: createSslConfig(),
  max: databaseConfig.max,
  connectionTimeoutMillis: databaseConfig.connectionTimeoutMillis,
});

export function createNotificationClient() {
  return new Client({
    host: databaseConfig.host,
    port: databaseConfig.port,
    database: databaseConfig.database,
    user: databaseConfig.user,
    password: databaseConfig.password,
    ssl: createSslConfig(),
    connectionTimeoutMillis: databaseConfig.connectionTimeoutMillis,
  });
}

pool.on("error", (error) => {
  console.error("Error inesperado en el pool de PostgreSQL:", error.message);
});

export async function checkDatabaseConnection() {
  const result = await pool.query("SELECT 1 AS conectado");
  return result.rows[0].conectado === 1;
}
