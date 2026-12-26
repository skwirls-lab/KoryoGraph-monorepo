import Link from "next/link";
import { NeedsYou, TodayClasses, type TodayClass } from "@/components/dashboard/today";
import { UpcomingEvents } from "@/components/events/upcoming";
import { ScheduleSuggestions } from "@/components/schedule/suggestions";
import { StaffCompliance } from "@/components/staff/compliance";
import { OpenTasks } from "@/components/tasks/open-tasks";
import { formatDate } from "@koryo/ui/components/app/date-text";
import { formatMoney } from "@koryo/ui/components/app/money-text";
import { PageHeader } from "@koryo/ui/components/app/page-header";
import { StatCard } from "@koryo/ui/components/app/stat-card";
import { todayList, type DeskToday } from "@/lib/today-list";
import { requireSurfacePage } from "@/server/context";
import { readyStripe } from "@/server/payments/stripe";
import { locationScope } from "@/server/queries/locations";
import { todaySessions } from "@/server/queries/mat";
import { staffOptions } from "@/server/queries/schedule";

export const metadata = { title: "Today" };

/** This week so far vs the same point last week (never a partial week against a full one). */
function delta(now: number, before: number, fullLastWeek: number): { text: string; tone: "positive" | "negative" | "neutral" } {
  if (before === 0) return { text: `Last week: ${fullLastWeek} in total`, tone: "neutral" };
  const pct = Math.round(((now - before) / before) * 100);
  return { text: `${pct >= 0 ? "+" : ""}${pct}% vs this point last week (${before}); ${fullLastWeek} all last week`, tone: pct > 0 ? "positive" : pct < 0 ? "negative" : "neutral" };
}

export default async function DeskDashboard() {
  const ctx = await requireSurfacePage("desk");
  const canBilling = ctx.modules.has("billing") && ctx.permissions.has("billing.read");
  const now = new Date();
  const month = new Intl.DateTimeFormat("en-CA", { timeZone: ctx.tz }).format(now).slice(0, 7) + "-01";
  const [{ data: d }, { data: todayRaw }, sessions, staff, scope, { data: mrr }, stripe] = await Promise.all([
    ctx.supabase.from("v_owner_dashboard").select("*").eq("tenant_id", ctx.tenantId).maybeSingle(),
    ctx.supabase.rpc("desk_today"),
    todaySessions(ctx),
    staffOptions(ctx),
    locationScope(ctx),
    canBilling ? ctx.supabase.from("v_mrr_monthly").select("mrr_cents").eq("month", month).maybeSingle() : Promise.resolve({ data: null }),
    canBilling ? readyStripe(ctx) : Promise.resolve(null),
  ]);
  const cardsReady = Boolean(stripe && "stripe" in stripe);
  const today = (todayRaw ?? {}) as DeskToday;
  const money = (c: number) => formatMoney(Math.round(c / 100) * 100, ctx.currency).replace(/\.00$/, "");
  const who = new Map(staff.map((x) => [x.id, x.name]));
  const classes: TodayClass[] = sessions.map((x) => ({
    id: x.id, name: x.name, time: formatDate(x.starts_at, ctx.tz, "time"), instructors: x.instructor_ids.map((id) => who.get(id)).filter(Boolean).join(", "),
    booked: x.stats?.booked ?? 0, capacity: x.capacity, present: x.stats?.attended ?? 0, tag: x.tag, cancelled: x.status === "cancelled",
  }));
  const { data: rollup } = scope.multi ? await ctx.supabase.rpc("location_rollup") : { data: null };
  const att = delta(d?.attendance_this_week ?? 0, d?.attendance_last_week_to_date ?? 0, d?.attendance_last_week ?? 0);
  return (
    <>
      <PageHeader title="Today" description={now.toLocaleDateString("en-US", { timeZone: ctx.tz, weekday: "long", month: "long", day: "numeric" })} actions={<Link href="/desk/reports" className="text-sm">All reports</Link>} />
      <div className="grid items-start gap-4 lg:grid-cols-[3fr_2fr]">
        <NeedsYou items={todayList(today, now, money, cardsReady)} />
        <TodayClasses classes={classes} />
      </div>
      <section aria-label="Key numbers" className="mt-4 grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatCard label="Active students" value={d?.active_students ?? 0} hint={`${d?.trials ?? 0} on trial`} href="/desk/people?status=active&type=student" />
        <StatCard label="Attendance this week" value={d?.attendance_this_week ?? 0} delta={att.text} tone={att.tone} href="/desk/reports/attendance" />
        {canBilling ? <StatCard label="Monthly recurring" value={money(mrr?.mrr_cents ?? 0)} href="/desk/reports/mrr" /> : null}
        {canBilling ? <StatCard label="Past due" value={money(today.past_due?.cents ?? 0)} hint={today.past_due?.families ? `${today.past_due.families} famil${today.past_due.families === 1 ? "y" : "ies"}` : "All paid up"} href="/desk/reports/ar-aging" /> : null}
      </section>
      {rollup && rollup.length > 1 ? (
        <section aria-labelledby="by-loc-h" className="mt-6 rounded-xl border border-default bg-surface p-4 sm:p-5">
          <h2 id="by-loc-h" className="mb-3 text-base font-semibold">By location</h2>
          <table className="w-full text-sm">
            <caption className="sr-only">Key numbers by location</caption>
            <thead><tr className="text-left text-fg-muted"><th className="py-1 font-medium">Location</th><th className="py-1 text-right font-medium">Active students</th><th className="py-1 text-right font-medium">Classes today</th><th className="py-1 text-right font-medium">Check-ins this week</th></tr></thead>
            <tbody className="divide-y divide-default">
              {rollup.map((r) => <tr key={r.location_id} className={r.location_id === scope.selected ? "font-semibold" : undefined}><th scope="row" className="py-1.5 text-left font-normal">{r.location_name}</th><td className="text-right tabular">{r.active_students}</td><td className="text-right tabular">{r.classes_today}</td><td className="text-right tabular">{r.attendance_this_week}</td></tr>)}
              <tr className="font-semibold"><th scope="row" className="py-1.5 text-left">All locations</th><td className="text-right tabular">{rollup.reduce((n, r) => n + r.active_students, 0)}</td><td className="text-right tabular">{rollup.reduce((n, r) => n + r.classes_today, 0)}</td><td className="text-right tabular">{rollup.reduce((n, r) => n + r.attendance_this_week, 0)}</td></tr>
            </tbody>
          </table>
        </section>
      ) : null}
      <section className="mt-6 grid gap-4 md:grid-cols-2" aria-label="More">
        <OpenTasks ctx={ctx} />
        <UpcomingEvents ctx={ctx} />
        <StaffCompliance ctx={ctx} limit={5} />
        <ScheduleSuggestions ctx={ctx} />
      </section>
    </>
  );
}
