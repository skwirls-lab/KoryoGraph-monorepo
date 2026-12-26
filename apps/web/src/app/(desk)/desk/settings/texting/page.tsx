import Link from "next/link";
import { forbidden } from "next/navigation";
import { PageHeader } from "@koryo/ui/components/app/page-header";
import { TextingForm } from "@/components/settings/school-settings-forms";
import { leadSettings } from "@/lib/school-settings";
import { requireSurfacePage } from "@/server/context";

export const metadata = { title: "Texting and new leads" };

export default async function Page() {
  const ctx = await requireSurfacePage("desk");
  if (!ctx.permissions.has("settings.manage")) forbidden();
  const { data: t } = await ctx.supabase.from("tenants").select("settings").eq("id", ctx.tenantId ?? "").maybeSingle();
  return (
    <>
      <PageHeader eyebrow={<Link href="/desk/settings">Settings</Link>} title="Texting &amp; new leads" description="Speed matters: the first school to answer usually wins the family." />
      <TextingForm smsNumber={(t?.settings as { sms_number?: string } | null)?.sms_number ?? ""} alertEmail={leadSettings(t?.settings).alert_email} />
    </>
  );
}
