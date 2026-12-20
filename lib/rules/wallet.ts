// Wallet rules in plain code (plan.md section 3, "Wallet rules").
// Tested in tests/wallet.test.ts. The SQL function credit_topup enforces the same
// "pending only moves once" rule inside the database.

export type TxStatus = "pending" | "paid" | "failed";

/** Rule 2: pending can become paid or failed; paid and failed never change again. */
export function nextStatus(
  current: TxStatus,
  event: "paid" | "failed",
): { status: TxStatus; changed: boolean } {
  if (current !== "pending") return { status: current, changed: false };
  return { status: event, changed: true };
}

/** Rule 4: a confirmation only adds money when it actually moved pending -> paid. */
export function creditAmount(current: TxStatus, event: "paid" | "failed", amountPaise: number): number {
  const { status, changed } = nextStatus(current, event);
  return changed && status === "paid" ? amountPaise : 0;
}

export const RECHECK_AFTER_MS = 2 * 60 * 1000; // re-check pending top-ups after 2 minutes
export const GIVE_UP_AFTER_MS = 30 * 60 * 1000; // after 30 minutes unpaid: failed, no money taken

/** Razorpay order statuses: "created", "attempted", "paid". */
export type GatewayOrderStatus = "created" | "attempted" | "paid";

/**
 * Rule 5: what to do with a pending top-up when we re-check it.
 * - "too_new": wait, the student may still be on the payment page
 * - "mark_paid": Razorpay says paid
 * - "mark_failed": 30 minutes passed and nothing was paid
 * - "wait": keep it pending and check again later
 */
export function recheckAction(
  createdAt: Date,
  now: Date,
  gatewayStatus: GatewayOrderStatus | null,
): "too_new" | "mark_paid" | "mark_failed" | "wait" {
  if (gatewayStatus === "paid") return "mark_paid";
  const age = now.getTime() - createdAt.getTime();
  if (age < RECHECK_AFTER_MS) return "too_new";
  if (age >= GIVE_UP_AFTER_MS) return "mark_failed";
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
