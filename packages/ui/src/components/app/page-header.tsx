import type { ReactNode } from "react";
import { cn } from "@koryo/ui/lib/utils";

export interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  eyebrow?: ReactNode;
  /** A photo or logo beside the title. */
  media?: ReactNode;
  className?: string;
}

export function PageHeader({ title, description, actions, eyebrow, media, className }: PageHeaderProps) {
  return (
    <header className={cn("flex flex-wrap items-end justify-between gap-4 pb-6", className)}>
      <div className={cn("min-w-0", media && "flex items-center gap-4")}>
        {media}
        <div className="min-w-0 space-y-1">
        {eyebrow ? <div className="text-xs font-medium uppercase tracking-wider text-fg-muted">{eyebrow}</div> : null}
        <h1 className="text-2xl font-bold sm:text-3xl">{title}</h1>
        {description ? <p className={cn("text-sm text-fg-secondary", !media && "max-w-prose")}>{description}</p> : null}
        </div>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
