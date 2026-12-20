// Start a wallet top-up: create a Razorpay order and a *pending* Ledger Thread entry.
// The student then pays inside Razorpay's own checkout; we never see card details.
import { createOrder } from "@/lib/razorpay";
import { validTopup } from "@/lib/rules/wallet";
import { fail, serviceSupabase, studentFromRequest } from "@/lib/supabase/server";

export async function POST(req: Request) {
  const who = await studentFromRequest(req);
  if (!who) return fail(401, "Please log in again.");
  if (!who.student.active) return fail(403, "Your account is paused. Please talk to the mess office.");

  const body = (await req.json().catch(() => ({}))) as { amountPaise?: unknown };
  if (!validTopup(body.amountPaise)) return fail(400, "Top-ups must be between ₹50 and ₹5,000.");
  const amountPaise = body.amountPaise;

  let orderId: string;
  try {
    const order = await createOrder(amountPaise, `pm_${Date.now()}`);
    orderId = order.id;
  } catch {
    return fail(502, "The payment service didn't answer. No money was taken. Please try again.");
  }

  // Wallet rule 1: every top-up starts as pending.
  const { error } = await serviceSupabase().from("wallet_transactions").insert({
    student_id: who.student.id,
    amount_paise: amountPaise,
    kind: "topup",
    status: "pending",
    gateway_ref: orderId,
  });
  if (error) return fail(500, "Couldn't start the top-up. No money was taken.");

  return Response.json({ ok: true, orderId, amountPaise, keyId: process.env.RAZORPAY_KEY_ID });
}
