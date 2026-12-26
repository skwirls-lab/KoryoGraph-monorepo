import "server-only";
import { createServiceClient } from "@koryo/db/service";
import { logger } from "../log";
import { JOBS } from "./registry";
import type { JobStats } from "./types";

export class UnknownJobError extends Error {}

/** Runs a job with a job_runs row (started → ok/error, stats, error text). Service role (jobs are trusted code). */
export async function runJob(name: string, opts: { now?: Date; tenantId?: string | null; params?: Record<string, string> } = {}): Promise<{ runId: string; status: "ok" | "error"; stats: JobStats; error?: string }> {
  const job = JOBS[name];
  if (!job) throw new UnknownJobError(`Unknown job ${name}`);
  const db = createServiceClient();
  const log = logger({ tenantId: opts.tenantId ?? null }).child({ job: name });
  const { data: runId, error: runError } = await db.rpc("start_job_run", { p_name: name, p_tenant_id: (opts.tenantId ?? null) as string });
  if (runError) throw new Error(`start_job_run failed: ${runError.message}`);
  if (!runId) return { runId: "", status: "ok", stats: { skipped: "already running" } };
  const run = { id: runId };
  try {
    const stats = await job({ db, now: opts.now ?? new Date(), tenantId: opts.tenantId ?? null, log, params: opts.params ?? {} });
    await db.from("job_runs").update({ status: "ok", finished_at: new Date().toISOString(), stats }).eq("id", run.id);
    return { runId: run.id, status: "ok", stats };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error({ err: message }, "job failed");
    await db.from("job_runs").update({ status: "error", finished_at: new Date().toISOString(), error: message }).eq("id", run.id);
    await alertOperators(name, message).catch(() => undefined);
    return { runId: run.id, status: "error", stats: {}, error: message };
  }
}

/** Tells whoever runs the platform that a job failed (ALERT_WEBHOOK_URL: a Slack/Teams-style {text} webhook). */
async function alertOperators(job: string, message: string): Promise<void> {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: `KoryoGraph job "${job}" failed: ${message.slice(0, 500)}` }), signal: AbortSignal.timeout(5000) });
}
