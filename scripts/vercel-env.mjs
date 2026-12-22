// Sends the settings the online app needs from .env.local to your Vercel project.
//   npm run vercel:env
// You run this yourself, because these are your secret keys. It prints names, never values.
// Not sent on purpose: the database password and address. Only the scripts on this
// computer use them.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const CLI = "vercel@69.7.0";
const NEEDED = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "MEAL_PASS_PRIVATE_KEY", "MEAL_PASS_PUBLIC_KEY", "CRON_SECRET"];
const OPTIONAL = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"];

if (!existsSync(".vercel/project.json")) {
  console.error("This folder isn't connected to a Vercel project yet. Run: npx vercel link");
  process.exit(1);
}
const missing = NEEDED.filter((n) => !process.env[n]?.trim());
if (missing.length) {
  console.error(`Missing in .env.local: ${missing.join(", ")}`);
  process.exit(1);
}

let failed = 0;
for (const name of [...NEEDED, ...OPTIONAL.filter((n) => process.env[n]?.trim())]) {
  const value = process.env[name].trim().replace(/\r?\n/g, "\\n"); // keys as one line; the app understands both
  // NEXT_PUBLIC_ settings are in every visitor's browser anyway; the rest can't be read back.
  const kind = name.startsWith("NEXT_PUBLIC_") ? "--no-sensitive" : "--sensitive";
  // The value goes through the input, so it never shows in a command line.
  const r = spawnSync(`npx --yes ${CLI} env add ${name} --environment production ${kind} --force --yes`, { shell: true, input: value, encoding: "utf8" });
  if (r.status === 0) console.log(`  ✓ ${name}`);
  else {
    failed++;
    const why = `${r.stderr}${r.stdout}`.split(value).join("(hidden)").trim().split("\n").slice(-3).join("\n    ");
    console.log(`  ✕ ${name}\n    ${why}`);
  }
}
console.log(failed ? `\n${failed} didn't go through. Run this again.` : "\nAll sent. They are used from the next deploy on.");
process.exitCode = failed ? 1 : 0;
