// k6 load test: 2,000 fake students skip the same meal within 60 seconds.
// Phase 1 gate (plan.md): p95 under 500 ms, under 1% errors, no double rows.
//
// 1. node --env-file=.env.local scripts/make-load-users.mjs 2000
// 2. k6 run -e SUPABASE_URL=https://xxxx.supabase.co -e SUPABASE_ANON_KEY=xxxx load/skip-rush.js
// 3. In the SQL editor, check there is at most one row per student:
//    select student_id, count(*) from bookings group by 1, meal_id having count(*) > 1;  -- expect 0 rows
import http from "k6/http";
import exec from "k6/execution";
import { check } from "k6";

const tokens = JSON.parse(open("./tokens.json"));
const target = JSON.parse(open("./target.json"));

export const options = {
  scenarios: {
    rush: {
      executor: "shared-iterations",
      vus: 200,
      iterations: tokens.length,
      maxDuration: "60s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<500"],
    checks: ["rate>0.99"],
  },
};

export default function () {
  const i = exec.scenario.iterationInTest;
  const student = tokens[i % tokens.length];
  const res = http.post(
    `${__ENV.SUPABASE_URL}/rest/v1/rpc/set_booking`,
    JSON.stringify({ p_meal_id: target.mealId, p_status: "skipped", p_key: `load-${target.runId}-${i}` }),
    {
      headers: {
        apikey: __ENV.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${student.token}`,
        "Content-Type": "application/json",
      },
    },
  );
  check(res, {
    "answered 200": (r) => r.status === 200,
    "skip accepted": (r) => r.status === 200 && r.json("ok") === true,
  });
}
