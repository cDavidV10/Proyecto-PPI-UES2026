export const PORT = Number(process.env.APP_PORT ?? process.env.PORT ?? 3000);

export const databaseConfig = {
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT ?? 5432),
  database: process.env.DB_NAME ?? "mensajeria_db",
  user: process.env.DB_USER ?? "app_user",
  password: process.env.DB_PASS,
  sslMode: process.env.DB_SSLMODE ?? "verify-full",
  sslRootCert: process.env.DB_SSLROOTCERT,
  max: Number(process.env.DB_POOL_MAX ?? 10),
  connectionTimeoutMillis: Number(process.env.DB_CONNECTION_TIMEOUT_MS ?? 5000),
};
