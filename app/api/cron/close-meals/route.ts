// Runs every few minutes (Vercel Cron or any scheduler), with
// "Authorization: Bearer <CRON_SECRET>".
// 1. Cutoff charge (booking rule 8) for every meal whose cutoff has passed.
// 2. Re-check all top-ups stuck in pending (wallet rule 5).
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
  const service = serviceSupabase();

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
  return Response.json({ ok: true, mealsClosed: due?.length ?? 0, charged, topups });
}

export const GET = run;
export const POST = run;
