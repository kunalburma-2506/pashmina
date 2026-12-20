import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signPass, type PassPayload } from "../lib/mealPass";
import { MAX_ITEMS, prepareSyncEntries } from "../lib/server/counterSync";

const keys = generateKeyPairSync("ed25519");
const priv = keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const pub = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const pass: PassPayload = { s: "asha", m: "lunch-21", h: "chinar", d: "2026-12-21", t: "lunch" };
const usedAt = "2026-12-21T07:40:00.000Z";

describe("counter sync: server re-checks every pass", () => {
  it("keeps real passes", () => {
    const r = prepareSyncEntries([{ mealId: "lunch-21", studentId: "asha", token: signPass(pass, priv), usedAt }], pub);
    expect(r).toEqual({ entries: [{ meal_id: "lunch-21", student_id: "asha", used_at: usedAt }], rejected: [] });
  });

  it("rejects a pass whose claimed meal or student doesn't match the signed one", () => {
    const token = signPass(pass, priv);
    const r = prepareSyncEntries(
      [
        { mealId: "dinner-21", studentId: "asha", token, usedAt },
        { mealId: "lunch-21", studentId: "ravi", token, usedAt },
      ],
      pub,
    );
    expect(r?.entries).toEqual([]);
    expect(r?.rejected.map((x) => x.student_id)).toEqual(["asha", "ravi"]);
  });

  it("rejects fake passes", () => {
    const other = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const r = prepareSyncEntries([{ mealId: "lunch-21", studentId: "asha", token: signPass(pass, other), usedAt }], pub);
    expect(r?.rejected).toEqual([{ meal_id: "lunch-21", student_id: "asha", result: "rejected" }]);
  });

  it("a bad time becomes now instead of failing", () => {
    const r = prepareSyncEntries([{ mealId: "lunch-21", studentId: "asha", token: signPass(pass, priv), usedAt: "soon" }], pub);
    expect(Number.isNaN(Date.parse(r!.entries[0].used_at))).toBe(false);
  });

  it("ignores junk items and refuses oversized or non-list bodies", () => {
    expect(prepareSyncEntries([null, 5, { mealId: 1 }], pub)).toEqual({ entries: [], rejected: [] });
    expect(prepareSyncEntries("nope", pub)).toBeNull();
    expect(prepareSyncEntries(new Array(MAX_ITEMS + 1).fill({}), pub)).toBeNull();
  });
});
