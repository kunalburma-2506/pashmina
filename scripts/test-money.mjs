// Test money for trying the app with friends: what a newly added student's wallet starts with.
//   npm run test-money 1000     every new student starts with 1,000 rupees
//   npm run test-money off      new students start with nothing (needed before real use)
//   npm run test-money          show how it is set now
import pg from "pg";
import { buildDbUrl, clientOptions, connectionHint, PASSWORD_MISSING } from "./db-url.mjs";

const stop = (text) => {
  console.error(text);
  process.exit(1);
};
const typed = process.argv[2];
const rupees = typed === undefined ? null : typed === "off" ? 0 : /^\d{1,5}$/.test(typed) ? Number(typed) : NaN;
if (Number.isNaN(rupees) || rupees > 10000) stop('Use a number of rupees up to 10000, or "off". For example: npm run test-money 1000');
const dbUrl = buildDbUrl();
if (!dbUrl) stop(dbUrl === "" ? PASSWORD_MISSING : "Missing in .env.local: SUPABASE_DB_URL");

const client = new pg.Client(clientOptions(dbUrl));
try {
  await client.connect();
  if (rupees !== null) await client.query("update public.hostels set starting_paise = $1", [rupees * 100]);
  for (const h of (await client.query("select name, starting_paise from public.hostels order by name")).rows) {
    console.log(`  ${h.name}: ${h.starting_paise ? `new students start with ${h.starting_paise / 100} rupees of test money` : "new students start with nothing"}`);
  }
} catch (e) {
  console.error(e.code === "42703" ? "Run npm run db:setup first, then this again." : `Failed: ${e.message}`);
  const hint = connectionHint(e);
  if (hint) console.error(hint);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
