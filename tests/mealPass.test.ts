import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { acceptOnce, signPass, verifyPass, type PassPayload } from "../lib/mealPass";

const keys = generateKeyPairSync("ed25519");
const priv = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const pub = keys.publicKey.export({ type: "spki", format: "pem" }).toString();

const pass: PassPayload = { s: "asha", m: "lunch-21", h: "chinar", d: "2026-12-21", t: "lunch" };

describe("Meal Pass", () => {
  it("a real pass checks out offline with only the public key", () => {
    const token = signPass(pass, priv);
    expect(verifyPass(token, pub)).toEqual(pass);
    expect(verifyPass(token, pub, { mealId: "lunch-21", hostelId: "chinar" })).toEqual(pass);
  });

  it("a pass for another meal or hostel is refused", () => {
    const token = signPass(pass, priv);
    expect(verifyPass(token, pub, { mealId: "dinner-21" })).toBeNull();
    expect(verifyPass(token, pub, { hostelId: "deodar" })).toBeNull();
  });

  it("an edited pass is refused", () => {
    const token = signPass(pass, priv);
    const [, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...pass, s: "ravi" })).toString("base64url");
    expect(verifyPass(`${forged}.${sig}`, pub)).toBeNull();
  });

  it("a pass signed with another key is refused", () => {
    const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    expect(verifyPass(signPass(pass, other), pub)).toBeNull();
  });

  it("junk never crashes the counter", () => {
    expect(verifyPass("", pub)).toBeNull();
    expect(verifyPass("abc", pub)).toBeNull();
    expect(verifyPass("a.b.c", pub)).toBeNull();
  });

  it("the counter accepts a pass only once", () => {
    const seen = new Set<string>();
    expect(acceptOnce(seen, pass)).toBe(true);
    expect(acceptOnce(seen, pass)).toBe(false);
    expect(acceptOnce(seen, { ...pass, m: "dinner-21" })).toBe(true);
  });
});
