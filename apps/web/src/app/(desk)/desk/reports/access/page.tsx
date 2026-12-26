import Link from "next/link";
import { forbidden } from "next/navigation";
import { formatDate } from "@koryo/ui/components/app/date-text";
import { EmptyState } from "@koryo/ui/components/app/empty-state";
import { PageHeader } from "@koryo/ui/components/app/page-header";
import { AccessBadge } from "@/components/schedule/access-badge";
import { requireSurfacePage } from "@/server/context";

export const metadata = { title: "Check-ins to sort out" };

/** Who trained in the last 14 days without a membership that covers it, one row per student. */
export default async function AccessReport() {
  const ctx = await requireSurfacePage("desk");
  if (!ctx.permissions.has("people.read")) forbidden();
  const { data } = await ctx.supabase.from("v_access_flags").select("*").order("checked_in_at", { ascending: false }).limit(1000);
  const byPerson = new Map<string, { name: string; code: string; times: number; last: string; session: string }>();
  for (const r of data ?? []) {
    if (!r.person_id) continue;
    const x = byPerson.get(r.person_id);
    if (x) x.times += 1;
    else byPerson.set(r.person_id, { name: r.person_name ?? "", code: r.access_code ?? "", times: 1, last: r.checked_in_at ?? "", session: r.session_name ?? "" });
  }
  return (
    <>
      <PageHeader eyebrow={<Link href="/desk/reports">Reports</Link>} title="Check-ins to sort out" description="Students who trained in the last 14 days without a membership that covers the class." actions={ctx.permissions.has("settings.manage") ? <Link href="/desk/settings/check-in" className="text-sm">Check-in rules</Link> : undefined} />
      {byPerson.size === 0 ? <EmptyState title="Everyone is covered" description="Check-ins that a membership doesn't cover show up here." /> : (
        <ul className="divide-y divide-default rounded-xl border border-default bg-surface" aria-label="Check-ins to sort out">
          {[...byPerson.entries()].map(([id, x]) => (
            <li key={id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className="min-w-48 flex-1"><Link href={`/desk/people/${id}?tab=billing`} className="font-medium text-fg">{x.name}</Link><p className="text-sm text-fg-secondary">{x.session}, {formatDate(x.last, ctx.tz, "short")}{x.times > 1 ? ` and ${x.times - 1} more` : ""}</p></div>
              <AccessBadge code={x.code} />
              {ctx.permissions.has("billing.charge") ? <Link href={`/desk/people/${id}/enroll`} className="text-sm">Enroll</Link> : null}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
