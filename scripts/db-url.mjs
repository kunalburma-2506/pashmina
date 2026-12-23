// Shared by the scripts that talk to the database directly (db-setup, db-schedule, head-admin, test-money).
import { readFileSync } from "node:fs";

/** new URL(), but its error never shows the address: there may be a password in it. */
function readAddress(address) {
  try {
    return new URL(address);
  } catch {
    throw new Error(
      "SUPABASE_DB_URL in .env.local can't be read. Leave [YOUR-PASSWORD] in that address as it is, " +
        "and put your database password on its own SUPABASE_DB_PASSWORD line.",
    );
  }
}

/**
 * The connection string. If the password is given on its own line
 * (SUPABASE_DB_PASSWORD), it is put into the address here, with special
 * characters (@ # / ? :) encoded automatically.
 * null = not filled in; "" = the password is still missing.
 */
export function buildDbUrl() {
  const raw = process.env.SUPABASE_DB_URL?.trim();
  const password = process.env.SUPABASE_DB_PASSWORD;
  if (!raw) return null;
  const hasPlaceholder = /\[YOUR[-_A-Z]*PASSWORD\]/i.test(raw);
  if (!password) return hasPlaceholder ? "" : raw;
  const u = readAddress(raw.replace(/\[YOUR[-_A-Z]*PASSWORD\]/i, "x"));
  u.password = encodeURIComponent(password);
  return u.toString();
}

export const PASSWORD_MISSING =
  "SUPABASE_DB_URL still shows [YOUR-PASSWORD]: put your database password on the SUPABASE_DB_PASSWORD line in .env.local.";

// Supabase's own root certificate, as published in its docs (Database > SSL configuration).
// With it the scripts check that the server really is Supabase, before sending the password.
const ROOT_CA = new URL("./supabase-root-ca.crt", import.meta.url);

/** Settings for pg.Client. Supabase needs SSL; a local test database does not. */
export function clientOptions(dbUrl) {
  const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl);
  if (isLocal) return { connectionString: dbUrl, ssl: false };
  // An "sslmode=..." in the address would quietly win over the check below.
  let address = dbUrl;
  if (/[?&](ssl|uselibpqcompat)/i.test(dbUrl)) {
    const u = readAddress(dbUrl);
    for (const key of [...u.searchParams.keys()]) if (key.startsWith("ssl") || key === "uselibpqcompat") u.searchParams.delete(key);
    address = u.toString();
  }
  return { connectionString: address, ssl: { ca: readFileSync(ROOT_CA, "utf8"), rejectUnauthorized: true } };
}

/** A plain-words hint for the usual connection mistakes (or null). */
export function connectionHint(e) {
  if (["ENOTFOUND", "ENETUNREACH", "EAI_AGAIN"].includes(e.code)) {
    return (
      "Hint: use the 'Session pooler' connection string (Supabase > Connect), not 'Direct connection'.\n" +
      "The direct one needs IPv6, which most home and hostel networks don't have."
    );
  }
  if (/certificate|self.signed|altname/i.test(`${e.code} ${e.message}`)) {
    return (
      "Stopped before sending the password: this server couldn't prove that it is Supabase.\n" +
      "Hint: check the address in SUPABASE_DB_URL, and try again on another network (not public wifi)."
    );
  }
  if (/password authentication failed/i.test(e.message)) {
    return "Hint: the database password is wrong. Check SUPABASE_DB_PASSWORD in .env.local (Supabase > Project Settings > Database lets you reset it).";
  }
  return null;
}
