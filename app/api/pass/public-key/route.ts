// The counter device downloads this once and can then check Meal Passes offline.
// A public key can only VERIFY passes, never make them, so it is safe to share.
import { pemFromEnv, SETUP_PROBLEM } from "@/lib/server/env";

export function GET() {
  const key = pemFromEnv("MEAL_PASS_PUBLIC_KEY");
  if (!key) return Response.json({ ok: false, message: SETUP_PROBLEM }, { status: 500 });
  return Response.json({ ok: true, publicKey: key });
}
