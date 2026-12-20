// Meal Pass checking for the COUNTER device. Works in the browser with no internet:
// it needs only the public key (downloaded once) and today's meal list.
// No Node.js imports here, so the same code runs on the phone and in tests.
// It must agree with verifyPass() in lib/mealPass.ts (tests/passCheck.test.ts checks that).
import { verifyAsync } from "@noble/ed25519";
import type { PassPayload } from "./mealPass";

export type PassProblem =
  | "unreadable" // not a Pashmina pass, or damaged
  | "fake" // signature doesn't match: edited or made by someone else
  | "other_hostel"
  | "other_day"
  | "other_meal"
  | "already_used";

export type PassVerdict =
  | { ok: true; payload: PassPayload }
  | { ok: false; problem: PassProblem; payload?: PassPayload; usedAt?: string };

/** Decode base64url text to bytes, without Node's Buffer. Returns null on bad input. */
export function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return null;
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// An Ed25519 public key in PEM ("SPKI") form is always these 12 bytes, then the 32-byte key.
const SPKI_PREFIX = [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];

/** Turn the PEM public key from /api/pass/public-key into the raw 32 bytes. */
export function rawKeyFromPem(pem: string): Uint8Array | null {
  const body = pem
    .replace(/\\n/g, "\n")
    .replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");
  let der: Uint8Array;
  try {
    const bin = atob(body);
    der = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  if (der.length !== 44 || !SPKI_PREFIX.every((b, i) => der[i] === b)) return null;
  return der.slice(12);
}

function isPayload(x: unknown): x is PassPayload {
  if (!x || typeof x !== "object") return false;
  const p = x as Record<string, unknown>;
  return ["s", "m", "h", "d", "t"].every((k) => typeof p[k] === "string" && (p[k] as string).length > 0);
}

/** Step 1: is this a real, untouched Pashmina pass? */
export async function readPass(token: string, rawPublicKey: Uint8Array): Promise<PassVerdict> {
  const parts = token.trim().split(".");
  if (parts.length !== 2) return { ok: false, problem: "unreadable" };
  const body = fromBase64Url(parts[0]);
  const sig = fromBase64Url(parts[1]);
  if (!body || !sig || sig.length !== 64) return { ok: false, problem: "unreadable" };

  let valid = false;
  try {
    // zip215: false = strict RFC 8032 rules, the same as Node's crypto.verify.
    valid = await verifyAsync(sig, body, rawPublicKey, { zip215: false });
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, problem: "fake" };

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return { ok: false, problem: "unreadable" };
  }
  if (!isPayload(payload)) return { ok: false, problem: "unreadable" };
  return { ok: true, payload };
}

export interface CounterMeal {
  id: string;
  hostelId: string;
  date: string; // YYYY-MM-DD (India time)
  type: string;
}

/**
 * Step 2: is it for THIS hostel, today, and the meal being served now,
 * and has it not been used yet? `usedAt` looks up passes this counter already accepted.
 */
export async function checkPassAtCounter(
  token: string,
  rawPublicKey: Uint8Array,
  meal: CounterMeal,
  usedAt: (mealId: string, studentId: string) => string | undefined,
): Promise<PassVerdict> {
  const read = await readPass(token, rawPublicKey);
  if (!read.ok) return read;
  const p = read.payload;
  if (p.h !== meal.hostelId) return { ok: false, problem: "other_hostel", payload: p };
  if (p.d !== meal.date) return { ok: false, problem: "other_day", payload: p };
  if (p.m !== meal.id) return { ok: false, problem: "other_meal", payload: p };
  const used = usedAt(p.m, p.s);
  if (used) return { ok: false, problem: "already_used", payload: p, usedAt: used };
  return { ok: true, payload: p };
}

/** Big, plain words for the counter screen. */
export function verdictText(v: PassVerdict, servingType: string, timeText: (iso: string) => string): { title: string; detail: string } {
  if (v.ok) return { title: "Enjoy your meal", detail: `Valid ${servingType} pass · ID …${v.payload.s.slice(-4)}` };
  switch (v.problem) {
    case "already_used":
      return { title: "Already used", detail: `This pass was used at ${v.usedAt ? timeText(v.usedAt) : "an earlier time"}.` };
    case "other_meal":
      return { title: "Wrong meal", detail: `This is a ${v.payload?.t ?? "different"} pass. Now serving ${servingType}.` };
    case "other_day":
      return { title: "Wrong day", detail: `This pass is for ${v.payload?.d ?? "another day"}.` };
    case "other_hostel":
      return { title: "Other hostel", detail: "This pass belongs to a different hostel's mess." };
    case "fake":
      return { title: "Not a valid pass", detail: "The pass was changed or not made by Pashmina. Ask for the app screen." };
    default:
      return { title: "Can't read this", detail: "Not a Pashmina Meal Pass. Ask the student to open Pass in the app." };
  }
}
