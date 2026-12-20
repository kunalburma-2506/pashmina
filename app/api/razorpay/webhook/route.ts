// Razorpay calls this when a payment completes. Wallet rule 3: we only trust it
// if the signature matches our webhook secret. settle_topup only moves a pending
// row, so a repeated webhook credits nothing extra (rule 4).
import { verifyWebhookSignature } from "@/lib/razorpay";
import { fail, serviceSupabase } from "@/lib/supabase/server";

interface WebhookBody {
  event?: string;
  payload?: {
    order?: { entity?: { id?: string } };
    payment?: { entity?: { order_id?: string } };
  };
}

export async function POST(req: Request) {
  const raw = await req.text(); // must be the exact raw text for the signature check
  const ok = verifyWebhookSignature(raw, req.headers.get("x-razorpay-signature"), process.env.RAZORPAY_WEBHOOK_SECRET ?? "");
  if (!ok) return fail(400, "Bad signature.");

  const body = JSON.parse(raw) as WebhookBody;
  let orderId: string | undefined;
  if (body.event === "order.paid") orderId = body.payload?.order?.entity?.id;
  else if (body.event === "payment.captured") orderId = body.payload?.payment?.entity?.order_id;

  // Other events (e.g. one failed attempt) don't change anything: the student may
  // retry in the same checkout. The re-check marks it failed after 30 minutes.
  if (!orderId) return Response.json({ ok: true, ignored: body.event ?? null });

  const { data, error } = await serviceSupabase().rpc("settle_topup", { p_gateway_ref: orderId, p_status: "paid" });
  if (error) return fail(500, "Could not record payment."); // Razorpay will retry
  return Response.json({ ok: true, result: data });
}
