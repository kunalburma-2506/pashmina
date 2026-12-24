// How long the browser waits for Supabase before giving up on a request.
// Reading again is harmless, so reads give up early and the screen shows what's saved.
// A save that is given up on may still have worked on the server, so saves (and
// checking a login code, which can be used only once) get more time.
export const READ_TIMEOUT_MS = 8_000;
export const SAVE_TIMEOUT_MS = 20_000;

/** Database functions that change a student's meals or money. */
const SAVES = ["/rest/v1/rpc/set_booking", "/rest/v1/rpc/set_bookings_bulk", "/rest/v1/rpc/refund_meal", "/rest/v1/rpc/correct_wallet", "/rest/v1/rpc/refund_everyone", "/rest/v1/rpc/set_meal_rules", "/rest/v1/rpc/remove_person", "/auth/v1/otp", "/auth/v1/verify"];

export function timeoutFor(url: string): number {
  const path = new URL(url).pathname;
  return SAVES.some((s) => path.endsWith(s)) ? SAVE_TIMEOUT_MS : READ_TIMEOUT_MS;
}
