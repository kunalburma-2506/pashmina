// Runs every few minutes (any scheduler), with "Authorization: Bearer <CRON_SECRET>".
// 1. Makes sure every hostel has meals for the coming week (meals never run out).
// 2. Cutoff charge (booking rule 8) for every meal whose cutoff has passed.
// 3. Re-checks top-ups stuck in pending (wallet rule 5).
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

    const { data: hostels, error: hostelError } = await service.from("hostels").select("id");
    if (hostelError) return fail(500, hostelError.message);
    let mealsAdded = 0;
    for (const h of hostels ?? []) {
      const { data, error } = await service.rpc("ensure_meals", { p_hostel_id: h.id, p_days: 7 });
      if (error) return fail(500, `ensure_meals failed: ${error.message}`);
      mealsAdded += Number(data ?? 0);
    }

    const { data: due, error } = await service
      .from("meals")
      .select("id")
      .eq("closed", false)
      .lte("cutoff_at", new Date().toISOString())
      .limit(50);
    if (error) return fail(500, error.message);

    let charged = 0;
    for (const meal of due ?? []) {
      const { data, error: rpcError } = await service.rpc("close_meal", { p_meal_id: meal.id });
      if (rpcError) return fail(500, `close_meal failed: ${rpcError.message}`);
      charged += Number(data ?? 0);
    }

    const topups = await recheckPending(service, await loadStuckTopups(service));
    return Response.json({ ok: true, mealsAdded, mealsClosed: due?.length ?? 0, charged, topups });
  } catch (e) {
    return fail(500, e instanceof Error ? e.message : "Cron failed.");
  }
}

export const GET = run;
export const POST = run;
