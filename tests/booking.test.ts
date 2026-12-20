import { describe, expect, it } from "vitest";
import {
  changeBooking,
  effectiveStatus,
  headcount,
  lateSkipRefundPaise,
  loomSkip,
  studentsToCharge,
  withIdempotency,
  type BookingStatus,
  type Meal,
  type Student,
} from "../lib/rules/booking";

const cutoff = new Date("2026-12-21T05:00:00Z"); // 10:30 IST
const before = new Date("2026-12-21T04:59:00Z");
const after = new Date("2026-12-21T05:00:00Z"); // exactly at cutoff counts as late

const lunch: Meal = { id: "lunch", hostelId: "chinar", cutoffAt: cutoff, pricePaise: 7000 };
const asha: Student = { id: "asha", hostelId: "chinar", active: true };

describe("booking rules (plan.md section 3)", () => {
  it("rule 1: no row means booked", () => {
    expect(effectiveStatus(undefined)).toBe("booked");
    expect(effectiveStatus(null)).toBe("booked");
    expect(effectiveStatus({ status: "skipped" })).toBe("skipped");
  });

  it("rule 2: skip works before cutoff, not at or after it", () => {
    expect(changeBooking(asha, lunch, "booked", "skipped", before)).toEqual({ ok: true, status: "skipped" });
    expect(changeBooking(asha, lunch, "booked", "skipped", after)).toEqual({ ok: false, reason: "past_cutoff" });
  });

  it("rule 2: a meal already closed by the cutoff job can't be skipped", () => {
    expect(changeBooking(asha, { ...lunch, closed: true }, "booked", "skipped", before)).toEqual({
      ok: false,
      reason: "past_cutoff",
    });
  });

  it("rule 3: undo a skip only before cutoff", () => {
    expect(changeBooking(asha, lunch, "skipped", "booked", before)).toEqual({ ok: true, status: "booked" });
    expect(changeBooking(asha, lunch, "skipped", "booked", after)).toEqual({ ok: false, reason: "past_cutoff" });
  });

  it("rule 3: a meal already eaten can't be changed", () => {
    expect(changeBooking(asha, lunch, "consumed", "skipped", before)).toEqual({
      ok: false,
      reason: "already_consumed",
    });
  });

  it("rule 4: the same tap twice changes things only once", () => {
    const store = new Map<string, string>();
    let writes = 0;
    const tap = () => withIdempotency(store, "tap-1", () => (++writes, "skipped"));
    expect(tap()).toBe("skipped");
    expect(tap()).toBe("skipped");
    expect(writes).toBe(1);
    withIdempotency(store, "tap-2", () => (++writes, "booked"));
    expect(writes).toBe(2);
  });

  it("rule 5: only your own hostel, only if active", () => {
    const other: Meal = { ...lunch, hostelId: "deodar" };
    expect(changeBooking(asha, other, "booked", "skipped", before)).toEqual({ ok: false, reason: "wrong_hostel" });
    const paused: Student = { ...asha, active: false };
    expect(changeBooking(paused, lunch, "booked", "skipped", before)).toEqual({ ok: false, reason: "inactive" });
  });

  it("rule 6: the Loom skips what it can and reports the rest", () => {
    const breakfast: Meal = { ...lunch, id: "breakfast", cutoffAt: new Date("2026-12-20T16:30:00Z") };
    const dinner: Meal = { ...lunch, id: "dinner", cutoffAt: new Date("2026-12-21T12:30:00Z") };
    const result = loomSkip(
      asha,
      [
        { meal: breakfast, current: "booked" },
        { meal: lunch, current: "booked" },
        { meal: dinner, current: "booked" },
      ],
      before,
    );
    expect(result.skipped).toEqual(["lunch", "dinner"]);
    expect(result.notSkipped).toEqual([{ mealId: "breakfast", reason: "past_cutoff" }]);
  });

  it("rule 7: skipping never needs wallet money", () => {
    // changeBooking takes no wallet at all: a student with ₹0 (or dues) can still skip.
    expect(changeBooking.length).toBe(5);
    expect(changeBooking(asha, lunch, "booked", "skipped", before).ok).toBe(true);
  });

  it("rule 8: at cutoff, active students who did not skip are charged once", () => {
    const students: Student[] = [
      asha,
      { id: "ravi", hostelId: "chinar", active: true },
      { id: "meera", hostelId: "chinar", active: false },
      { id: "zoya", hostelId: "deodar", active: true },
    ];
    const status: Record<string, BookingStatus> = { ravi: "skipped" };
    const charged = studentsToCharge(students, lunch, (id) => effectiveStatus(status[id] ? { status: status[id] } : null));
    expect(charged).toEqual(["asha"]);
    expect(studentsToCharge(students, { ...lunch, pricePaise: 0 }, () => "booked")).toEqual([]);
  });

  it("rule 9: no refund for late skips (they are not possible)", () => {
    expect(lateSkipRefundPaise()).toBe(0);
  });

  it("rule 10: headcount = active students minus those who skipped", () => {
    const students: Student[] = [
      asha,
      { id: "ravi", hostelId: "chinar", active: true },
      { id: "kabir", hostelId: "chinar", active: true },
      { id: "meera", hostelId: "chinar", active: false },
    ];
    const status: Record<string, BookingStatus> = { ravi: "skipped", meera: "skipped", kabir: "consumed" };
    expect(headcount(students, lunch, (id) => status[id] ?? "booked")).toEqual({ booked: 2, skipped: 1 });
  });
});
