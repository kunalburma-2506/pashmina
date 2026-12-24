import { timingSafeEqual } from "node:crypto";

/** Is this call from our own timer? It sends "Authorization: Bearer <CRON_SECRET>". */
export function fromOurTimer(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const a = Buffer.from(req.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}
