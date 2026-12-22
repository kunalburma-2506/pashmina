// Does the background work when called with "Authorization: Bearer <CRON_SECRET>".
// 1 + 2. The same job the database's own timer runs (npm run db:schedule): adds the
//    coming week's meals, then the cutoff charge (booking rule 8). Both may be on:
//    nothing is ever charged twice.
// 3. Re-checks top-ups stuck in pending (wallet rule 5). Only this route can, because
//    it has to ask Razorpay.
import { timingSafeEqual } from "node:crypto";
import { loadStuckTopups, recheckPending } from "@/lib/server/recheck";
import { fail, serviceSupabase } from "@/lib/supabase/server";

function authorised(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization") ?? "";
  if (!secret) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function run(req: Request) {
  if (!authorised(req)) return fail(401, "Not allowed.");
  try {
    const service = serviceSupabase();

    const { data: meals, error } = await service.rpc("run_meal_jobs");
    // Payments are re-checked even if the meal job had trouble.
    const topups = await recheckPending(service, await loadStuckTopups(service));
    if (error) return fail(500, `run_meal_jobs failed: ${error.message}`);
    // Some meals may have failed while the rest went through: say so to the scheduler.
    return Response.json({ ...meals, topups }, { status: meals.ok ? 200 : 500 });
  } catch (e) {
    return fail(500, e instanceof Error ? e.message : "Cron failed.");
  }
}

export const GET = run;
export const POST = run;
