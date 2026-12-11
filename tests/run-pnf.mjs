import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const ENV_FILE = ".env.pnf";

function getEnvValue(content, key) {
  const line = content.split(/\r?\n/).find((item) => new RegExp(`^\\s*${key}\\s*=`).test(item));
  if (!line) return "";
  const value = line.slice(line.indexOf("=") + 1).trim();
  return value.replace(/^(['"])(.*)\1$/, "$2");
}

function setEnvValue(content, key, value) {
  const pattern = new RegExp(`^\\s*${key}\\s*=.*$`, "m");
  const line = `${key}=${value}`;
  if (pattern.test(content)) return content.replace(pattern, line);
  return `${content.trimEnd()}\n${line}\n`;
}

function ensurePnfEnvFile() {
  if (existsSync(ENV_FILE)) return;

  if (!existsSync(".env")) {
    throw new Error("No existe .env. Crea primero la configuración normal del proyecto a partir de .env.example.");
  }

  let content = readFileSync(".env", "utf8");
  const originalDbName = getEnvValue(content, "DB_NAME");
  if (!originalDbName) {
    throw new Error("No se encontró DB_NAME en .env. Define primero el nombre de tu base de datos normal.");
  }

  const pnfDbName = /_(test|dev)$/i.test(originalDbName)
    ? originalDbName
    : `${originalDbName}_test`;

  content = setEnvValue(content, "DB_NAME", pnfDbName);
  content = setEnvValue(content, "AUTH_MODE", "LOCAL");
  content = setEnvValue(content, "OIDC_ISSUER", "");
  content = setEnvValue(content, "IDP_ISSUER", "");

  writeFileSync(ENV_FILE, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
  console.log(`[PNF] Se creó ${ENV_FILE} automáticamente a partir de .env.`);
  console.log(`[PNF] Base aislada configurada: ${pnfDbName}`);
  console.log("[PNF] La configuración normal de Campus en .env no fue modificada.");
}

function run(command, args, label, env = process.env) {
  console.log(`\n[PNF] ${label}...`);
  const result = spawnSync(command, args, { stdio: "inherit", env, windowsHide: true });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

let pnfStackStarted = false;
let exitCode = 1;

try {
  ensurePnfEnvFile();
  // Carga las variables del archivo PNF recién creado o ya existente.
  process.loadEnvFile(ENV_FILE);

  const DB_NAME = String(process.env.DB_NAME || "").trim();
  const isolatedDb = /_(test|dev)$/i.test(DB_NAME);
  if (!isolatedDb) {
    throw new Error(`Por seguridad, DB_NAME en ${ENV_FILE} debe terminar en _test o _dev. Valor actual: ${DB_NAME || "no definido"}.`);
  }
  if (!process.env.EXTERNAL_API_KEY) {
    throw new Error(`EXTERNAL_API_KEY no está definida en ${ENV_FILE}.`);
  }

  const composeArgs = [
    "compose", "--env-file", ENV_FILE,
    "-f", "docker-compose.yml",
    "-f", "docker-compose.pnf.yml",
    "up", "-d", "--build", "--force-recreate",
  ];
  const restoreArgs = ["compose", "up", "-d", "--build", "--force-recreate"];

  // Marcar antes de levantar: Compose podría crear algunos servicios y fallar después.
  pnfStackStarted = true;
  const upStatus = run(
    "docker",
    composeArgs,
    "Levantando stack aislado con autenticación LOCAL",
    { ...process.env, APP_ENV_FILE: ENV_FILE },
  );
  if (upStatus !== 0) throw new Error(`docker compose terminó con código ${upStatus}`);

  exitCode = run(process.execPath, ["./tests/pnf-docker.mjs"], "Ejecutando escenarios no funcionales", process.env);
} catch (error) {
  console.error("\n[PNF] No se pudo completar la preparación o ejecución:", error.message);
  if (error.code === "ENOENT" && String(error.message).toLowerCase().includes("docker")) {
    console.error("[PNF] Verifica que Docker Desktop esté instalado y en ejecución.");
  }
  exitCode = 1;
} finally {
  if (pnfStackStarted) {
    const restoreStatus = run(
      "docker",
      ["compose", "up", "-d", "--build", "--force-recreate"],
      "Restaurando configuración normal de Campus desde .env",
      { ...process.env, APP_ENV_FILE: ".env" },
    );
    if (restoreStatus !== 0) {
      console.error("[PNF] ADVERTENCIA: no se pudo restaurar automáticamente el stack normal. Ejecuta: docker compose up -d --build --force-recreate");
      exitCode = 1;
    }
  }
}

process.exitCode = exitCode;
