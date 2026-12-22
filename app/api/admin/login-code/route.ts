// An admin makes the permanent login code of one person, to read out or send to them.
// It is shown this once. A new code replaces the old one and logs that person out.
// The database decides who may do this for whom (login_code_target in 0005).
import { hashLoginCode, newLoginCode, showCode } from "@/lib/server/loginCode.mjs";
import { bearerToken, fail, isAuthServiceDown, serviceSupabase, userClientFromRequest } from "@/lib/supabase/server";

const WHY: Record<string, string> = {
  not_allowed: "You can't make a login code for this person.",
  head_admin: "Nobody can make a code for the head admin. They get one from the owner's computer.",
  is_admin: "This person is also an admin, so only the head admin can make their code.",
  other_hostel: "This number belongs to someone at another hostel.",
};

export async function POST(req: Request) {
  try {
    const token = bearerToken(req);
    const client = userClientFromRequest(req);
    if (!token || !client) return fail(401, "Please log in again.");
    const { data: who, error: whoError } = await client.auth.getUser(token);
    if (whoError && isAuthServiceDown(whoError)) return fail(503, "Can't reach the server right now. Please try again in a moment.");
    if (whoError || !who.user) return fail(401, "Please log in again.");

    const body = (await req.json().catch(() => null)) as { kind?: unknown; personId?: unknown; replace?: unknown } | null;
    const kind = body?.kind;
    const personId = body?.personId;
    if ((kind !== "student" && kind !== "admin") || typeof personId !== "string" || !/^[0-9a-f-]{36}$/i.test(personId)) {
      return fail(400, "Who is the code for?");
    }

    const service = serviceSupabase();
    const person = { p_admin: who.user.id, p_kind: kind, p_person: personId };
    const { data: target, error } = await service.rpc("login_code_target", person);
    if (error) return fail(503, "Couldn't make a code right now. Please try again.");
    if (!target.ok) return fail(403, WHY[target.reason] ?? WHY.not_allowed);

    // Never replace a working code by surprise: that logs the person out. The page may not
    // know there is one (an old list, or a student who is also an admin).
    if (body?.replace !== true) {
      const { data: has, error: hasError } = await service.from("login_codes").select("phone").eq("phone", target.phone).is("expires_at", null).limit(1);
      if (hasError) return fail(503, "Couldn't make a code right now. Please try again.");
      if (has.length) return Response.json({ ok: false, reason: "has_code", message: "This number already has a login code." }, { status: 409 });
    }

    const code = newLoginCode();
    const { data: saved, error: saveError } = await service.rpc("save_login_code", {
      ...person,
      p_phone: target.phone,
      p_hash: hashLoginCode(target.phone, code, process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""),
    });
    if (saveError) return fail(503, "Couldn't make a code right now. Please try again.");
    if (!saved.ok) return fail(403, WHY[saved.reason] ?? WHY.not_allowed);
    return Response.json({ ok: true, code: showCode(code) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return fail(500, "The server isn't set up correctly.");
  }
}
