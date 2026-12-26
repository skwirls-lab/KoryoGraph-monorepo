import type { Job } from "./types";

const BUCKET = "tenant-media";

/**
 * Daily: delete class audio and practice clips that are past the school's schedule, or whose family withdrew AI
 * consent, then clear old transcripts and AI log text. A row is only marked deleted once storage confirms.
 */
export const mediaRetention: Job = async ({ db, now, tenantId, log }) => {
  const scope = tenantId ? { p_tenant_id: tenantId } : {};
  const stats = { recordings: 0, clips: 0, files: 0, failed: 0, transcripts: 0, ai_logs: 0 };
  // 500 at a time; a few rounds clear any backlog without one endless run.
  for (let round = 0; round < 10; round++) {
    const { data: due, error } = await db.rpc("media_due_for_deletion", { p_now: now.toISOString(), ...scope });
    if (error) throw new Error(`media_due_for_deletion: ${error.message}`);
    if (!due?.length) break;
    let progressed = false;
    for (const kind of ["recording", "technique"] as const) {
      const rows = due.filter((d) => d.kind === kind);
      if (!rows.length) continue;
      const paths = rows.flatMap((r) => r.paths ?? []);
      if (paths.length) {
        const { error: rmErr } = await db.storage.from(BUCKET).remove(paths);
        if (rmErr) { stats.failed += rows.length; log.error({ kind, err: rmErr.message }, "media deletion failed"); continue; }
      }
      const { error: markErr } = await db.rpc("media_deleted", { p_kind: kind, p_ids: rows.map((r) => r.id) });
      if (markErr) throw new Error(`media_deleted: ${markErr.message}`);
      stats[kind === "recording" ? "recordings" : "clips"] += rows.length;
      stats.files += paths.length;
      progressed = true;
    }
    if (!progressed) break;
  }
  const { data: purged, error: pErr } = await db.rpc("purge_transcripts", { p_now: now.toISOString(), ...scope });
  if (pErr) throw new Error(`purge_transcripts: ${pErr.message}`);
  const p = purged as { transcripts: number; ai_logs: number };
  stats.transcripts = p.transcripts;
  stats.ai_logs = p.ai_logs;
  if (stats.failed) throw new Error(`${stats.failed} item(s) couldn't be deleted from storage`);
  return stats;
};
