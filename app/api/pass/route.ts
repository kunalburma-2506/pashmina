// Meal Pass: sign a QR pass for one meal, for the logged-in student.
// The phone saves it so it still shows at the counter with no signal.
import { signPass } from "@/lib/mealPass";
import { pemFromEnv, SETUP_PROBLEM } from "@/lib/server/env";
import { fail, studentFromRequest, routeError } from "@/lib/supabase/server";

export async function GET(req: Request) {
  try {
    const who = await studentFromRequest(req);
    if (!who) return fail(401, "Please log in again.");
    if (!who.student.active) return fail(403, "Your account is paused. Please talk to the mess office.");

    const mealId = new URL(req.url).searchParams.get("meal");
    if (!mealId) return fail(400, "Which meal?");

    // RLS: the student can only read meals of their own hostel.
    const { data: meal, error: mealError } = await who.client
      .from("meals")
      .select("id, hostel_id, date, type")
      .eq("id", mealId)
      .maybeSingle();
    if (mealError) return fail(502, "Couldn't reach the hostel list. Please try again.");
    if (!meal) return fail(404, "That meal isn't in your hostel.");

    const { data: booking, error: bookingError } = await who.client
      .from("bookings")
      .select("status")
      .eq("meal_id", mealId)
      .maybeSingle();
    if (bookingError) return fail(502, "Couldn't check your booking. Please try again.");
    if (booking?.status === "skipped") return fail(409, "You skipped this meal, so there's no pass for it.");

    const key = pemFromEnv("MEAL_PASS_PRIVATE_KEY");
    if (!key) return fail(500, SETUP_PROBLEM);

    const payload = { s: who.student.id, m: meal.id, h: meal.hostel_id, d: meal.date, t: meal.type };
    return Response.json({ ok: true, token: signPass(payload, key), payload });
  } catch (e) {
    return routeError(e, SETUP_PROBLEM);
  }
}
