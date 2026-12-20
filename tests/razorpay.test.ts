import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyPaymentSignature, verifyWebhookSignature } from "../lib/razorpay";

describe("Razorpay signatures (wallet rule 3)", () => {
  const secret = "test_webhook_secret";
  const body = JSON.stringify({ event: "order.paid", payload: {} });
  const good = createHmac("sha256", secret).update(body).digest("hex");

  it("accepts a webhook signed with our secret", () => {
    expect(verifyWebhookSignature(body, good, secret)).toBe(true);
  });

  it("refuses a missing, wrong or edited signature", () => {
    expect(verifyWebhookSignature(body, null, secret)).toBe(false);
    expect(verifyWebhookSignature(body, "deadbeef", secret)).toBe(false);
    expect(verifyWebhookSignature(body + " ", good, secret)).toBe(false);
    expect(verifyWebhookSignature(body, good, "")).toBe(false);
  });

  it("checks the checkout return signature (order_id|payment_id)", () => {
    const sig = createHmac("sha256", "key_secret").update("order_1|pay_1").digest("hex");
    expect(verifyPaymentSignature("order_1", "pay_1", sig, "key_secret")).toBe(true);
    expect(verifyPaymentSignature("order_1", "pay_2", sig, "key_secret")).toBe(false);
  });
});
