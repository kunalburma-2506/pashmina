// Ledger Thread auto re-check: asks Razorpay about pending top-ups so a payment
// never stays "loading" forever (wallet rule 5).
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchOrderStatus } from "../razorpay";
import { recheckAction, RECHECK_AFTER_MS } from "../rules/wallet";

interface PendingTx {
  gateway_ref: string;
  created_at: string;
}

export async function recheckPending(
  service: SupabaseClient,
  rows: PendingTx[],
  now = new Date(),
): Promise<{ paid: number; failed: number; waiting: number }> {
  const summary = { paid: 0, failed: 0, waiting: 0 };
  for (const row of rows) {
    const createdAt = new Date(row.created_at);
    // Don't bother Razorpay about very new top-ups; the student may still be paying.
    const gateway = now.getTime() - createdAt.getTime() < RECHECK_AFTER_MS ? "unknown" : await fetchOrderStatus(row.gateway_ref);
    const action = recheckAction(createdAt, now, gateway);
    if (action === "mark_paid" || action === "mark_failed") {
      const status = action === "mark_paid" ? "paid" : "failed";
      const { error } = await service.rpc("settle_topup", { p_gateway_ref: row.gateway_ref, p_status: status });
      if (error) throw new Error(`settle_topup failed: ${error.message}`);
      summary[status] += 1;
    } else {
      summary.waiting += 1;
    }
  }
  return summary;
}

/** All pending top-ups older than 2 minutes, optionally for one student. */
export async function loadStuckTopups(service: SupabaseClient, studentId?: string): Promise<PendingTx[]> {
  let query = service
    .from("wallet_transactions")
    .select("gateway_ref, created_at")
    .eq("kind", "topup")
    .eq("status", "pending")
    .not("gateway_ref", "is", null)
    .lt("created_at", new Date(Date.now() - RECHECK_AFTER_MS).toISOString())
    .limit(100);
  if (studentId) query = query.eq("student_id", studentId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as PendingTx[];
}
