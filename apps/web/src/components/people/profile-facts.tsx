import { formatDate } from "@koryo/ui/components/app/date-text";
import { formatMoney } from "@koryo/ui/components/app/money-text";
import { RankBadge } from "@koryo/ui/components/app/rank-badge";
import { Badge } from "@koryo/ui/components/ui/badge";
import type { Database } from "@koryo/db/types";
import { StatusBadge } from "./status-badge";

const KIND: Record<string, string> = { student: "Student", guardian: "Parent", lead: "Lead", staff: "Staff" };
const TROUBLE: Record<string, string> = { suspended: "Suspended: payment needed", past_due: "Payment due", on_hold: "Membership on hold" };

/** The line under a name: belt, membership trouble, money owed and last class, before anything else. */
export function ProfileFacts({ summary: s, status, kinds, pastDueCents, currency, tz }: { summary: Database["public"]["Views"]["v_student_summary"]["Row"] | null; status: string; kinds: string[]; pastDueCents: number | null; currency: string; tz: string }) {
  const trouble = s?.membership_status ? TROUBLE[s.membership_status] : undefined;
  const student = kinds.includes("student");
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {s?.rank_name ? <RankBadge name={s.rank_name} beltColor={s.belt_color ?? "#f5f5f5"} stripes={s.stripes ?? 0} stripesMax={s.stripes_max ?? 0} /> : null}
      {trouble ? <Badge variant="outline" className={s?.membership_status === "suspended" ? "border-danger/60 bg-transparent text-danger" : "border-warning/60 bg-transparent text-warning"}>{trouble}</Badge> : <StatusBadge status={status} />}
      {pastDueCents ? <span className="font-medium text-danger">{formatMoney(pastDueCents, currency)} past due</span> : null}
      <span>{kinds.map((k) => KIND[k] ?? k).join(", ")}{s?.program_name ? `, ${s.program_name}` : ""}</span>
      {s?.plan_name ? <span>{s.plan_name}{s.class_pack_remaining !== null ? ` (${s.class_pack_remaining} left)` : ""}</span> : null}
      {student ? <span>{s?.last_attended_at ? `Last class ${formatDate(s.last_attended_at, tz, "short")}, ${s.classes_30d ?? 0} in 30 days` : "No classes yet"}</span> : null}
    </span>
  );
}
