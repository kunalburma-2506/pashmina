// Shared by the scripts that talk to the database directly (db-setup, db-schedule).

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
  const u = new URL(raw.replace(/\[YOUR[-_A-Z]*PASSWORD\]/i, "x"));
  u.password = encodeURIComponent(password);
  return u.toString();
}

export const PASSWORD_MISSING =
  "SUPABASE_DB_URL still shows [YOUR-PASSWORD]: put your database password on the SUPABASE_DB_PASSWORD line in .env.local.";

/** Settings for pg.Client. Supabase needs SSL; a local test database does not. */
export function clientOptions(dbUrl) {
  const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(dbUrl);
  return { connectionString: dbUrl, ssl: isLocal ? false : { rejectUnauthorized: false } };
}

/** A plain-words hint for the usual connection mistakes (or null). */
export function connectionHint(e) {
  if (["ENOTFOUND", "ENETUNREACH", "EAI_AGAIN"].includes(e.code)) {
    return (
      "Hint: use the 'Session pooler' connection string (Supabase > Connect), not 'Direct connection'.\n" +
      "The direct one needs IPv6, which most home and hostel networks don't have."
    );
  }
  if (/password authentication failed/i.test(e.message)) {
    return "Hint: the database password is wrong. Check SUPABASE_DB_PASSWORD in .env.local (Supabase > Project Settings > Database lets you reset it).";
  }
  return null;
}
