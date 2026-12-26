import "server-only";
import type { Ctx } from "../context";

/** Signed URLs for profile photos, keyed by path (private bucket, one hour). */
export async function photoUrls(ctx: Ctx, paths: (string | null | undefined)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(paths.filter((p): p is string => Boolean(p)))];
  if (!wanted.length) return new Map();
  const { data } = await ctx.supabase.storage.from("tenant-media").createSignedUrls(wanted, 3600);
  return new Map((data ?? []).flatMap((d) => (d.path && d.signedUrl ? [[d.path, d.signedUrl] as const] : [])));
}
