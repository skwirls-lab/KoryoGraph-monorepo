"use server";

import { AiError } from "@koryo/ai";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { buildBoard } from "../action-board";
import { aiFor } from "../ai";
import { getCtx } from "../context";
import { authorize } from "../lib/authorize";
import { storedUpload } from "../lib/stored-upload";

const need = { permission: "attendance.write", module: "intelligence" } as const;
const MAX_BYTES = 12 * 1024 * 1024;

async function consentGapNames(sessionId: string): Promise<string[]> {
  const ctx = await getCtx();
  const { data } = await ctx.supabase.rpc("recording_consent_gaps", { p_session_id: sessionId });
  return (data ?? []).map((g) => g.name ?? "a student");
}

/**
 * Register audio the browser put in storage; the transcribe job picks it up.
 * - voice: the instructor's own debrief after class (no students are recorded).
 * - audio: the class itself, refused if any minor on the roster lacks AI-processing consent.
 */
export async function submitRecording(form: FormData): Promise<ActionResult<{ id: string }>> {
  const ctx = await getCtx();
  const denied = authorize(ctx, need);
  if (denied) return denied;
  const sessionId = z.uuid().safeParse(form.get("sessionId"));
  const kind = z.enum(["voice", "audio"]).safeParse(form.get("kind"));
  if (!sessionId.success || !kind.success) return fail("Choose a recording.");
  const file = await storedUpload(ctx, form, `recordings/${sessionId.data}`, MAX_BYTES);
  if ("error" in file) return fail(file.error);
  const refuse = async (message: string) => { await file.discard(); return fail(message); };
  if (!file.mime.startsWith("audio/") && !file.mime.startsWith("video/webm")) return refuse("That isn't an audio file.");
  if (file.size < 1000) return refuse("That recording is empty.");
  if (kind.data === "audio") {
    const gaps = await consentGapNames(sessionId.data);
    if (gaps.length) return refuse(`The class can't be recorded: no AI-processing consent for ${gaps.join(", ")}. Use a voice debrief instead.`);
  }
  const { data, error } = await ctx.supabase.from("class_recordings").insert({
    tenant_id: ctx.tenantId as string, session_id: sessionId.data, source: kind.data, storage_path: file.path, mime: file.mime, size_bytes: file.size, created_by: ctx.userId,
  }).select("id").single();
  if (error || !data) return refuse(error?.message.includes("consent") ? "Every minor on the roster needs AI-processing consent first." : "Couldn't save the recording.");
  revalidatePath(`/mat/session/${sessionId.data}`);
  return ok({ id: data.id });
}

/** Manual mode: the instructor types (or pastes) what happened; it's analysed into a board right away. */
export async function submitClassNotes(input: { sessionId: string; notes: string }): Promise<ActionResult<{ approvalId: string }>> {
  const ctx = await getCtx();
  const denied = authorize(ctx, need);
  if (denied) return denied;
  const v = z.object({ sessionId: z.uuid(), notes: z.string().trim().min(10, { error: "Write a few sentences about the class" }).max(20_000) }).safeParse(input);
  if (!v.success) return fail(v.error.issues[0]?.message ?? "Write a few sentences about the class");
  const { data: rec, error } = await ctx.supabase.from("class_recordings").insert({
    tenant_id: ctx.tenantId as string, session_id: v.data.sessionId, source: "notes", status: "transcribed", transcript: v.data.notes, created_by: ctx.userId,
  }).select("id, tenant_id, session_id").single();
  if (error || !rec) return fail("Couldn't save the notes.");
  try {
    const r = await buildBoard(ctx.supabase, aiFor(ctx), { ...rec, source: "notes", transcript: v.data.notes }, ctx.userId);
    revalidatePath(`/mat/session/${v.data.sessionId}`);
    return ok({ approvalId: r.approvalId });
  } catch (err) {
    const message = err instanceof AiError
      ? err.code === "no_fixture" || err.code === "no_key" || err.code === "no_model" ? "AI isn't configured on this server (no OpenRouter key), so notes can't be turned into a board. Take attendance on the roster instead." : err.message
      : "Couldn't build the board.";
    await ctx.supabase.from("class_recordings").update({ status: "failed", error: message }).eq("id", rec.id);
    revalidatePath(`/mat/session/${v.data.sessionId}`);
    return fail(message);
  }
}
