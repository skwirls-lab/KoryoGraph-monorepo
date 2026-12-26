/** Attendance access codes (app.attendance_access) in words. Staff see the reason; families get a next step. */
export type AccessCode = "ok" | "trial" | "past_due" | "no_membership" | "expired" | "suspended" | "on_hold" | "program_not_included" | "weekly_limit" | "pack_empty" | "see_desk";

const STAFF: Record<AccessCode, string | null> = {
  ok: null,
  trial: "Trial",
  past_due: "Payment due",
  no_membership: "No membership",
  expired: "Membership ended",
  suspended: "Suspended",
  on_hold: "On hold",
  program_not_included: "Not in plan",
  weekly_limit: "Weekly limit reached",
  pack_empty: "Class pack used up",
  see_desk: "See front desk",
};

const isCode = (c: string): c is AccessCode => c in STAFF;

/** Short badge for staff screens; null when nothing needs attention. */
export function accessLabel(code: string | null | undefined): string | null {
  return code && isCode(code) ? STAFF[code] : null;
}

/** Codes that need a decision (as opposed to a note like "Trial"). */
export const needsDecision = (code: string | null | undefined): boolean => Boolean(code) && !["ok", "trial", "past_due"].includes(code as string);

/** What a family reads when they can't book online. */
export function accessForFamilies(code: string, limit?: number): string {
  switch (code) {
    case "weekly_limit": return `Your plan covers ${limit ? `${limit} class${limit === 1 ? "" : "es"}` : "a set number of classes"} a week, and this week is full.`;
    case "pack_empty": return "Your class pack is used up. Message the school to add another.";
    case "on_hold": return "Your membership is on hold for that date. Message the school to restart it.";
    case "program_not_included": return "Your plan doesn't include this class. Message the school to add it.";
    case "expired": return "Your membership has ended. Message the school to renew.";
    case "suspended": return "Your account needs attention before you can book. See Billing, or message the school.";
    default: return "This class can't be booked online. Please message the school.";
  }
}
