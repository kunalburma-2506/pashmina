// Prepares the k6 load test (plan.md Phase 1 gate) on the FAKE seeded hostel.
// For the first N fake students it:
//   1. creates a Supabase Auth user for their fake phone (admin API, service key),
//   2. links that user to the student row,
//   3. makes a 2-hour login token (signed with SUPABASE_JWT_SECRET),
// and writes load/tokens.json + load/target.json (both git-ignored).
//
// Run:  node --env-file=.env.local scripts/make-load-users.mjs 2000
// Needs: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_JWT_SECRET
// Note: this uses the project's legacy JWT secret (HS256). If your project has
// switched to new JWT signing keys only, keep the legacy secret enabled for testing.
import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const jwtSecret = process.env.SUPABASE_JWT_SECRET;
const count = Number(process.argv[2] ?? 2000);
if (!url || !service || !jwtSecret) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY or SUPABASE_JWT_SECRET");
  process.exit(1);
}

const headers = { apikey: service, Authorization: `Bearer ${service}`, "Content-Type": "application/json" };
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

function makeToken(userId, phone) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ sub: userId, role: "authenticated", aud: "authenticated", phone, iat: now, exp: now + 7200 });
  const sig = createHmac("sha256", jwtSecret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

async function rest(path, init = {}) {
  const res = await fetch(`${url}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  const text = await res.text();
  return { ok: res.ok, status: res.status, body: text ? JSON.parse(text) : null };
}

async function prepare(n) {
  const phone = "9199990" + String(n).padStart(5, "0");
  const found = await rest(`/rest/v1/students?phone=eq.${phone}&select=id,auth_user_id,active`);
  const student = found.body?.[0];
  if (!student || !student.active) return null; // inactive fake students are skipped
  let userId = student.auth_user_id;
  if (!userId) {
    const created = await rest("/auth/v1/admin/users", {
      method: "POST",
      body: JSON.stringify({ phone, phone_confirm: true }),
    });
    if (!created.ok) throw new Error(`create user ${phone}: ${created.status} ${JSON.stringify(created.body)}`);
    userId = created.body.id;
    const linked = await rest(`/rest/v1/students?id=eq.${student.id}`, {
      method: "PATCH",
      body: JSON.stringify({ auth_user_id: userId }),
    });
    if (!linked.ok) throw new Error(`link ${phone}: ${linked.status}`);
  }
  return { phone, token: makeToken(userId, phone) };
}

const tokens = [];
for (let start = 1; start <= count; start += 20) {
  const batch = [];
  for (let n = start; n < start + 20 && n <= count; n++) batch.push(prepare(n));
  for (const r of await Promise.all(batch)) if (r) tokens.push(r);
  process.stdout.write(`\r${tokens.length} users ready`);
}

const meals = await rest(
  `/rest/v1/meals?closed=eq.false&cutoff_at=gt.${new Date(Date.now() + 15 * 60_000).toISOString()}&order=cutoff_at&limit=1&select=id,date,type`,
);
const meal = meals.body?.[0];
if (!meal) throw new Error("No open meal found. Run supabase/seed.sql first.");

mkdirSync("load", { recursive: true });
writeFileSync("load/tokens.json", JSON.stringify(tokens));
writeFileSync("load/target.json", JSON.stringify({ mealId: meal.id, runId: randomUUID() }));
console.log(`\nWrote ${tokens.length} tokens. Target meal: ${meal.date} ${meal.type}`);
