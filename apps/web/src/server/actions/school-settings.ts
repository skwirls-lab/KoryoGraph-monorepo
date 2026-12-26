"use server";

import type { Json } from "@koryo/db/types";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { SCHOOL_SETTINGS, type SettingsGroup } from "@/lib/school-settings";
import { getCtx } from "../context";
import { authorize } from "../lib/authorize";

/** Change one group of school settings. Merged in SQL (set_school_settings), so two people saving don't overwrite each other. */
export async function saveSchoolSettings(group: SettingsGroup, input: Record<string, unknown>): Promise<ActionResult> {
  const ctx = await getCtx();
  const denied = authorize(ctx, { permission: "settings.manage" });
  if (denied) return denied;
  if (!Object.hasOwn(SCHOOL_SETTINGS, group)) return fail("Unknown setting.");
  const parsed = (SCHOOL_SETTINGS[group] as z.ZodType<Record<string, unknown>>).safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Check the form.");
  const { error } = await ctx.supabase.rpc("set_school_settings", { p_group: group, p_patch: parsed.data as Json });
  if (error) return fail(/duplicate|unique/.test(error.message) ? "Another school already uses that number." : error.code === "22023" ? error.message.charAt(0).toUpperCase() + error.message.slice(1) + "." : "Couldn't save.");
  revalidatePath("/desk/settings", "layout");
  return ok();
}
