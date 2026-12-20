// The counter sends the passes it accepted offline. We re-check every signature,
// then the database (record_meal_passes) checks the caller is this hostel's mess
// manager and saves them. Safe to retry: the same pass from the same counter
// always gets the same answer.
import type { SyncResult } from "@/lib/counterStore";
import { prepareSyncEntries } from "@/lib/server/counterSync";
import { fail, userClientFromRequest } from "@/lib/supabase/server";

export async function POST(req: Request) {
  const client = userClientFromRequest(req);
  if (!client) return fail(401, "Please log in again on this counter.");

  const publicKey = process.env.MEAL_PASS_PUBLIC_KEY?.replace(/\\n/g, "\n");
  if (!publicKey) return fail(500, "Meal Pass keys are not set up yet.");

  const body = (await req.json().catch(() => null)) as { counterId?: unknown; passes?: unknown } | null;
  if (!body || typeof body.counterId !== "string") return fail(400, "Missing counter id.");

  const prepared = prepareSyncEntries(body.passes, publicKey);
  if (!prepared) return fail(400, "Send between 0 and 200 passes at a time.");

  let saved: SyncResult[] = [];
  if (prepared.entries.length > 0) {
    const { data, error } = await client.rpc("record_meal_passes", {
      p_entries: prepared.entries,
      p_counter_id: body.counterId,
    });
    if (error) {
      if (error.code === "42501") return fail(403, "This login isn't the mess manager for this hostel.");
      return fail(500, "Couldn't save passes right now. They are kept on this counter and will be sent again.");
    }
    saved = (data ?? []) as SyncResult[];
  }

  return Response.json({ ok: true, results: [...saved, ...prepared.rejected] });
}
