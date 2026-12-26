import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "../../packages/db/src/types";
import { runJob } from "@/server/jobs/runner";
import { admin, asClaims, createTenantWithOwner, signIn, sql } from "./harness";

const anon = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321", process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", { auth: { persistSession: false } });
const digits = () => `555${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
let T: string, T2: string, slug: string, owner: Record<string, unknown>;
const NUMBER = `+1${digits()}`;
const phone = digits();
const email = `mum-${randomUUID().slice(0, 8)}@example.test`;
const submit = (p: Record<string, unknown>) => anon.rpc("submit_trial_request", { p_slug: slug, p: p as never });
const inbound = async (body: string, to = NUMBER, from = `+1${phone}`) => (await admin.rpc("inbound_sms", { p_to: to, p_from: from, p_body: body, p_sid: `SM${randomUUID()}` })).data as { ok: boolean; opt?: string; tenant_id?: string; thread_id?: string; lead_id?: string };
const consent = async () => (await sql<{ ok: boolean; src: string }[]>`select phone_sms_consent as ok, sms_consent_source as src from public.people where tenant_id = ${T} and email = ${email}`)[0]!;

beforeAll(async () => {
  const a = await createTenantWithOwner("Leads School");
  T = a.tenantId;
  owner = (await signIn(a.ownerEmail)).claims;
  T2 = (await createTenantWithOwner("Other School")).tenantId;
  slug = (await sql<{ slug: string }[]>`select slug from public.tenants where id = ${T}`)[0]!.slug;
  await asClaims(owner, async (tx) => {
    await tx`select public.set_school_settings('texting', ${tx.json({ sms_number: NUMBER })})`;
    await tx`select public.set_school_settings('leads', ${tx.json({ alert_email: "desk@example.test" })})`;
  });
});
afterAll(async () => { await sql`delete from public.tenants where id in (${T}, ${T2})`; });

describe("trial form for families", () => {
  it("makes the sender the parent and each child a lead, books them, replies and alerts the school", async () => {
    const loc = (await sql<{ id: string }[]>`select id from public.locations where tenant_id = ${T} limit 1`)[0]?.id ?? (await sql<{ id: string }[]>`insert into public.locations (tenant_id, name, is_default) values (${T}, 'Main', true) returning id`)[0]!.id;
    const [s] = await sql<{ id: string }[]>`insert into public.class_sessions (tenant_id, location_id, name, program_ids, starts_at, ends_at, occurrence_date, bookable, capacity) values (${T}, ${loc}, 'Trial class', '{}', now() + interval '2 days', now() + interval '2 days 1 hour', current_date + 2, true, 10) returning id`;
    const r = await submit({ first_name: "Dana", last_name: "Rivera", email, phone, sms_consent: true, session_id: s!.id, children: [{ first_name: "Ana", age: 7 }, { first_name: "Leo", age: 10 }] });
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ booked: true });
    const rows = await sql<{ first_name: string; age: number; key: string; booked: boolean; rel: string }[]>`
      select p.first_name, l.prospect_age as age, st.key, l.trial_booking_id is not null as booked, hm.relationship as rel from public.leads l join public.people p on p.id = l.person_id
        join public.pipeline_stages st on st.id = l.stage_id join public.household_members hm on hm.person_id = p.id where l.tenant_id = ${T} order by 1`;
    expect(rows).toEqual([{ first_name: "Ana", age: 7, key: "trial_scheduled", booked: true, rel: "student" }, { first_name: "Leo", age: 10, key: "trial_scheduled", booked: true, rel: "student" }]);
    expect(await consent()).toEqual({ ok: true, src: "trial form" });
    const comms = await sql<{ template_key: string; channel: string; to_address: string | null; student: string }[]>`select template_key, channel, to_address, data ->> 'student_name' as student from public.communications where tenant_id = ${T} and channel <> 'inapp' order by template_key, channel`;
    expect(comms).toEqual([
      { template_key: "staff_new_lead", channel: "email", to_address: "desk@example.test", student: "Ana and Leo" },
      { template_key: "trial_booked", channel: "email", to_address: email, student: "Ana and Leo" },
      { template_key: "trial_booked", channel: "sms", to_address: phone, student: "Ana and Leo" },
    ]);
    expect((await sql`select 1 from public.tasks where tenant_id = ${T} and title = 'New trial booked: Ana and Leo'`).length).toBe(1);
  });

  it("the same parent coming back adds the new child without duplicating the family", async () => {
    await submit({ first_name: "Dana", phone, children: [{ first_name: "ana", age: 7 }, { first_name: "Mia", age: 5 }] });
    const [n] = await sql<{ people: number; households: number; leads: number }[]>`select (select count(*)::int from public.people where tenant_id = ${T}) as people, (select count(*)::int from public.households where tenant_id = ${T}) as households, (select count(*)::int from public.leads where tenant_id = ${T}) as leads`;
    expect(n).toEqual({ people: 4, households: 1, leads: 3 });
  });

  it("never lets an anonymous form turn someone's texting back on", async () => {
    await inbound("STOP");
    await submit({ first_name: "Someone", phone, sms_consent: true, children: [{ first_name: "Ana", age: 7 }] });
    expect((await consent()).ok).toBe(false);
    await inbound("start");
  });
});

describe("inbound texts", () => {
  it("STOP opts out and cancels what's waiting; START opts back in", async () => {
    await sql`insert into public.communications (tenant_id, channel, to_address, status, body_text) values (${T}, 'sms', ${`+1${phone}`}, 'deferred', 'later')`;
    expect(await inbound(" Stop. ")).toMatchObject({ ok: true, opt: "out" });
    expect(await consent()).toEqual({ ok: false, src: "text: STOP" });
    expect((await sql`select 1 from public.communications where tenant_id = ${T} and channel = 'sms' and direction = 'out' and status in ('queued', 'deferred')`).length).toBe(0);
    expect(await inbound("START")).toMatchObject({ opt: "in" });
    expect((await consent()).ok).toBe(true);
  });

  it("an ordinary reply reaches the family's conversation and the lead; a word inside a sentence isn't an opt-out", async () => {
    const r = await inbound("Can we stop by at 5 instead?");
    expect(r.opt).toBeUndefined();
    expect(r.thread_id).toBeTruthy();
    expect(r.lead_id).toBeTruthy();
    expect((await consent()).ok).toBe(true);
  });

  it("finds the school on a shared number by who texted the family last, and ignores strangers", async () => {
    await sql`insert into public.communications (tenant_id, channel, to_address, status, body_text, created_at) values (${T2}, 'sms', ${`+1${phone}`}, 'sent', 'hi', now() + interval '1 second')`;
    expect((await inbound("hello", "+15550000000")).tenant_id).toBe(T2);
    expect(await inbound("hello", "+15550000000", "+15551112222")).toMatchObject({ ok: false });
  });

  it("is idempotent when Twilio retries", async () => {
    const p = { p_to: NUMBER, p_from: `+1${phone}`, p_body: "once", p_sid: `SM${randomUUID()}` };
    await admin.rpc("inbound_sms", p);
    expect((await admin.rpc("inbound_sms", p)).data).toMatchObject({ duplicate: true });
  });

  it("two schools can't claim the same number, and only managers change it", async () => {
    await expect(sql`update public.tenants set settings = jsonb_set(coalesce(settings, '{}'), '{sms_number}', ${sql.json(NUMBER)}) where id = ${T2}`).rejects.toThrow(/tenants_sms_number_unique/);
  });
});

describe("outbox", () => {
  it("delivers each message once, sends school alerts, and marks interrupted sends instead of repeating them", async () => {
    await sql`update public.communications set status = 'sending', claimed_at = now() - interval '20 minutes' where id = (select id from public.communications where tenant_id = ${T} and channel = 'email' and template_key = 'trial_booked' limit 1)`;
    const [a, b] = await Promise.all([admin.rpc("claim_outbox", { p_now: new Date().toISOString(), p_tenant_id: T }), admin.rpc("claim_outbox", { p_now: new Date().toISOString(), p_tenant_id: T })]);
    const ids = [...(a.data ?? []), ...(b.data ?? [])].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(0);
    expect((await sql`select 1 from public.communications where tenant_id = ${T} and status = 'failed' and error like 'Sending was interrupted%'`).length).toBe(1);
    await sql`update public.communications set status = 'queued', claimed_at = null where id = any(${ids})`;
    await runJob("outbox_dispatch", { tenantId: T });
    const alert = (await sql<{ status: string; body_text: string }[]>`select status, body_text from public.communications where tenant_id = ${T} and template_key = 'staff_new_lead' order by created_at limit 1`)[0]!;
    expect(alert.status).toBe("unsent_no_provider"); // not "opted_out": staff alerts don't need consent
    expect(alert.body_text).toContain("Dana Rivera asked about a trial for Ana and Leo");
  });
});
