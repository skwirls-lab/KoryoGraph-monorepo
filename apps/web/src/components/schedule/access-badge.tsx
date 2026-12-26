import { Badge } from "@koryo/ui/components/ui/badge";
import { cn } from "@koryo/ui/lib/utils";
import { accessLabel, needsDecision } from "@/lib/access";

/** Why a check-in needs attention (membership ended, weekly limit…); renders nothing when covered. */
export function AccessBadge({ code, className }: { code: string | null | undefined; className?: string }) {
  const label = accessLabel(code);
  if (!label) return null;
  return <Badge variant="outline" className={cn("bg-transparent", needsDecision(code) ? "border-warning/60 text-warning" : "text-fg-secondary", className)}>{label}</Badge>;
}
