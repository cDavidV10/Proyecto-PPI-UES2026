import { readFileSync } from "node:fs";
import { createMigrationPool } from "./migration-pool.js";
import { applyMinimalPrivilegeAppUser } from "./setup-app-user.js";

/**
 * Deja la base lista para Mensajería + Campus en un solo paso y en el orden correcto:
 *   1. db/schema.sql            (esquema oficial, incluye usuarios.idp_id; es idempotente)
 *   2. db/identidades-campus.sql (tabla de vínculos issuer + sub)
 *   3. catálogos mínimos         (extensiones y términos prohibidos, sin usuarios)
 *   4. permisos de app_user      (después de crear las tablas, para que las cubra)
 *
 * No borra datos ni carga usuarios de prueba: con Campus + JIT cada persona se crea
 * sola en su primer inicio de sesión. Se puede ejecutar varias veces sin problema.
 *
 * Uso: npm run db:reconstruir
 */
const EXTENSIONES = [
  [".exe", "Ejecutable Windows no permitido"],
  [".bat", "Script por lotes no permitido"],
  [".sh", "Script de shell no permitido"],
  [".js", "Script JavaScript no permitido"],
  [".msi", "Instalador no permitido"],
];
const TERMINOS = [
  ["idiota", "******"],
  ["estupido", "********"],
  ["pedazo de inutil", "**** ******"],
];

const sql = (name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const pool = createMigrationPool();

try {
  const info = await pool.query("SELECT current_database() AS db, current_user AS usr");
  console.log(`Base: ${info.rows[0].db} | usuario de migraciones: ${info.rows[0].usr}`);

  await pool.query(sql("schema.sql"));
  console.log("1/4 Esquema oficial aplicado (schema.sql)");

  await pool.query(sql("identidades-campus.sql"));
  console.log("2/4 Tabla identidades_campus lista");

  for (const [extension, motivo] of EXTENSIONES) {
    await pool.query(
      "INSERT INTO public.extensiones_prohibidas (extension, motivo) VALUES ($1, $2) ON CONFLICT (extension) DO NOTHING",
      [extension, motivo],
    );
  }
  for (const [termino, mascara] of TERMINOS) {
    await pool.query(
      "INSERT INTO public.terminos_prohibidos (termino, mascara) VALUES ($1, $2) ON CONFLICT (termino) DO NOTHING",
      [termino, mascara],
    );
  }
  console.log("3/4 Catálogos mínimos cargados");

  await applyMinimalPrivilegeAppUser(pool);
  console.log("4/4 Permisos de app_user configurados");

  const check = await pool.query(
    `SELECT
       EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema='public' AND table_name='usuarios' AND column_name='idp_id') AS idp_id,
       to_regclass('public.identidades_campus') IS NOT NULL AS identidades_campus`,
  );
  const { idp_id, identidades_campus } = check.rows[0];
  console.log(`Verificación: usuarios.idp_id=${idp_id} | identidades_campus=${identidades_campus}`);
  if (!idp_id || !identidades_campus) throw new Error("La verificación final falló.");
  console.log("Base de datos lista. Reinicia la app: docker compose up -d --build");
} finally {
  await pool.end();
}
