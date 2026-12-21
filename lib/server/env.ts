// Reading keys from environment variables, forgiving the usual copy-paste mistakes.

/**
 * A PEM key from an env var. Accepts the one-line form with \n, real line breaks,
 * and a value pasted together with its surrounding quotes (as make-pass-keys prints it).
 */
export function pemFromEnv(name: string): string | null {
  let value = process.env[name]?.trim();
  if (!value) return null;
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return value.replace(/\\n/g, "\n");
}

/** Plain-words message for a server that isn't set up yet. */
export const SETUP_PROBLEM = "The server isn't set up correctly yet (missing or wrong keys). Please tell the mess office.";
