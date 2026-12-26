"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MoreHorizontal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@koryo/ui/components/ui/sheet";
import { cn } from "@koryo/ui/lib/utils";
import type { ResolvedNavItem } from "@/lib/nav";
import { NavIcon } from "./nav-icon";
import { UserMenu } from "./user-menu";

const TABS = 5;

/** Mobile-first shell with a bottom tab bar (Mat and Home). Tap targets ≥ 48px; past five tabs, the rest go under More. */
export function TabShell({
  surface, title, nav, user, headerExtra, logoUrl, children,
}: {
  surface: "mat" | "home";
  title: string;
  nav: ResolvedNavItem[];
  user: { name: string; email: string | null; role: string | null };
  headerExtra?: ReactNode;
  logoUrl?: string | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const root = `/${surface}`;
  const [moreOpen, setMoreOpen] = useState(false);
  const tabs = nav.length > TABS ? nav.slice(0, TABS - 1) : nav;
  const rest = nav.slice(tabs.length);
  const isActive = (href: string) => (href === root ? pathname === root : pathname === href || pathname.startsWith(`${href}/`));
  const restBadge = rest.reduce((n, i) => n + (i.badge ?? 0), 0);
  const tabClass = "flex min-h-14 w-full flex-col items-center justify-center gap-1 px-0.5 text-xs font-medium text-fg-secondary no-underline";
  return (
    <div className="flex min-h-dvh flex-col pb-[calc(4.5rem+env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-default bg-background/90 px-4 backdrop-blur">
        {/* Signed storage URL (short-lived); next/image would proxy and cache it. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {logoUrl ? <img src={logoUrl} alt="" className="size-8 shrink-0 rounded object-contain" /> : null}
        <div className="min-w-0 flex-1">
          <div className="truncate font-display font-bold">{title}</div>
        </div>
        {headerExtra}
        <UserMenu name={user.name} email={user.email} role={user.role} />
      </header>
      <main id="main" className="mx-auto w-full max-w-3xl flex-1 p-4 sm:p-6">
        {children}
      </main>
      <nav aria-label={surface === "mat" ? "Mat" : "Home"} className="fixed inset-x-0 bottom-0 z-30 border-t border-default bg-surface pb-[env(safe-area-inset-bottom)]">
        <ul className="mx-auto flex max-w-3xl">
          {tabs.map((item) => {
            const active = isActive(item.href);
            return (
              <li key={item.href} className="min-w-0 flex-1">
                <Link
                  href={item.locked ? `${root}` : item.href}
                  aria-current={active ? "page" : undefined}
                  aria-disabled={item.locked || undefined}
                  className={cn(
                    tabClass,
                    active && "text-brand-text",
                    item.locked && "opacity-50",
                  )}
                >
                  <NavIcon icon={item.icon} className="size-5" />
                  <span className="max-w-full truncate">{item.label}</span>
                </Link>
              </li>
            );
          })}
          {rest.length ? (
            <li className="min-w-0 flex-1">
              <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
                <SheetTrigger className={cn(tabClass, "relative", rest.some((i) => isActive(i.href)) && "text-brand-text")} aria-label={restBadge ? `More, ${restBadge} new` : "More"}>
                  <MoreHorizontal aria-hidden className="size-5" /><span>More</span>
                  {restBadge ? <span aria-hidden className="absolute right-1/4 top-1.5 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] font-semibold leading-4 text-primary-foreground">{restBadge}</span> : null}
                </SheetTrigger>
                <SheetContent side="bottom" className="pb-[calc(1rem+env(safe-area-inset-bottom))]">
                  <SheetHeader><SheetTitle>More</SheetTitle><SheetDescription className="sr-only">Other pages</SheetDescription></SheetHeader>
                  <ul className="grid grid-cols-2 gap-2 px-4">
                    {rest.map((item) => (
                      <li key={item.href}>
                        <Link href={item.locked ? root : item.href} aria-disabled={item.locked || undefined} aria-current={isActive(item.href) ? "page" : undefined} onClick={() => setMoreOpen(false)}
                          className={cn("flex min-h-14 items-center gap-3 rounded-xl border border-default bg-surface px-4 font-medium text-fg no-underline", item.locked && "opacity-50")}>
                          <NavIcon icon={item.icon} className="size-5" /><span className="flex-1">{item.label}</span>
                          {item.badge ? <span className="rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground">{item.badge}</span> : null}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </SheetContent>
              </Sheet>
            </li>
          ) : null}
        </ul>
      </nav>
    </div>
  );
}
