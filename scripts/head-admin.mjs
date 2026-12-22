// For the owner, on this computer: make a phone number the head admin, and get its login code.
//   npm run head-admin 98XXXXXXXX
// The code is permanent. Run it again only to replace the code (that logs the number out). The head admin is the only
// one who can add other admins, and nobody can make a code for them from inside the app.
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { buildDbUrl, clientOptions, connectionHint, PASSWORD_MISSING } from "./db-url.mjs";
import { hashLoginCode, newLoginCode, normalPhone, showCode } from "../lib/server/loginCode.mjs";

const stop = (text) => {
  console.error(text);
  process.exit(1);
};
const phone = normalPhone(process.argv.slice(2).join(""));
if (!phone) stop("Type the 10-digit mobile number after the command, like this:\n  npm run head-admin 98XXXXXXXX");
const dbUrl = buildDbUrl();
if (dbUrl === "") stop(PASSWORD_MISSING);
const apiUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/, "");
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!dbUrl || !apiUrl || !serviceKey) stop("Fill in SUPABASE_DB_URL, NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local first.");

const client = new pg.Client(clientOptions(dbUrl));
const rows = async (sql, params) => (await client.query(sql, params)).rows;

async function main() {
  await client.connect();
  if (!(await rows("select to_regprocedure('public.end_logins(text[])') is not null and exists (select 1 from information_schema.columns where table_name = 'hostels' and column_name = 'starting_paise') as yes"))[0].yes) throw new Error("Run npm run db:setup first, then this again.");
  const hostels = await rows("select id, name, mess_manager_id from public.hostels order by id limit 2");
  if (hostels.length !== 1) throw new Error("This command is for a project with exactly one hostel.");
  const [hostel] = hostels;

  let [user] = await rows("select id, email from auth.users where phone = $1", [phone]);
  if (!user?.email) {
    // New here, or an account that isn't known to be theirs: anyone can sign up at Supabase
    // with this number and their own password. So any password is replaced by a random one.
    const res = await fetch(`${apiUrl}/auth/v1/admin/users${user ? `/${user.id}` : ""}`, {
      method: user ? "PUT" : "POST",
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(user ? {} : { phone }),
        phone_confirm: true,
        email: `${randomUUID()}@phone.pashmina.invalid`,
        email_confirm: true,
        password: randomBytes(32).toString("base64url"),
      }),
    });
    if (!res.ok) throw new Error(`Couldn't prepare the login (Supabase answered ${res.status}).`);
    user = await res.json();
  }

  const code = newLoginCode();
  await client.query("begin");
  try {
    await client.query("select pg_advisory_xact_lock(hashtext('pashmina:codes'))"); // see save_login_code in 0006
    const had = (await rows("select 1 from public.login_codes where phone = $1 and expires_at is null", [phone])).length > 0;
    let changed = false;
    if (hostel.mess_manager_id !== user.id) {
      changed = true;
      // The old head admin must not quietly stay in as an ordinary admin.
      const old = await rows("update public.admins set active = false where auth_user_id = $1 returning name", [hostel.mess_manager_id]);
      await client.query("update public.hostels set mess_manager_id = $1 where id = $2", [user.id, hostel.id]);
      // The old head made the other admins' codes, so they know them all. Those stop working.
      const known = await rows(
        `delete from public.login_codes c using public.admins a
         where a.phone = c.phone and c.created_by = $1 and c.phone <> $2 returning c.phone, a.name`,
        [hostel.mess_manager_id, phone],
      );
      if (known.length) {
        await client.query("select public.end_logins($1::text[])", [known.map((k) => k.phone)]);
        console.log(`  ! These admins need a new login code (People > Admins): ${known.map((k) => k.name).join(", ")}`);
      }
      // Already an admin of this hostel? Then they keep their details and are switched on.
      await client.query("update public.admins set active = true where phone = $1 and hostel_id = $2", [phone, hostel.id]);
      console.log(`  ✓ +91 ${phone.slice(2)} is now the head admin of ${hostel.name}`);
      if (old.length) console.log(`  ✓ the old head admin (${old[0].name}) is paused; switch them on again under People if you want`);
    }
    await client.query(
      `insert into public.login_codes (phone, code_hash, created_by, expires_at) values ($1, $2, $3, null)
       on conflict (phone) do update set code_hash = excluded.code_hash, created_by = excluded.created_by,
         created_at = now(), expires_at = null, wrong_tries = 0, used_at = null`,
      [phone, hashLoginCode(phone, code, serviceKey), user.id],
    );
    // Whoever used an older code of this number, or was logged in with it before it became the
    // head admin (an admin can make codes for students), must be out. After the code changed.
    if (changed || had) await client.query("select public.end_logins(array[$1])", [phone]);
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  }
  console.log(`\n  Login code: ${showCode(code)}\n\nIt is permanent: keep it like a password. In the app choose Admin, type the number and this code.`);
}

main()
  .catch((e) => {
    console.error(`\nFailed: ${e.message}`);
    const hint = connectionHint(e);
    if (hint) console.error(hint);
    process.exitCode = 1;
  })
  .finally(() => client.end().catch(() => {}));
