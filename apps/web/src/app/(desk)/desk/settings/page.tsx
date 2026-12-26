import Link from "next/link";
import { PageHeader } from "@koryo/ui/components/app/page-header";
import { requireSurfacePage } from "@/server/context";

export const metadata = { title: "Settings" };

const SECTIONS = [
  { href: "/desk/settings/location", title: "Location", description: "Your school's address and phone.", permission: "settings.manage" },
  { href: "/desk/settings/branding", title: "Branding", description: "Logo and the look of the staff apps.", permission: "settings.manage" },
  { href: "/desk/settings/payments", title: "Payments", description: "Connect Stripe, card readers and payment settings.", permission: "settings.manage" },
  { href: "/desk/settings/templates", title: "Message templates", description: "Wording of the emails and texts KoryoGraph sends.", permission: "comms.send" },
  { href: "/desk/settings/check-in", title: "Check-in rules", description: "What happens when a membership doesn't cover a class.", permission: "settings.manage" },
  { href: "/desk/settings/texting", title: "Texting & new leads", description: "Your school's texting number and who hears about new leads.", permission: "settings.manage" },
  { href: "/desk/settings/privacy", title: "Children's data", description: "How long class audio, practice videos and transcripts are kept.", permission: "settings.manage" },
  { href: "/desk/settings/kiosks", title: "Kiosk devices", description: "Paired check-in tablets; revoke lost devices.", permission: "kiosk.manage" },
  { href: "/desk/settings/ai", title: "AI", description: "Provider key status, model tiers, monthly budget and usage.", permission: "settings.manage" },
  { href: "/desk/settings/knowledge", title: "Knowledge base", description: "Policies and FAQs the copilot and Home assistant answer from.", permission: "settings.manage" },
  { href: "/desk/settings/api", title: "API & webhooks", description: "API keys for other tools and webhook notifications.", permission: "settings.manage" },
  { href: "/desk/settings/export", title: "Data export", description: "Download all of your school's data as a ZIP.", permission: "exports.run" },
  { href: "/desk/schedule/holidays", title: "Holidays", description: "Dates when classes don't run.", permission: "schedule.manage" },
];

export default async function SettingsPage() {
  const ctx = await requireSurfacePage("desk");
  const visible = SECTIONS.filter((s) => ctx.permissions.has(s.permission));
  return (
    <>
      <PageHeader title="Settings" description={ctx.tenantName ?? undefined} />
      <ul className="grid gap-3 md:grid-cols-2">
        {visible.map((s) => (
          <li key={s.href}>
            <Link href={s.href} className="block rounded-xl border border-default bg-surface p-4 text-fg no-underline hover:border-strong">
              <h2 className="font-semibold">{s.title}</h2>
              <p className="text-sm text-fg-secondary">{s.description}</p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
