import "server-only";
import type { Ctx } from "../context";

export interface StoredUpload {
  path: string;
  name: string;
  mime: string;
  size: number;
  bytes(): Promise<Buffer>;
  /** Remove it again when the action refuses or fails. */
  discard(): Promise<void>;
}

const BUCKET = "tenant-media";

/**
 * The file a browser put in storage (lib/direct-upload.ts), checked against storage's own record rather than what
 * the form claims: it must sit in this school's `folder`, and be no bigger than `maxBytes`.
 */
export async function storedUpload(ctx: Ctx, form: FormData, folder: string, maxBytes: number): Promise<StoredUpload | { error: string }> {
  const path = String(form.get("path") ?? "");
  const prefix = `${ctx.tenantId}/${folder}/`;
  if (!path.startsWith(prefix) || !/^[\w-]+\.[a-z0-9]{1,5}$/.test(path.slice(prefix.length))) return { error: "Choose a file to upload." };
  const store = ctx.supabase.storage.from(BUCKET);
  const { data, error } = await store.info(path);
  if (error || !data) return { error: "The upload didn't finish. Try again." };
  const discard = async () => { await store.remove([path]); };
  const size = data.size ?? 0;
  if (size === 0 || size > maxBytes) {
    await discard();
    return { error: size ? `Files can be up to ${Math.round(maxBytes / 1024 / 1024)} MB.` : "That file is empty." };
  }
  return {
    path, size, discard, name: String(form.get("name") ?? "file").slice(0, 200), mime: data.contentType ?? "application/octet-stream",
    async bytes() {
      const { data: blob, error: e } = await store.download(path);
      if (e || !blob) throw new Error("The uploaded file couldn't be read.");
      return Buffer.from(await blob.arrayBuffer());
    },
  };
}
