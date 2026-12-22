// Login codes made by Pashmina itself (the mess office reads them out), used by the web
// routes and by scripts/head-admin.mjs. Plain JavaScript so the script can import it.
import { createHmac, randomInt } from "node:crypto";

/** A fresh 6-digit code from the computer's secure random numbers. @returns {string} */
export function newLoginCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/**
 * The scrambled form kept in the database. It is mixed with the server's secret key, so
 * someone who only sees the database can't try all million codes to find the right one.
 * @param {string} phone 91XXXXXXXXXX
 * @param {string} code
 * @param {string} secret SUPABASE_SERVICE_ROLE_KEY
 * @returns {string}
 */
export function hashLoginCode(phone, code, secret) {
  if (!secret) throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY");
  return createHmac("sha256", secret).update(`pashmina-login-code:${phone}:${code}`).digest("hex");
}

/**
 * Any usual way of typing an Indian mobile number -> 91XXXXXXXXXX, or null.
 * @param {unknown} typed
 * @returns {string | null}
 */
export function normalPhone(typed) {
  const digits = String(typed ?? "").replace(/\D/g, "").replace(/^0(?=\d{10}$)/, "");
  const full = digits.length === 10 ? `91${digits}` : digits;
  return /^91[6-9]\d{9}$/.test(full) ? full : null;
}
