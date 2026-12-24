// Wallet rules in plain code (plan.md section 3, "Wallet rules").
// Tested in tests/wallet.test.ts. The SQL function credit_topup enforces the same
// "pending only moves once" rule inside the database.

export type TxStatus = "pending" | "paid" | "failed";

/**
 * Rule 2: pending can become paid or failed. Paid never changes again.
 * Failed can still become paid, but only when Razorpay later confirms a real
 * payment: money must never be taken without being credited.
 */
export function nextStatus(
  current: TxStatus,
  event: "paid" | "failed",
): { status: TxStatus; changed: boolean } {
  if (current === "pending") return { status: event, changed: true };
  if (current === "failed" && event === "paid") return { status: "paid", changed: true };
  return { status: current, changed: false };
}

/** Rule 4: a confirmation only adds money when it actually moved pending -> paid. */
export function creditAmount(current: TxStatus, event: "paid" | "failed", amountPaise: number): number {
  const { status, changed } = nextStatus(current, event);
  return changed && status === "paid" ? amountPaise : 0;
}

export const RECHECK_AFTER_MS = 2 * 60 * 1000; // re-check pending top-ups after 2 minutes
export const GIVE_UP_AFTER_MS = 30 * 60 * 1000; // nobody started paying in 30 minutes: failed, no money taken
// A payment was tried: Razorpay keeps asking a slow bank for 3 days, so wait a day longer than
// that. Once it is "failed" nobody asks again, and the money would never arrive.
export const GIVE_UP_ATTEMPTED_MS = 4 * 24 * 60 * 60 * 1000;

/**
 * Razorpay order statuses: "created" (nobody has tried to pay), "attempted"
 * (a payment was tried, maybe still at the bank), "paid". "unknown" = we couldn't
 * ask Razorpay (network, wrong key, outage), so we must NOT decide anything.
 */
export type GatewayOrderStatus = "created" | "attempted" | "paid" | "unknown";

/**
 * Rule 5: what to do with a pending top-up when we re-check it.
 * - "too_new": wait, the student may still be on the payment page
 * - "mark_paid": Razorpay says paid
 * - "mark_failed": Razorpay says nobody even tried to pay for 30 minutes
 *   (or a tried payment never completed within 4 days)
 * - "wait": keep it pending and check again later (also when Razorpay couldn't
 *   be asked: an outage must never turn a real payment into "failed")
 */
export function recheckAction(
  createdAt: Date,
  now: Date,
  gatewayStatus: GatewayOrderStatus | null,
): "too_new" | "mark_paid" | "mark_failed" | "wait" {
  if (gatewayStatus === "paid") return "mark_paid";
  const age = now.getTime() - createdAt.getTime();
  if (age < RECHECK_AFTER_MS) return "too_new";
  if (gatewayStatus === "created" && age >= GIVE_UP_AFTER_MS) return "mark_failed";
  if (gatewayStatus === "attempted" && age >= GIVE_UP_ATTEMPTED_MS) return "mark_failed";
  return "wait";
}

/** Top-up limits in paise (₹50 to ₹5,000). */
export const MIN_TOPUP_PAISE = 5_000;
export const MAX_TOPUP_PAISE = 500_000;

export function validTopup(amountPaise: unknown): amountPaise is number {
  return (
    typeof amountPaise === "number" &&
    Number.isInteger(amountPaise) &&
    amountPaise >= MIN_TOPUP_PAISE &&
    amountPaise <= MAX_TOPUP_PAISE
  );
}

/** The most an admin can add or take in one correction (correct_wallet checks it too). */
export const MAX_CORRECTION_PAISE = 500_000;

/** The highest price of one meal (set_meal_rules checks it too). */
export const MAX_PRICE_PAISE = 100_000;

/** What an admin typed as an amount ("70", "₹1,250.50") in paise; null if it isn't one. */
export function typedPaise(typed: string): number | null {
  const m = /^(\d{1,5})(?:\.(\d{1,2}))?$/.exec(typed.replace(/[₹,\s]/g, ""));
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
}
export function correctionPaise(typed: string): number | null {
  const paise = typedPaise(typed);
  return paise && paise <= MAX_CORRECTION_PAISE ? paise : null;
}

/** ₹ text from paise, e.g. 12550 -> "₹125.50". */
export function rupees(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / 100).toLocaleString("en-IN");
  const rest = abs % 100;
  return `${sign}₹${whole}${rest ? "." + String(rest).padStart(2, "0") : ""}`;
}

/** Plain-words steps for the Ledger Thread. */
export function threadSteps(status: TxStatus): { label: string; done: boolean; bad?: boolean }[] {
  if (status === "failed") {
    return [
      { label: "Started", done: true },
      { label: "Failed, no money taken", done: true, bad: true },
    ];
  }
  return [
    { label: "Started", done: true },
    { label: "Waiting for bank", done: status === "paid" },
    { label: "Paid", done: status === "paid" },
  ];
}
