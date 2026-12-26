"use client";

import { Mic, Square, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@koryo/ui/components/ui/badge";
import { Button } from "@koryo/ui/components/ui/button";
import { Label } from "@koryo/ui/components/ui/label";
import { selectClass } from "@/components/forms/select-field";
import { uploadToStorage } from "@/lib/direct-upload";
import { submitClassNotes, submitRecording } from "@/server/actions/recordings";

export interface RecordingRow { id: string; source: string; status: string; error: string | null; createdAt: string; approvalId: string | null; approvalStatus: string | null }

const STATUS: Record<string, string> = { uploaded: "Waiting to transcribe", transcribing: "Transcribing…", transcribed: "Transcribed", analyzing: "Building the board…", ready: "Board ready", failed: "Failed" };

const VOICE_LIMIT_S = 180;
const PROMPTS = ["Who was here, or who was missing?", "Who did something well, or is ready to sign off?", "Any injuries or worries?", "Anyone to call or follow up with?"];

export function RecordClass({ sessionId, gaps, recordings }: { sessionId: string; gaps: string[]; recordings: RecordingRow[] }) {
  const [recording, setRecording] = useState<"voice" | "audio" | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [notes, setNotes] = useState("");
  const [mode, setMode] = useState<"voice" | "notes">("voice");
  const [pending, start] = useTransition();
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const router = useRouter();
  const busy = recordings.some((r) => ["uploaded", "transcribing", "analyzing"].includes(r.status));

  useEffect(() => {
    if (!recording) return;
    const t = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [recording]);
  useEffect(() => {
    if (!busy) return;
    const t = window.setInterval(() => router.refresh(), 5000);
    return () => window.clearInterval(t);
  }, [busy, router]);

  const upload = (file: File, kind: "voice" | "audio") => start(async () => {
    const up = await uploadToStorage(file, `recordings/${sessionId}`, { sessionId, kind });
    if ("error" in up) return void toast.error(up.error);
    const r = await submitRecording(up.form);
    if (r.ok) toast.success("Got it. Your board will be ready in a minute or two."); else toast.error(r.error);
    router.refresh();
  });
  const stop = () => { if (rec.current?.state === "recording") rec.current.stop(); setRecording(null); };
  const startRec = async (kind: "voice" | "audio") => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/webm;codecs=opus", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
      const mr = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 24_000 });
      chunks.current = [];
      mr.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const mime = mr.mimeType || "audio/webm";
        upload(new File(chunks.current, `${kind}.${mime.includes("mp4") ? "m4a" : "webm"}`, { type: mime.split(";")[0] ?? mime }), kind);
      };
      mr.start(1000);
      rec.current = mr;
      setSeconds(0);
      setRecording(kind);
      if (kind === "voice") window.setTimeout(() => { if (rec.current === mr && mr.state === "recording") { mr.stop(); setRecording(null); } }, VOICE_LIMIT_S * 1000);
    } catch {
      toast.error("The microphone isn't available. Allow access, or type notes instead.");
    }
  };
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  return (
    <section aria-labelledby="record-h" className="space-y-3 rounded-xl border border-default bg-surface p-4">
      <h2 id="record-h" className="font-semibold">After class: talk it through</h2>
      <p className="text-sm text-fg-secondary">Take a minute to say how class went. KoryoGraph drafts attendance, skill notes, injuries and follow-ups. Nothing is saved until you approve.</p>
      <div className="flex gap-1" role="group" aria-label="How">
        <Button size="sm" variant={mode === "voice" ? "secondary" : "ghost"} aria-pressed={mode === "voice"} disabled={Boolean(recording)} onClick={() => setMode("voice")}>Talk</Button>
        <Button size="sm" variant={mode === "notes" ? "secondary" : "ghost"} aria-pressed={mode === "notes"} disabled={Boolean(recording)} onClick={() => setMode("notes")}>Type</Button>
      </div>
      {mode === "voice" ? (
        <div className="space-y-3">
          <ul className="space-y-1 text-sm text-fg-secondary">{PROMPTS.map((p) => <li key={p}>{p}</li>)}</ul>
          {recording ? (
            <Button variant="destructive" size="lg" className="h-16 w-full gap-3 text-lg" onClick={stop}><Square aria-hidden className="size-5" /> {recording === "voice" ? "Done talking" : "Stop recording the class"} ({clock})</Button>
          ) : (
            <Button size="lg" className="h-16 w-full gap-3 text-lg" disabled={pending} onClick={() => void startRec("voice")}><Mic aria-hidden className="size-6" /> {pending ? "Sending…" : "Start talking"}</Button>
          )}
          <p className="text-xs text-fg-muted">Only your voice, after the students have gone. The audio is deleted on your school&apos;s schedule once it&apos;s written down.</p>
          {!recording ? (
            <details className="text-sm">
              <summary className="cursor-pointer text-fg-secondary">Record a whole class instead</summary>
              <div className="mt-2 space-y-2">
                {gaps.length ? (
                  <p role="note" className="rounded-lg border border-warning/50 bg-warning/10 p-3">Not possible for this class: no AI-processing consent for {gaps.join(", ")}.</p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" className="gap-2" disabled={pending} onClick={() => void startRec("audio")}><Mic aria-hidden className="size-4" /> Record class</Button>
                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-default px-3 py-2 text-sm">
                      <Upload aria-hidden className="size-4" /> Upload audio
                      <input type="file" accept="audio/*" className="sr-only" disabled={pending} onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f, "audio"); e.target.value = ""; }} />
                    </label>
                  </div>
                )}
              </div>
            </details>
          ) : null}
        </div>
      ) : (
        <form className="space-y-2" onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            const r = await submitClassNotes({ sessionId, notes });
            if (!r.ok) { toast.error(r.error); router.refresh(); return; }
            router.push(`/mat/session/${sessionId}/board`);
          });
        }}>
          <Label htmlFor="class-notes">What happened in class?</Label>
          <textarea id="class-notes" className={`${selectClass} h-32 py-2`} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Everyone was here except Maya. Leo nailed his low block, sign it off. Riley twisted an ankle…" />
          <Button type="submit" disabled={pending || notes.trim().length < 10}>{pending ? "Building the board…" : "Build the board"}</Button>
        </form>
      )}
      {recordings.length ? (
        <ul className="divide-y divide-default text-sm" aria-label="Recordings">
          {recordings.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 py-2">
              <span>{r.source === "notes" ? "Typed notes" : r.source === "voice" ? "Voice notes" : "Class recording"} · {new Date(r.createdAt).toLocaleTimeString("en-US", { timeStyle: "short" })}</span>
              <Badge variant={r.status === "failed" ? "destructive" : r.status === "ready" ? "secondary" : "outline"}>{r.approvalStatus && r.approvalStatus !== "pending" ? r.approvalStatus : STATUS[r.status] ?? r.status}</Badge>
              {r.error ? <span className="w-full text-xs text-danger">{r.error}</span> : null}
              {r.status === "ready" && r.approvalStatus === "pending" ? <Link href={`/mat/session/${sessionId}/board`} className="ml-auto">Open board</Link> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
