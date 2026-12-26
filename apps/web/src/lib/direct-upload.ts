"use client";

import { createBrowserClient } from "@koryo/db/browser";

/**
 * Sends a file from the browser straight to private storage (its RLS policies decide who may write where) and
 * returns the form a server action expects: the stored path instead of the bytes. Hosting platforms cap request
 * bodies at a few megabytes, so files never travel through a server action.
 */
export async function uploadToStorage(file: File, folder: string, fields: Record<string, string> = {}): Promise<{ form: FormData } | { error: string }> {
  const db = createBrowserClient();
  const { data } = await db.auth.getClaims();
  const tenant = (data?.claims.app_metadata as { tenant_id?: string } | undefined)?.tenant_id;
  if (!tenant) return { error: "Your session has ended. Sign in again." };
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(file.name)?.[1] ?? "bin").toLowerCase();
  const path = `${tenant}/${folder}/${crypto.randomUUID()}.${ext}`;
  const { error } = await db.storage.from("tenant-media").upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
  if (error) return { error: "The upload didn't go through. Check your connection and try again." };
  const form = new FormData();
  for (const [k, v] of Object.entries({ ...fields, path, name: file.name, type: file.type })) form.set(k, v);
  return { form };
}
