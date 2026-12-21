// Ledger Thread re-check for the logged-in student.
// 1. If the checkout just returned a payment signature, verify it (signed by
//    Razorpay with our key secret) and mark that top-up paid straight away.
// 2. Re-check any of their top-ups stuck in "pending" for over 2 minutes.
import { verifyPaymentSignature } from "@/lib/razorpay";
import { SETUP_PROBLEM } from "@/lib/server/env";
import { loadStuckTopups, recheckPending } from "@/lib/server/recheck";
import { fail, serviceSupabase, studentFromRequest, routeError } from "@/lib/supabase/server";

interface CheckoutReturn {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
}

export async function POST(req: Request) {
  try {
    const who = await studentFromRequest(req);
    if (!who) return fail(401, "Please log in again.");
    const service = serviceSupabase();
    const body = (await req.json().catch(() => ({}))) as CheckoutReturn;

    // justPaid = this top-up's money is in the wallet now (credited here, or already
    // credited a moment ago by Razorpay's webhook).
    let justPaid = false;
    const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sig } = body;
    if (orderId && paymentId && sig) {
      const real = verifyPaymentSignature(orderId, paymentId, sig, process.env.RAZORPAY_KEY_SECRET ?? "");
      if (!real) return fail(400, "That payment confirmation didn't check out.");
      // Make sure this order belongs to the student asking.
      const { data: tx, error: txError } = await service
        .from("wallet_transactions")
        .select("id")
        .eq("gateway_ref", orderId)
        .eq("student_id", who.student.id)
        .maybeSingle();
      if (txError) return fail(500, "Payment received, but we couldn't update your wallet yet. We'll retry.");
      if (tx) {
        const { data: result, error } = await service.rpc("settle_topup", { p_gateway_ref: orderId, p_status: "paid" });
        if (error) return fail(500, "Payment received, but we couldn't update your wallet yet. We'll retry.");
        if (result === "credited") {
          justPaid = true;
        } else {
          const { data: now } = await service.from("wallet_transactions").select("status").eq("id", tx.id).maybeSingle();
          justPaid = now?.status === "paid";
        }
      }
    }

    try {
      const summary = await recheckPending(service, await loadStuckTopups(service, who.student.id));
      return Response.json({ ok: true, justPaid, ...summary });
    } catch {
      return Response.json({ ok: true, justPaid, recheck: "later" });
    }
  } catch (e) {
    return routeError(e, SETUP_PROBLEM);
  }
}
