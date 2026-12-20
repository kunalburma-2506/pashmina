import { describe, expect, it } from "vitest";
import {
  creditAmount,
  nextStatus,
  recheckAction,
  rupees,
  threadSteps,
  validTopup,
} from "../lib/rules/wallet";

describe("wallet rules (plan.md section 3)", () => {
  it("rule 1 + 2: pending can become paid or failed", () => {
    expect(nextStatus("pending", "paid")).toEqual({ status: "paid", changed: true });
    expect(nextStatus("pending", "failed")).toEqual({ status: "failed", changed: true });
  });

  it("rule 2: paid and failed never change again", () => {
    expect(nextStatus("paid", "failed")).toEqual({ status: "paid", changed: false });
    expect(nextStatus("failed", "paid")).toEqual({ status: "failed", changed: false });
  });

  it("rule 4: the same confirmation twice credits only once", () => {
    let status = "pending" as const as "pending" | "paid" | "failed";
    let balance = 0;
    for (let i = 0; i < 2; i++) {
      balance += creditAmount(status, "paid", 20000);
      status = nextStatus(status, "paid").status;
    }
    expect(balance).toBe(20000);
  });

  it("rule 5: re-check waits 2 minutes, gives up after 30", () => {
    const start = new Date("2026-12-21T10:00:00Z");
    const at = (min: number) => new Date(start.getTime() + min * 60_000);
    expect(recheckAction(start, at(1), "created")).toBe("too_new");
    expect(recheckAction(start, at(1), "paid")).toBe("mark_paid");
    expect(recheckAction(start, at(5), "attempted")).toBe("wait");
    expect(recheckAction(start, at(5), null)).toBe("wait");
    expect(recheckAction(start, at(30), "created")).toBe("mark_failed");
    expect(recheckAction(start, at(45), "paid")).toBe("mark_paid");
  });

  it("top-up limits are ₹50 to ₹5,000 in whole paise", () => {
    expect(validTopup(5000)).toBe(true);
    expect(validTopup(500000)).toBe(true);
    expect(validTopup(4999)).toBe(false);
    expect(validTopup(500001)).toBe(false);
    expect(validTopup(10000.5)).toBe(false);
    expect(validTopup("10000")).toBe(false);
  });

  it("shows rupees from paise", () => {
    expect(rupees(12550)).toBe("₹125.50");
    expect(rupees(100000)).toBe("₹1,000");
    expect(rupees(-7000)).toBe("-₹70");
  });

  it("Ledger Thread steps say plainly where the money is", () => {
    expect(threadSteps("pending").map((s) => s.done)).toEqual([true, false, false]);
    expect(threadSteps("paid").every((s) => s.done)).toBe(true);
    expect(threadSteps("failed")[1]).toEqual({ label: "Failed, no money taken", done: true, bad: true });
  });
});
