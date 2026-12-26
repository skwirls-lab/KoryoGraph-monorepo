import Link from "next/link";
import { forbidden } from "next/navigation";
import { PageHeader } from "@koryo/ui/components/app/page-header";
import { PrivacyForm } from "@/components/settings/school-settings-forms";
import { privacySettings } from "@/lib/school-settings";
import { requireSurfacePage } from "@/server/context";

export const metadata = { title: "Children's data" };

export default async function Page() {
  const ctx = await requireSurfacePage("desk");
  if (!ctx.permissions.has("settings.manage")) forbidden();
  const { data: t } = await ctx.supabase.from("tenants").select("settings").eq("id", ctx.tenantId ?? "").maybeSingle();
  return (
    <>
      <PageHeader eyebrow={<Link href="/desk/settings">Settings</Link>} title="Children's data" description="Recordings of children are deleted on a schedule. Shorter is safer." />
      <PrivacyForm {...privacySettings(t?.settings)} />
    </>
  );
}
