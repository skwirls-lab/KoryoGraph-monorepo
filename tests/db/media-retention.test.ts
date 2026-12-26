import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runJob } from "@/server/jobs/runner";
import { admin, createTenantWithOwner, sql } from "./harness";

let T: string, session: string, kid: string, skill: string;
const BUCKET = "tenant-media";
const put = async (folder: string) => {
  const path = `${T}/${folder}/${randomUUID()}.webm`;
  const { error } = await admin.storage.from(BUCKET).upload(path, Buffer.alloc(2000, 1), { contentType: "audio/webm" });
  if (error) throw error;
  return path;
};
const exists = async (path: string) => !(await admin.storage.from(BUCKET).info(path)).error;
const consent = (granted: boolean) => sql`insert into public.consents (tenant_id, person_id, kind, granted, granted_at) values (${T}, ${kid}, 'ai_processing', ${granted}, clock_timestamp())`;
const recording = async (source: string, daysOld: number, transcript = "Leo did well") => {
  const path = await put(`recordings/${session}`);
  const [r] = await sql<{ id: string }[]>`insert into public.class_recordings (tenant_id, session_id, source, storage_path, status, transcript, created_at)
    values (${T}, ${session}, ${source}, ${path}, 'ready', ${transcript}, now() - make_interval(days => ${daysOld})) returning id`;
  return { id: r!.id, path };
};
const clip = async (daysOld: number) => {
  const path = await put(`technique/${kid}`);
  const [r] = await sql<{ id: string }[]>`insert into public.technique_submissions (tenant_id, person_id, skill_id, video_path, status, feedback, created_at)
    values (${T}, ${kid}, ${skill}, ${path}, 'released', '{"summary":"Good"}', now() - make_interval(days => ${daysOld})) returning id`;
  return { id: r!.id, path };
};

beforeAll(async () => {
  T = (await createTenantWithOwner("Retention School")).tenantId;
  const [l] = await sql<{ id: string }[]>`insert into public.locations (tenant_id, name) values (${T}, 'R') returning id`;
  [{ id: session }] = await sql<{ id: string }[]>`insert into public.class_sessions (tenant_id, location_id, name, program_ids, starts_at, ends_at, occurrence_date) values (${T}, ${l!.id}, 'C', '{}', now(), now() + interval '1 hour', current_date) returning id` as unknown as [{ id: string }];
  [{ id: kid }] = await sql<{ id: string }[]>`insert into public.people (tenant_id, first_name, last_name, dob, type_flags, status) values (${T}, 'Kid', 'R', current_date - interval '9 years', '{student}', 'active') returning id` as unknown as [{ id: string }];
  [{ id: skill }] = await sql<{ id: string }[]>`insert into public.skills (tenant_id, name, category) values (${T}, 'Front kick', 'kick') returning id` as unknown as [{ id: string }];
  await consent(true);
});
afterAll(() => sql`delete from public.tenants where id = ${T}`);

describe("media retention", () => {
  it("deletes only what is past the school's schedule, from storage as well as the record", async () => {
    await sql`update public.tenants set settings = '{"privacy":{"audio_days":3,"video_days":30,"transcript_days":10}}' where id = ${T}`;
    const [oldAudio, newAudio, oldClip, newClip] = [await recording("voice", 5), await recording("voice", 1), await clip(40), await clip(10)];
    const r = await runJob("media_retention", { tenantId: T });
    expect(r).toMatchObject({ status: "ok", stats: { recordings: 1, clips: 1, files: 2, transcripts: 0 } });
    expect([await exists(oldAudio.path), await exists(newAudio.path), await exists(oldClip.path), await exists(newClip.path)]).toEqual([false, true, false, true]);
    // The instructor's feedback outlives the video.
    const [c] = await sql<{ video_path: string | null; feedback: { summary: string } }[]>`select video_path, feedback from public.technique_submissions where id = ${oldClip.id}`;
    expect(c).toEqual({ video_path: null, feedback: { summary: "Good" } });
    expect((await runJob("media_retention", { tenantId: T })).stats).toMatchObject({ recordings: 0, clips: 0 });
  });

  it("clears old transcripts and AI log text but keeps the cost record", async () => {
    const r = await recording("voice", 12);
    await sql`insert into public.ai_runs (tenant_id, task_id, tier, transport, status, input_hash, input, output, cost_cents, created_at) values (${T}, 'action_board', 'frontier', 'live', 'ok', 'h', '{"transcript":"Leo"}', '{}', 4, now() - interval '12 days')`;
    expect((await runJob("media_retention", { tenantId: T })).stats).toMatchObject({ transcripts: 1, ai_logs: 1 });
    expect((await sql<{ transcript: string | null }[]>`select transcript from public.class_recordings where id = ${r.id}`)[0]!.transcript).toBeNull();
    expect((await sql<{ input: unknown; cost: number }[]>`select input, cost_cents::float as cost from public.ai_runs where tenant_id = ${T}`)[0]).toEqual({ input: null, cost: 4 });
  });

  it("removes a child's clips as soon as consent is withdrawn", async () => {
    const c = await clip(0);
    await consent(false);
    expect(Number((await runJob("media_retention", { tenantId: T })).stats.clips)).toBeGreaterThanOrEqual(1);
    expect(await exists(c.path)).toBe(false);
  });

  it("a voice debrief never needs the class's consent (the whole-class rule is covered in the action-board e2e)", async () => {
    await sql`insert into public.bookings (tenant_id, session_id, person_id, status) values (${T}, ${session}, ${kid}, 'booked')`;
    const insert = (source: string) => sql`insert into public.class_recordings (tenant_id, session_id, source, storage_path) values (${T}, ${session}, ${source}, 'x')`;
    await expect(insert("voice")).resolves.toBeTruthy();
  });
});
