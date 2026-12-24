// Asks Razorpay about every top-up still waiting, so a payment reaches the wallet even if
// the student closed the app (wallet rule 5). The database's timer calls this when there
// is one: npm run db:schedule payments. Calling it twice never credits twice.
import { fromOurTimer } from "@/lib/server/cronAuth";
import { loadStuckTopups, recheckPending } from "@/lib/server/recheck";
import { fail, serviceSupabase } from "@/lib/supabase/server";

export async function POST(req: Request) {
  if (!fromOurTimer(req)) return fail(401, "Not allowed.");
  try {
    const service = serviceSupabase();
    return Response.json({ ok: true, ...(await recheckPending(service, await loadStuckTopups(service))) });
  } catch (e) {
    return fail(500, e instanceof Error ? e.message : "The payment check failed.");
  }
}
