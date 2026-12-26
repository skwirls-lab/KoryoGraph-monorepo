"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { getCtx } from "../context";
import { authorize } from "../lib/authorize";
import { storedUpload } from "../lib/stored-upload";

/** Set (or clear, with no path) someone's profile photo. A minor's needs the "Photos on profile" consent. */
export async function setPersonPhoto(form: FormData): Promise<ActionResult> {
  const ctx = await getCtx();
  const denied = authorize(ctx, {});
  if (denied) return denied;
  const personId = z.uuid().safeParse(form.get("personId"));
  if (!personId.success) return fail("Choose a person.");
  let path: string | null = null;
  let discard = async () => {};
  if (form.get("path")) {
    const file = await storedUpload(ctx, form, `photos/${personId.data}`, 3 * 1024 * 1024);
    if ("error" in file) return fail(file.error);
    if (!/^image\/(jpeg|png|webp)$/.test(file.mime)) { await file.discard(); return fail("Use a JPEG, PNG or WebP photo."); }
    path = file.path;
    discard = file.discard;
  }
  const { data: old, error } = await ctx.supabase.rpc("set_person_photo", { p_person_id: personId.data, p_path: path as string });
  if (error) {
    await discard();
    return fail(error.code === "P0001" ? "A parent needs to allow profile photos first (Guardian consents → Photos on profile)." : "Couldn't save the photo.");
  }
  if (old) await ctx.supabase.storage.from("tenant-media").remove([old]);
  revalidatePath(`/desk/people/${personId.data}`);
  revalidatePath("/mat", "layout");
  return ok();
}
