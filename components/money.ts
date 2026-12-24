// How one line of a wallet reads. Used by the student's Wallet and by the admins' view of it.
import { dayInText } from "./useStudent";

export interface MoneyLine {
  id: string;
  amount_paise: number;
  kind: "topup" | "meal" | "refund" | "starting" | "credit" | "debit";
  created_at: string;
  /** why the mess office made this change */
  reason?: string | null;
  /** the meal a charge or refund is for (missing in copies saved by older versions) */
  meals?: { type: string; date: string } | null;
}

/** "Dinner, Tue, 22 Dec" */
export const mealName = (m: { type: string; date: string }) => `${m.type.charAt(0).toUpperCase()}${m.type.slice(1)}, ${dayInText(m.date)}`;

export function lineTitle(t: MoneyLine): string {
  const meal = t.meals ? mealName(t.meals) : null;
  switch (t.kind) {
    case "topup":
      return "Top-up";
    case "starting":
      return "Starting test money";
    case "refund":
      return meal ? `Refund for ${meal}` : "Refund";
    case "credit":
      return "Added by the mess office";
    case "debit":
      return "Taken by the mess office";
    default:
      return meal ?? "Meal";
  }
}

export const lineTime = (t: { created_at: string }) => new Date(t.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

/** Does this line take money out of the wallet? */
export const takesMoney = (t: MoneyLine) => t.kind === "meal" || t.kind === "debit";
