import { ClipboardList, CreditCard, DoorOpen, HeartHandshake, MessageCircle, Package, Phone, Sparkles, Trophy, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@koryo/ui/components/ui/button";
import { cn } from "@koryo/ui/lib/utils";
import type { TodayItem } from "@/lib/today-list";

const ICON: Record<TodayItem["icon"], LucideIcon> = { lead: Phone, money: CreditCard, risk: HeartHandshake, door: DoorOpen, message: MessageCircle, sparkles: Sparkles, test: Trophy, stock: Package, form: ClipboardList };

export function NeedsYou({ items }: { items: TodayItem[] }) {
  return (
    <section aria-labelledby="needs-h" className="rounded-xl border border-default bg-surface">
      <h2 id="needs-h" className="px-5 pb-1 pt-4 text-lg font-semibold">Needs you today</h2>
      {items.length === 0 ? <p className="px-5 pb-5 text-fg-secondary">Nothing is waiting. Enjoy class.</p> : (
        <ul className="divide-y divide-default">
          {items.map((i) => {
            const Icon = ICON[i.icon];
            return (
              <li key={i.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                <span aria-hidden className={cn("inline-flex size-10 shrink-0 items-center justify-center rounded-full", i.urgent ? "bg-brand text-brand-foreground" : "bg-elevated text-fg-secondary")}><Icon className="size-5" /></span>
                <div className="min-w-48 flex-1"><p className="font-medium">{i.title}</p><p className="text-sm text-fg-secondary">{i.detail}{i.more ? <> <Link href={i.more.href}>{i.more.label}</Link></> : null}</p></div>
                <Button asChild size="sm" variant={i.urgent ? "default" : "outline"}><Link href={i.href} aria-label={`${i.action}: ${i.title}`}>{i.action}</Link></Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export interface TodayClass { id: string; name: string; time: string; instructors: string; booked: number; capacity: number | null; present: number; tag: "Now" | "Next" | null; cancelled: boolean }

export function TodayClasses({ classes }: { classes: TodayClass[] }) {
  return (
    <section aria-labelledby="classes-h" className="rounded-xl border border-default bg-surface">
      <div className="flex items-baseline justify-between px-5 pt-4"><h2 id="classes-h" className="text-lg font-semibold">Classes today</h2><Link href="/desk/schedule" className="text-sm">Full schedule</Link></div>
      {classes.length === 0 ? <p className="px-5 pb-5 pt-1 text-fg-secondary">No classes today.</p> : (
        <ul className="divide-y divide-default pb-1 pt-1">
          {classes.map((c) => (
            <li key={c.id} className={cn("flex items-center gap-3 px-5 py-2.5", c.cancelled && "opacity-60")}>
              <span className="w-20 shrink-0 text-sm font-medium tabular">{c.time}</span>
              <div className="min-w-0 flex-1"><Link href={`/desk/schedule/sessions/${c.id}`} className="block truncate font-medium text-fg">{c.name}</Link><p className="truncate text-xs text-fg-muted">{c.cancelled ? "Cancelled" : c.instructors || "No instructor set"}</p></div>
              {c.tag ? <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", c.tag === "Now" ? "bg-brand text-brand-foreground" : "bg-elevated text-fg-secondary")}>{c.tag}</span> : null}
              <span className="shrink-0 text-right text-sm tabular text-fg-secondary">{c.present ? `${c.present} here` : c.booked ? `${c.booked}${c.capacity ? `/${c.capacity}` : ""} booked` : ""}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
