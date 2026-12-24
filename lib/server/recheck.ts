// Ledger Thread auto re-check: asks Razorpay about pending top-ups so a payment
// never stays "loading" forever (wallet rule 5).
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchOrderStatus } from "../razorpay";
import { recheckAction, RECHECK_AFTER_MS } from "../rules/wallet";

interface PendingTx {
  gateway_ref: string;
  created_at: string;
}

const AT_ONCE = 5; // how many Razorpay is asked about at the same moment

export async function recheckPending(
  service: SupabaseClient,
  rows: PendingTx[],
  now = new Date(),
): Promise<{ paid: number; failed: number; waiting: number }> {
  const summary = { paid: 0, failed: 0, waiting: 0 };
  let problem: string | null = null;
  const check = async (row: PendingTx) => {
    const createdAt = new Date(row.created_at);
    // Don't bother Razorpay about very new top-ups; the student may still be paying.
    const gateway = now.getTime() - createdAt.getTime() < RECHECK_AFTER_MS ? "unknown" : await fetchOrderStatus(row.gateway_ref);
    const action = recheckAction(createdAt, now, gateway);
    if (action === "mark_paid" || action === "mark_failed") {
      const status = action === "mark_paid" ? "paid" : "failed";
      const { error } = await service.rpc("settle_topup", { p_gateway_ref: row.gateway_ref, p_status: status });
      if (error) problem = `settle_topup failed: ${error.message}`;
      else summary[status] += 1;
    } else {
      summary.waiting += 1;
    }
  };
  for (let i = 0; i < rows.length; i += AT_ONCE) await Promise.all(rows.slice(i, i + AT_ONCE).map(check));
  // Only now, so one that can't be saved never keeps the others waiting.
  if (problem) throw new Error(problem);
  return summary;
}

/** Pending top-ups older than 2 minutes, newest first, optionally for one student. */
export async function loadStuckTopups(service: SupabaseClient, studentId?: string): Promise<PendingTx[]> {
  let query = service
    .from("wallet_transactions")
    .select("gateway_ref, created_at")
    .eq("kind", "topup")
    .eq("status", "pending")
    .not("gateway_ref", "is", null)
    .lt("created_at", new Date(Date.now() - RECHECK_AFTER_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(100);
  if (studentId) query = query.eq("student_id", studentId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as PendingTx[];
}
