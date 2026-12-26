"use server";

import { fail, ok, type ActionResult } from "@/lib/action-result";
import { getCtx } from "../context";
import { authorize } from "../lib/authorize";

export interface SearchHit { kind: "person" | "household" | "invoice"; id: string; title: string; subtitle: string; beltColor: string | null; href: string }
const HREF = { person: "/desk/people/", household: "/desk/households/", invoice: "/desk/billing/invoices/" } as const;

/** The Desk search box: students, parents, families, leads and invoice numbers (RLS decides what's visible). */
export async function searchDesk(q: string): Promise<ActionResult<SearchHit[]>> {
  const ctx = await getCtx();
  const denied = authorize(ctx, { permission: "people.read" });
  if (denied) return denied;
  if (q.trim().length < 2) return ok([]);
  const { data, error } = await ctx.supabase.rpc("search_desk", { p_q: q.slice(0, 80) });
  if (error) return fail("Search isn't available right now.");
  return ok((data ?? []).filter((r): r is typeof r & { kind: SearchHit["kind"] } => r.kind in HREF).map((r) => ({ kind: r.kind, id: r.id, title: r.title, subtitle: r.subtitle ?? "", beltColor: r.belt_color, href: HREF[r.kind] + r.id })));
}
