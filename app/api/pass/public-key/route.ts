// The counter device downloads this once and can then check Meal Passes offline.
// A public key can only VERIFY passes, never make them, so it is safe to share.
export function GET() {
  const key = process.env.MEAL_PASS_PUBLIC_KEY?.replace(/\\n/g, "\n");
  if (!key) return Response.json({ ok: false, message: "Meal Pass keys are not set up yet." }, { status: 500 });
  return Response.json({ ok: true, publicKey: key });
}
