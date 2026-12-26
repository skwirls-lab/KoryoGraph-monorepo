import { EmptyState } from "@koryo/ui/components/app/empty-state";
import { formatDate } from "@koryo/ui/components/app/date-text";
import { PageHeader } from "@koryo/ui/components/app/page-header";
import { Badge } from "@koryo/ui/components/ui/badge";
import { BookButton, CancelBookingButton } from "@/components/bookings/booking-buttons";
import { displayName } from "@/lib/people";
import { requireSurfacePage } from "@/server/context";
import { householdStudents } from "@/server/queries/home";

export const metadata = { title: "Schedule" };

const DAYS_SHOWN = 4;
const localDay = (iso: string, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(iso));
function byDay<T>(rows: T[], day: (r: T) => string): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const r of rows) m.set(day(r), [...(m.get(day(r)) ?? []), r]);
  return [...m.entries()];
}

export default async function HomeSchedule() {
  const ctx = await requireSurfacePage("home");
  const students = await householdStudents(ctx);
  const ids = students.map((s) => s.id);
  const [{ data: upcoming }, { data: credits }] = await Promise.all([
    ids.length ? ctx.supabase.from("v_upcoming_for_person").select("*").in("person_id", ids).neq("status", "cancelled").order("starts_at") : Promise.resolve({ data: [] }),
    ids.length ? ctx.supabase.from("makeup_credits").select("person_id").in("person_id", ids).is("used_booking_id", null).gt("expires_at", new Date().toISOString()) : Promise.resolve({ data: [] }),
  ]);
  if (students.length === 0) return <><PageHeader title="Schedule" /><EmptyState title="No students yet" /></>;
  return (
    <>
      <PageHeader title="Schedule" description="Classes that fit each student's belt and age." />
      <div className="space-y-8">
        {students.map((s) => {
          const name = displayName(s);
          const mine = (upcoming ?? []).filter((u) => u.person_id === s.id);
          const creditCount = (credits ?? []).filter((c) => c.person_id === s.id).length;
          return (
            <section key={s.id} aria-label={`${name} schedule`} className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-xl font-bold">{name}</h2>
                {creditCount ? <Badge variant="secondary">{creditCount} makeup credit{creditCount === 1 ? "" : "s"}</Badge> : null}
              </div>
              {mine.length === 0 ? <p className="text-sm text-fg-muted">No upcoming classes in {name}&apos;s programs.</p> : (() => {
                const days = byDay(mine, (u) => localDay(u.starts_at as string, ctx.tz));
                const row = (u: (typeof mine)[number]) => {
                  const label = `${name} into ${u.name} on ${formatDate(u.starts_at as string, ctx.tz, "weekday")}`;
                  const left = u.capacity === null ? null : Math.max(0, (u.capacity ?? 0) - (u.taken ?? 0));
                  return (
                    <li key={u.session_id} className="flex flex-wrap items-center gap-3 px-4 py-3" aria-label={`${u.name} ${formatDate(u.starts_at as string, ctx.tz, "weekday")}`}>
                      <div className="min-w-0 flex-1">
                        <div className="font-medium">{formatDate(u.starts_at as string, ctx.tz, "time")} <span className="font-normal">{u.name}</span></div>
                        {u.bookable && !u.booking_id && left !== null && left <= 5 ? <div className="text-sm text-fg-secondary">{left === 0 ? "Full" : `${left} spot${left === 1 ? "" : "s"} left`}</div> : null}
                      </div>
                      {u.booking_status === "booked" ? <Badge>Booked</Badge> : u.booking_status === "waitlisted" ? <Badge variant="outline">Waitlist #{u.waitlist_position}</Badge> : null}
                      {u.bookable ? (
                        u.booking_id ? <CancelBookingButton bookingId={u.booking_id} sessionId={u.session_id as string} label={label} /> : <BookButton sessionId={u.session_id as string} personId={s.id} full={left === 0} label={label} />
                      ) : <span className="text-sm text-fg-muted">Just come along</span>}
                    </li>
                  );
                };
                const block = ([day, rows]: (typeof days)[number]) => (
                  <div key={day}>
                    <h3 className="bg-elevated px-4 py-1.5 text-sm font-semibold">{formatDate(`${day}T12:00:00Z`, "UTC", "weekday")}</h3>
                    <ul className="divide-y divide-default">{rows.map(row)}</ul>
                  </div>
                );
                return (
                  <div className="overflow-hidden rounded-xl border border-default bg-surface">
                    {days.slice(0, DAYS_SHOWN).map(block)}
                    {days.length > DAYS_SHOWN ? <details><summary className="cursor-pointer border-t border-default px-4 py-3 text-sm font-medium">Show {days.length - DAYS_SHOWN} more days</summary>{days.slice(DAYS_SHOWN).map(block)}</details> : null}
                  </div>
                );
              })()}
            </section>
          );
        })}
      </div>
    </>
  );
}
