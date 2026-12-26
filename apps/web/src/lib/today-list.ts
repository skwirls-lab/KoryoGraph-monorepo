/** Turns desk_today() into the owner's short to-do list: what needs a person, most urgent first. */
export interface DeskToday {
  new_leads?: { n: number; oldest: string | null; names: string[] | null; first: string | null };
  past_due?: { cents: number; n: number; families: number };
  failed_payments?: { n: number; cents: number };
  last_run_errors?: string[] | null;
  access_flags?: { n: number; names: string[] | null };
  unsigned?: number;
  unread?: number;
  approvals?: Record<string, number>;
  at_risk?: number;
  low_stock?: number;
  next_test?: { id: string; name: string; starts_at: string; registered: number; invited: number } | null;
}
export interface TodayItem { key: string; icon: "lead" | "money" | "risk" | "door" | "message" | "sparkles" | "test" | "stock" | "form"; title: string; detail: string; action: string; href: string; urgent?: boolean; more?: { label: string; href: string } | undefined }

const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (names: string[] | null | undefined, n: number) => {
  const shown = (names ?? []).slice(0, 2);
  return n > shown.length ? `${shown.join(", ")} and ${n - shown.length} more` : shown.join(" and ");
};
export function sinceWords(iso: string, now: Date): string {
  const min = Math.max(1, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  return min < 60 ? s(min, "minute") : min < 48 * 60 ? s(Math.round(min / 60), "hour") : s(Math.round(min / 1440), "day");
}

export function todayList(d: DeskToday, now: Date, money: (cents: number) => string, cardsReady = true): TodayItem[] {
  const out: TodayItem[] = [];
  const add = (cond: unknown, item: TodayItem) => { if (cond) out.push(item); };
  const leads = d.new_leads;
  add(leads?.n, {
    key: "leads", icon: "lead", urgent: true, title: leads?.n === 1 ? `Call ${leads.names?.[0]}` : `Call ${s(leads?.n ?? 0, "new lead")}`,
    detail: `${leads?.n === 1 ? "New lead" : list(leads?.names, leads?.n ?? 0)}${leads?.oldest ? `. Waiting ${sinceWords(leads.oldest, now)}` : ""}.`,
    action: leads?.n === 1 ? "Open lead" : "Open pipeline", href: leads?.n === 1 && leads.first ? `/desk/crm/leads/${leads.first}` : "/desk/crm",
  });
  const texts = d.approvals?.lead_reply ?? 0;
  add(texts, { key: "lead-texts", icon: "message", urgent: true, title: `Reply to ${s(texts, "new lead")}`, detail: "They texted. An answer is drafted for each.", action: "Read replies", href: "/desk/inbox/approvals?kind=lead_reply" });
  const failed = d.failed_payments;
  add(failed?.n, { key: "failed", icon: "money", urgent: true, title: `${s(failed?.n ?? 0, "payment")} didn't go through`, detail: `${money(failed?.cents ?? 0)} outstanding. ${cardsReady ? "Cards are retried and reminders sent on schedule." : "Card retries need Stripe, which isn't connected. Take another payment instead."}`, action: "Review", href: "/desk/billing/failed" });
  add(d.last_run_errors?.length, { key: "billing-run", icon: "money", urgent: true, title: "Last night's billing needs a look", detail: d.last_run_errors?.[0]?.slice(0, 160) ?? "", action: "Open billing", href: "/desk/billing" });
  const drift = d.approvals?.drift_outreach ?? 0;
  add(drift, { key: "drift", icon: "risk", title: `Reach out to ${s(drift, "student")} who may be drifting away`, detail: "A message is drafted for each. Read it, change it, send it.", action: "Read drafts", href: "/desk/inbox/approvals?kind=drift_outreach", more: d.at_risk ? { label: `See all ${d.at_risk} at risk`, href: "/desk/people?risk=high" } : undefined });
  add(!drift && d.at_risk, { key: "risk", icon: "risk", title: `${s(d.at_risk ?? 0, "student")} at risk of leaving`, detail: "Attendance has dropped or stopped.", action: "See who", href: "/desk/people?risk=high" });
  add(d.unread, { key: "unread", icon: "message", title: `Answer ${s(d.unread ?? 0, "message")}`, detail: "Families are waiting for a reply.", action: "Open inbox", href: "/desk/inbox" });
  add(d.access_flags?.n, { key: "access", icon: "door", title: `${s(d.access_flags?.n ?? 0, "student")} trained without a covering membership`, detail: `${list(d.access_flags?.names, d.access_flags?.n ?? 0)}, in the last 7 days.`, action: "Sort it out", href: "/desk/reports/access" });
  const t = d.next_test;
  add(t && Date.parse(t.starts_at) - now.getTime() < 14 * 86_400_000, { key: "test", icon: "test", title: `${t?.name} is coming up`, detail: `${s(t?.registered ?? 0, "student")} registered${t?.invited ? `, ${t.invited} invited and not registered yet` : ""}.`, action: "Open test", href: `/desk/testing/${t?.id}` });
  const other = Object.entries(d.approvals ?? {}).filter(([k]) => k !== "drift_outreach" && k !== "lead_reply").reduce((a, [, n]) => a + n, 0);
  add(other, { key: "approvals", icon: "sparkles", title: `${s(other, "draft")} to approve`, detail: "Family updates, class notes and other AI drafts.", action: "Review", href: "/desk/inbox/approvals" });
  add(d.unsigned, { key: "unsigned", icon: "form", title: `${s(d.unsigned ?? 0, "person", "people")} with unsigned forms`, detail: "Waivers and agreements.", action: "See list", href: "/desk/compliance" });
  add(d.low_stock, { key: "stock", icon: "stock", title: `${s(d.low_stock ?? 0, "item")} running low`, detail: "At or below the reorder point.", action: "See stock", href: "/desk/retail" });
  return out;
}
