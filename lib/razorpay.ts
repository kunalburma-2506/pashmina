// Small Razorpay helpers (server only). Test mode keys come from env vars:
// RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET.
// We only create orders and read their status. Card/bank details never reach us:
// the student pays inside Razorpay's own checkout.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { GatewayOrderStatus } from "./rules/wallet";

function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Webhook check: HMAC-SHA256 of the raw body with the webhook secret. */
export function verifyWebhookSignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeEqualHex(expected, signature);
}

/** Checkout return check: HMAC-SHA256 of "order_id|payment_id" with the key secret. */
export function verifyPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string,
): boolean {
  if (!orderId || !paymentId || !signature || !keySecret) return false;
  const expected = createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex");
  return safeEqualHex(expected, signature);
}

function authHeader(): string {
  const id = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!id || !secret) throw new Error("Razorpay keys are not set (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET)");
  return "Basic " + Buffer.from(`${id}:${secret}`).toString("base64");
}

export async function createOrder(amountPaise: number, receipt: string): Promise<{ id: string }> {
  const res = await fetch("https://api.razorpay.com/v1/orders", {
    signal: AbortSignal.timeout(15_000),
    method: "POST",
    headers: { Authorization: authHeader(), "Content-Type": "application/json" },
    body: JSON.stringify({ amount: amountPaise, currency: "INR", receipt }),
  });
  if (!res.ok) throw new Error(`Razorpay order failed (${res.status})`);
  return (await res.json()) as { id: string };
}

/** Ask Razorpay about an order. Any problem asking (network, wrong key, outage)
 *  gives "unknown", never a guess. */
export async function fetchOrderStatus(orderId: string): Promise<GatewayOrderStatus> {
  try {
    const res = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`, {
      headers: { Authorization: authHeader() },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return "unknown";
    const body = (await res.json()) as { status?: string };
    return body.status === "paid" || body.status === "attempted" || body.status === "created" ? body.status : "unknown";
  } catch {
    return "unknown";
  }
}
