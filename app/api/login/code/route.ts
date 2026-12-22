// Log in with the personal code from the mess office.
// 1. The database checks the code (it works until the office makes a new one).
// 2. Supabase gives a one-time login ticket for that person, which the browser swaps
//    for a normal login. Supabase only makes these tickets for email addresses, so the
//    account gets a made-up one that can never receive mail (.invalid is reserved). It is
//    random, so nobody can guess it or take it first.
import { randomBytes, randomUUID } from "node:crypto";
import { hashLoginCode, normalCode, normalPhone } from "@/lib/server/loginCode.mjs";
import { fail, serviceSupabase } from "@/lib/supabase/server";

const WRONG = "That number and code don't belong together. Check both, or ask the mess office for a new code.";
const BUSY = "Couldn't log you in right now. Please try again in a moment.";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as { phone?: unknown; code?: unknown } | null;
    const phone = normalPhone(body?.phone);
    const code = normalCode(body?.code);
    if (!phone || !code) return fail(400, WRONG);

    const service = serviceSupabase();
    const tried = { p_phone: phone, p_hash: hashLoginCode(phone, code, process.env.SUPABASE_SERVICE_ROLE_KEY ?? "") };
    const { data: used, error } = await service.rpc("use_login_code", tried);
    if (error) return fail(503, BUSY);
    if (!used.ok) return fail(403, WRONG);

    const again = "The code is right, but logging in failed. Please try again in a moment.";
    let email = (used.email as string | null) || null;
    if (!email) {
      email = `${randomUUID()}@phone.pashmina.invalid`;
      // An account that is already there may be a stranger's: anyone can sign up at Supabase
      // with this number and their own password. So any password is replaced by a random one.
      const clean = { email, email_confirm: true, phone_confirm: true, password: randomBytes(32).toString("base64url") };
      const made = used.user_id
        ? await service.auth.admin.updateUserById(used.user_id, clean)
        : await service.auth.admin.createUser({ phone, ...clean });
      if (made.error) return fail(503, again);
    }
    const { data: link, error: linkError } = await service.auth.admin.generateLink({ type: "magiclink", email });
    if (linkError || !link.properties?.hashed_token) return fail(503, again);
    // Was the code replaced while we were busy? Then this ticket must not be handed out.
    const { data: still, error: stillError } = await service.rpc("use_login_code", tried);
    if (stillError) return fail(503, again);
    if (!still.ok) return fail(403, WRONG);
    return Response.json({ ok: true, ticket: link.properties.hashed_token }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return fail(500, BUSY);
  }
}
