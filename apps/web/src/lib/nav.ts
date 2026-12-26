/** Navigation per surface. Items gate on permission (hidden) and module (shown locked → upgrade). */
export const ICONS = [
  "dashboard", "rocket", "users", "calendar", "award", "book", "credit-card", "shopping-bag", "megaphone",
  "party", "inbox", "chart", "settings", "check-square", "home", "message", "trending-up", "wallet", "sparkles", "clipboard", "bus", "id-card", "list-todo", "bot",
] as const;
export type IconKey = (typeof ICONS)[number];

export interface NavItem {
  href: string;
  label: string;
  icon: IconKey;
  permission?: string;
  module?: string;
  group?: string;
}

export interface ResolvedNavItem {
  href: string;
  label: string;
  icon: IconKey;
  locked: boolean;
  module?: string;
  badge?: number;
  group?: string;
}

/** Grouped by the job, daily work first. */
export const DESK_NAV: NavItem[] = [
  { href: "/desk", label: "Today", icon: "dashboard", permission: "desk.access" },
  { href: "/desk/inbox", label: "Inbox", icon: "inbox", permission: "comms.send" },
  { href: "/desk/tasks", label: "Tasks", icon: "list-todo", permission: "people.read" },
  { href: "/desk/copilot", label: "Copilot", icon: "bot", permission: "ai.use", module: "intelligence" },
  { href: "/desk/people", label: "People", icon: "users", permission: "people.read", group: "Students" },
  { href: "/desk/crm", label: "Leads", icon: "trending-up", permission: "crm.manage", module: "grow", group: "Students" },
  { href: "/desk/testing", label: "Testing", icon: "check-square", permission: "testing.manage", group: "Students" },
  { href: "/desk/documents", label: "Forms", icon: "clipboard", permission: "people.read", group: "Students" },
  { href: "/desk/schedule", label: "Schedule", icon: "calendar", permission: "desk.access", group: "Classes" },
  { href: "/desk/programs", label: "Programs", icon: "award", permission: "desk.access", group: "Classes" },
  { href: "/desk/curriculum", label: "Curriculum", icon: "book", permission: "desk.access", group: "Classes" },
  { href: "/desk/events", label: "Events", icon: "party", permission: "events.manage", module: "programs_plus", group: "Classes" },
  { href: "/desk/afterschool", label: "After-school", icon: "bus", permission: "events.manage", module: "programs_plus", group: "Classes" },
  { href: "/desk/billing", label: "Billing", icon: "credit-card", permission: "billing.read", module: "billing", group: "Money" },
  { href: "/desk/retail", label: "Retail", icon: "shopping-bag", permission: "retail.sell", module: "retail", group: "Money" },
  { href: "/desk/reports", label: "Reports", icon: "chart", permission: "reports.read", group: "Money" },
  { href: "/desk/broadcasts", label: "Broadcasts", icon: "megaphone", permission: "comms.send", module: "grow", group: "Outreach" },
  { href: "/desk/automations", label: "Automations", icon: "sparkles", permission: "automations.manage", module: "grow", group: "Outreach" },
  { href: "/desk/staff", label: "Staff", icon: "id-card", permission: "staff.manage", group: "School" },
  { href: "/desk/settings", label: "Settings", icon: "settings", permission: "desk.access", group: "School" },
  { href: "/desk/onboarding", label: "Get started", icon: "rocket", permission: "settings.manage", group: "School" },
];

export const MAT_NAV: NavItem[] = [
  { href: "/mat", label: "Today", icon: "calendar", permission: "mat.access" },
  { href: "/mat/students", label: "Students", icon: "users", permission: "mat.access" },
  { href: "/mat/schedule", label: "Schedule", icon: "clipboard", permission: "mat.access" },
  { href: "/mat/testing", label: "Testing", icon: "check-square", permission: "testing.manage" },
  { href: "/mat/reviews", label: "Reviews", icon: "sparkles", permission: "ai.approve", module: "vision" },
];

export const HOME_NAV: NavItem[] = [
  { href: "/home", label: "Home", icon: "home", permission: "home.access" },
  { href: "/home/schedule", label: "Schedule", icon: "calendar", permission: "home.access" },
  { href: "/home/progress", label: "Progress", icon: "trending-up", permission: "home.access" },
  { href: "/home/billing", label: "Billing", icon: "wallet", permission: "home.access", module: "billing" },
  { href: "/home/messages", label: "Messages", icon: "message", permission: "home.access" },
  { href: "/home/assistant", label: "Ask", icon: "bot", permission: "home.access", module: "intelligence" },
  { href: "/home/events", label: "Events", icon: "party", permission: "home.access", module: "programs_plus" },
  { href: "/home/documents", label: "Forms", icon: "clipboard", permission: "home.access" },
];

export function resolveNav(
  items: readonly NavItem[],
  permissions: ReadonlySet<string>,
  modules: ReadonlySet<string>,
  badges: Record<string, number> = {},
): ResolvedNavItem[] {
  return items
    .filter((i) => !i.permission || permissions.has(i.permission))
    .map((i) => ({
      href: i.href, label: i.label, icon: i.icon, module: i.module, ...(i.group ? { group: i.group } : {}), locked: Boolean(i.module && !modules.has(i.module)),
      ...(badges[i.href] ? { badge: badges[i.href] } : {}),
    }));
}
