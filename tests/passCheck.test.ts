import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signPass, verifyPass, type PassPayload } from "../lib/mealPass";
import {
  checkPassAtCounter,
  fromBase64Url,
  rawKeyFromPem,
  readPass,
  verdictText,
  type CounterMeal,
} from "../lib/passCheck";

const keys = generateKeyPairSync("ed25519");
const priv = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const pub = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const raw = rawKeyFromPem(pub)!;

const lunch: CounterMeal = { id: "lunch-21", hostelId: "chinar", date: "2026-12-21", type: "lunch" };
const pass: PassPayload = { s: "student-asha-0001", m: "lunch-21", h: "chinar", d: "2026-12-21", t: "lunch" };
const never = () => undefined;

describe("counter: reading the public key", () => {
  it("gets the raw 32-byte key from the PEM the server sends", () => {
    expect(raw).toHaveLength(32);
  });

  it("accepts the one-line .env form with \\n", () => {
    expect(rawKeyFromPem(pub.trim().replace(/\n/g, "\\n"))).toEqual(raw);
  });

  it("refuses something that isn't an Ed25519 public key", () => {
    expect(rawKeyFromPem("hello")).toBeNull();
    const rsa = generateKeyPairSync("rsa", { modulusLength: 1024 }).publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(rawKeyFromPem(rsa)).toBeNull();
  });
});

describe("counter: checking a pass offline", () => {
  it("a real pass for this meal is accepted", async () => {
    const v = await checkPassAtCounter(signPass(pass, priv), raw, lunch, never);
    expect(v).toEqual({ ok: true, payload: pass });
  });

  it("agrees with the server's check on real and edited passes", async () => {
    const token = signPass(pass, priv);
    expect((await readPass(token, raw)).ok).toBe(verifyPass(token, pub) !== null);
    const [, sig] = token.split(".");
    const edited = `${Buffer.from(JSON.stringify({ ...pass, s: "student-ravi" })).toString("base64url")}.${sig}`;
    expect((await readPass(edited, raw)).ok).toBe(false);
    expect(verifyPass(edited, pub)).toBeNull();
  });

  it("an edited pass is called fake", async () => {
    const token = signPass(pass, priv);
    const [, sig] = token.split(".");
    const edited = `${Buffer.from(JSON.stringify({ ...pass, m: "dinner-21" })).toString("base64url")}.${sig}`;
    expect(await checkPassAtCounter(edited, raw, lunch, never)).toEqual({ ok: false, problem: "fake" });
  });

  it("a pass signed with another key is called fake", async () => {
    const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    expect((await checkPassAtCounter(signPass(pass, other), raw, lunch, never)).ok).toBe(false);
  });

  it("another meal, day or hostel is refused with the reason", async () => {
    const dinner = signPass({ ...pass, m: "dinner-21", t: "dinner" }, priv);
    expect(await checkPassAtCounter(dinner, raw, lunch, never)).toMatchObject({ ok: false, problem: "other_meal" });
    const yesterday = signPass({ ...pass, d: "2026-12-20" }, priv);
    expect(await checkPassAtCounter(yesterday, raw, lunch, never)).toMatchObject({ ok: false, problem: "other_day" });
    const deodar = signPass({ ...pass, h: "deodar" }, priv);
    expect(await checkPassAtCounter(deodar, raw, lunch, never)).toMatchObject({ ok: false, problem: "other_hostel" });
  });

  it("a pass this counter already accepted is refused with the time", async () => {
    const usedAt = (m: string, s: string) => (m === "lunch-21" && s === pass.s ? "2026-12-21T07:40:00.000Z" : undefined);
    expect(await checkPassAtCounter(signPass(pass, priv), raw, lunch, usedAt)).toMatchObject({
      ok: false,
      problem: "already_used",
      usedAt: "2026-12-21T07:40:00.000Z",
    });
  });

  it("junk never crashes the counter", async () => {
    for (const junk of ["", "hello", "a.b", "a.b.c", "!!!.???", "https://example.com/menu", ".", "x".repeat(5000)]) {
      const v = await checkPassAtCounter(junk, raw, lunch, never);
      expect(v.ok).toBe(false);
    }
  });

  it("a correctly signed pass with missing fields is unreadable", async () => {
    const half = signPass({ s: "x", m: "lunch-21" } as unknown as PassPayload, priv);
    expect(await checkPassAtCounter(half, raw, lunch, never)).toEqual({ ok: false, problem: "unreadable" });
  });

  it("base64url decoding refuses bad characters", () => {
    expect(fromBase64Url("abc+")).toBeNull();
    expect(fromBase64Url("a")).toBeNull();
    expect(Array.from(fromBase64Url("AQID")!)).toEqual([1, 2, 3]);
    expect(Array.from(fromBase64Url("AQI")!)).toEqual([1, 2]);
  });
});

describe("counter: words on screen", () => {
  const t = () => "1:10 pm";
  it("says plainly what happened", async () => {
    const ok = await checkPassAtCounter(signPass(pass, priv), raw, lunch, never);
    expect(verdictText(ok, "lunch", t).title).toBe("Enjoy your meal");
    expect(verdictText({ ok: false, problem: "already_used", usedAt: "x" }, "lunch", t).detail).toContain("1:10 pm");
    expect(verdictText({ ok: false, problem: "other_meal", payload: { ...pass, t: "dinner" } }, "lunch", t).detail).toContain(
      "dinner pass",
    );
  });
});
