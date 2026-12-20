// Meal Pass: a signed QR code for one student, one meal.
// The server signs with an Ed25519 PRIVATE key (env MEAL_PASS_PRIVATE_KEY).
// The counter device checks with the PUBLIC key only, so it can verify passes
// offline but can never make fake ones.
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

export interface PassPayload {
  s: string; // student id
  m: string; // meal id
  h: string; // hostel id
  d: string; // meal date, YYYY-MM-DD
  t: string; // meal type, e.g. "lunch"
}

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

/** Make the pass text that goes inside the QR code: "<payload>.<signature>". */
export function signPass(payload: PassPayload, privateKeyPem: string): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const sig = sign(null, body, createPrivateKey(privateKeyPem));
  return `${b64url(body)}.${b64url(sig)}`;
}

/**
 * Check a pass. Returns the payload if the signature is real and it is for the
 * expected meal; otherwise null. Never throws on bad input.
 */
export function verifyPass(
  token: string,
  publicKeyPem: string,
  expect?: { mealId?: string; hostelId?: string },
): PassPayload | null {
  try {
    const [bodyPart, sigPart, extra] = token.split(".");
    if (!bodyPart || !sigPart || extra !== undefined) return null;
    const body = Buffer.from(bodyPart, "base64url");
    const sig = Buffer.from(sigPart, "base64url");
    if (!verify(null, body, createPublicKey(publicKeyPem), sig)) return null;
    const payload = JSON.parse(body.toString("utf8")) as PassPayload;
    if (expect?.mealId && payload.m !== expect.mealId) return null;
    if (expect?.hostelId && payload.h !== expect.hostelId) return null;
    return payload;
  } catch {
    return null;
  }
}

/** Counter side: remembers accepted passes so the same pass can't be used twice. */
export function acceptOnce(seen: Set<string>, payload: PassPayload): boolean {
  const key = `${payload.m}:${payload.s}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}
