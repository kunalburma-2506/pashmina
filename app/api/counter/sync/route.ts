// The counter sends the passes it accepted offline.
// 1. Who is calling? (their login token)  2. Are they an admin of the mess?
// 3. Is every pass really signed by Pashmina?  Only then the database records them,
// using the server key: browsers can't call record_meal_passes directly.
// Safe to retry: the same pass from the same counter always gets the same answer.
import type { SyncResult } from "@/lib/counterStore";
import { prepareSyncEntries } from "@/lib/server/counterSync";
import { pemFromEnv } from "@/lib/server/env";
import { bearerToken, fail, isAuthServiceDown, serviceSupabase, userClientFromRequest } from "@/lib/supabase/server";

const NOT_ADMIN = "This login isn't an admin of the mess. Log in as an admin to send passes.";

export async function POST(req: Request) {
  try {
    const token = bearerToken(req);
    const client = userClientFromRequest(req);
    if (!token || !client) return fail(401, "Please log in again on this counter.");

    const { data: who, error: whoError } = await client.auth.getUser(token);
    if (whoError && isAuthServiceDown(whoError)) {
      // Not a logout: the counter keeps its passes and tries again by itself.
      return fail(503, "Can't reach the server right now. Passes are kept on this counter and will be sent again.");
    }
    if (whoError || !who.user) return fail(401, "Please log in again on this counter.");

    const publicKey = pemFromEnv("MEAL_PASS_PUBLIC_KEY");
    if (!publicKey) return fail(500, "Meal Pass keys are not set up yet.");

    const body = (await req.json().catch(() => null)) as { counterId?: unknown; passes?: unknown } | null;
    if (!body || typeof body.counterId !== "string") return fail(400, "Missing counter id.");

    const prepared = prepareSyncEntries(body.passes, publicKey);
    if (!prepared) return fail(400, "Send between 0 and 200 passes at a time.");

    const service = serviceSupabase();
    // The head admin, or any admin who isn't paused.
    const [head, admin] = await Promise.all([
      service.from("hostels").select("id").eq("mess_manager_id", who.user.id).limit(1),
      service.from("admins").select("id").eq("auth_user_id", who.user.id).eq("active", true).limit(1),
    ]);
    if (head.error || admin.error) return fail(500, "Couldn't save passes right now. They are kept on this counter and will be sent again.");
    if (!head.data.length && !admin.data.length) return fail(403, NOT_ADMIN);

    let saved: SyncResult[] = [];
    if (prepared.entries.length > 0) {
      const { data, error } = await service.rpc("record_meal_passes", {
        p_entries: prepared.entries,
        p_counter_id: body.counterId,
        p_manager_id: who.user.id,
      });
      if (error) {
        if (error.code === "42501") return fail(403, NOT_ADMIN);
        return fail(500, "Couldn't save passes right now. They are kept on this counter and will be sent again.");
      }
      saved = (data ?? []) as SyncResult[];
    }

    return Response.json({ ok: true, results: [...saved, ...prepared.rejected] });
  } catch {
    // e.g. the server's environment variables are missing
    return fail(500, "The server isn't set up correctly. Passes are kept on this counter.");
  }
}
