// Start a wallet top-up: create a Razorpay order and a *pending* Ledger Thread entry.
// The student then pays inside Razorpay's own checkout; we never see card details.
import { createOrder } from "@/lib/razorpay";
import { validTopup } from "@/lib/rules/wallet";
import { SETUP_PROBLEM } from "@/lib/server/env";
import { fail, serviceSupabase, studentFromRequest, routeError } from "@/lib/supabase/server";

export async function POST(req: Request) {
  try {
    const who = await studentFromRequest(req);
    if (!who) return fail(401, "Please log in again.");
    if (!who.student.active) return fail(403, "Your account is paused. Please talk to the mess office.");

    const body = (await req.json().catch(() => ({}))) as { amountPaise?: unknown };
    if (!validTopup(body.amountPaise)) return fail(400, "Top-ups must be between ₹50 and ₹5,000.");
    const amountPaise = body.amountPaise;

    if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
      return fail(503, "Top-ups aren't switched on yet (no payment keys). No money was taken.");
    }
    // Check the server key BEFORE creating an order, so a setup problem never leaves
    // an order at Razorpay with no Ledger entry.
    const service = serviceSupabase();

    let orderId: string;
    try {
      const order = await createOrder(amountPaise, `pm_${Date.now()}`);
      orderId = order.id;
    } catch {
      return fail(502, "The payment service didn't answer. No money was taken. Please try again.");
    }

    // Wallet rule 1: every top-up starts as pending.
    const { error } = await service.from("wallet_transactions").insert({
      student_id: who.student.id,
      amount_paise: amountPaise,
      kind: "topup",
      status: "pending",
      gateway_ref: orderId,
    });
    if (error) return fail(500, "Couldn't start the top-up. No money was taken.");

    return Response.json({ ok: true, orderId, amountPaise, keyId: process.env.RAZORPAY_KEY_ID });
  } catch (e) {
    return routeError(e, SETUP_PROBLEM);
  }
}
