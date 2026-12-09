import bcrypt from "bcryptjs";

const BCRYPT_ROUNDS = 10;
const BCRYPT_PATTERN = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

/**
 * Returns true if the stored value already looks like a standard bcrypt hash.
 */
export function isPasswordHash(value) {
  return typeof value === "string" && BCRYPT_PATTERN.test(value);
}

/**
 * Hashes a plaintext password using bcryptjs.
 */
export async function hashPassword(plainText) {
  if (typeof plainText !== "string" || plainText.length === 0) {
    throw new Error("La contraseña a hashear no puede estar vacía.");
  }
  return bcrypt.hash(plainText, BCRYPT_ROUNDS);
}

/**
 * Verifies a plaintext password strictly against a stored bcrypt hash.
 */
export async function verifyPassword(plainText, storedHash) {
  if (typeof plainText !== "string" || plainText.length === 0) return false;
  if (!isPasswordHash(storedHash)) return false;
  return bcrypt.compare(plainText, storedHash);
}
