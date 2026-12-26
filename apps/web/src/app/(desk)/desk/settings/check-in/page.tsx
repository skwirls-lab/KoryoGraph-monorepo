import Link from "next/link";
import { forbidden } from "next/navigation";
import { PageHeader } from "@koryo/ui/components/app/page-header";
import { CheckInRulesForm } from "@/components/settings/school-settings-forms";
import { attendanceSettings } from "@/lib/school-settings";
import { requireSurfacePage } from "@/server/context";

export const metadata = { title: "Check-in rules" };

export default async function Page() {
  const ctx = await requireSurfacePage("desk");
  if (!ctx.permissions.has("settings.manage")) forbidden();
  const { data: t } = await ctx.supabase.from("tenants").select("settings").eq("id", ctx.tenantId ?? "").maybeSingle();
  return (
    <>
      <PageHeader eyebrow={<Link href="/desk/settings">Settings</Link>} title="Check-in rules" description="Staff can always make an exception. These rules guide the kiosk." />
      <CheckInRulesForm {...attendanceSettings(t?.settings)} />
    </>
  );
}
