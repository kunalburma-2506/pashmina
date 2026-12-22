// Log in with a code from the mess office.
// 1. The database checks the code (once, 10 minutes, 5 wrong tries).
// 2. Supabase gives a one-time login ticket for that person, which the browser swaps
//    for a normal login. Supabase only makes these tickets for email addresses, so the
//    account gets a made-up one that can never receive mail (.invalid is reserved).
import { hashLoginCode, normalPhone } from "@/lib/server/loginCode.mjs";
import { fail, serviceSupabase } from "@/lib/supabase/server";

const WRONG = "That code didn't work. It may be wrong, used or older than 10 minutes. Ask the mess office for a new one.";
const BUSY = "Couldn't log you in right now. Please try again in a moment.";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => null)) as { phone?: unknown; code?: unknown } | null;
    const phone = normalPhone(body?.phone);
    const code = typeof body?.code === "string" ? body.code.trim() : "";
    if (!phone || !/^\d{6}$/.test(code)) return fail(400, WRONG);

    const service = serviceSupabase();
    const { data: used, error } = await service.rpc("use_login_code", {
      p_phone: phone,
      p_hash: hashLoginCode(phone, code, process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""),
    });
    if (error) return fail(503, BUSY);
    if (!used.ok) return fail(403, WRONG);

    // From here on the code is spent, so a failure means asking for a new one.
    const again = "The code was right, but logging in failed. Please ask the mess office for a new code.";
    let email = (used.email as string | null) || null;
    if (!email) {
      email = `${phone}@phone.pashmina.invalid`;
      const made = used.user_id
        ? await service.auth.admin.updateUserById(used.user_id, { email, email_confirm: true })
        : await service.auth.admin.createUser({ phone, phone_confirm: true, email, email_confirm: true });
      if (made.error) return fail(503, again);
    }
    const { data: link, error: linkError } = await service.auth.admin.generateLink({ type: "magiclink", email });
    if (linkError || !link.properties?.hashed_token) return fail(503, again);
    return Response.json({ ok: true, ticket: link.properties.hashed_token }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return fail(500, BUSY);
  }
}
