// Login codes made by Pashmina itself (the mess office reads them out), used by the web
// routes and by scripts/head-admin.mjs. Plain JavaScript so the script can import it.
import { createHmac, randomInt } from "node:crypto";

// No 0/O or 1/I: codes get read out and typed. 32 symbols, 8 of them: 40 bits.
const LETTERS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/** A fresh code like K7QM4XPD, from the computer's secure random numbers. @returns {string} */
export function newLoginCode() {
  return Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
}

/** What a person typed ("k7qm-4xpd") as a code, or null. @param {unknown} typed @returns {string | null} */
export function normalCode(typed) {
  const code = String(typed ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return code.length === 8 ? code : null;
}

/** Easier to read out: K7QM-4XPD @param {string} code */
export const showCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;

/**
 * The scrambled form kept in the database. It is mixed with the server's secret key, so
 * someone who only sees the database can't work out the code from it.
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
