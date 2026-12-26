import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sid } from "../../scripts/lib/ids";
import { JOBS } from "@/server/jobs/registry";
import { admin, asClaims, seededClaims, sql } from "./harness";

const R = sid("tenant:ridgeline");
const NUMBER = "+15550199001";
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined } as never;
const run = (name: string) => JOBS[name]!({ db: admin, now: new Date(), tenantId: R, params: {}, log: silent } as never);
const text = async (from: string, body: string) => {
  const { data } = await admin.rpc("inbound_sms", { p_to: NUMBER, p_from: from, p_body: body, p_sid: `SM${crypto.randomUUID()}` });
  return data as { thread_id: string; lead_id: string; person_id: string };
};
let oldSettings: unknown;
let n = 0;
/** A lead someone typed in by hand: a name and a phone, no family. */
const newLead = async () => {
  const phone = `+1555018${String(1000 + ((Date.now() + n++) % 9000))}`;
  const { data: p } = await admin.from("people").insert({ tenant_id: R, first_name: "Holly", last_name: `Lead ${phone}`, phone, type_flags: ["lead"], status: "lead" }).select("id").single();
  const [stage] = await sql<{ id: string }[]>`select id from pipeline_stages where tenant_id = ${R} and key = 'new'`;
  const { data: l } = await admin.from("leads").insert({ tenant_id: R, person_id: p!.id, stage_id: stage!.id, source: "walk_in", prospect_age: 7 }).select("id").single();
  return { phone, personId: p!.id, leadId: l!.id };
};
const itemFor = async (thread: string) => (await sql<{ id: string; status: string; payload: { body: string; session_id: string | null; handoff: string | null }; preview: string | null }[]>`select id, status, payload, preview from approval_items where kind = 'lead_reply' and entity_id = ${thread} order by created_at desc limit 1`)[0];
const approve = async (id: string) => {
  const owner = await seededClaims("owner@ridgelinetkd.demo");
  await asClaims(owner, (tx) => tx`select public.decide_approval(${id}, 'approved')`);
  return asClaims(owner, async (tx) => (await tx<{ r: { summary: string; via: string; booking_id: string | null } }[]>`select public.send_lead_reply(${id}) as r`)[0]!.r);
};

let sessionId: string;

beforeAll(async () => {
  process.env.AI_TRANSPORT = "fixture";
  const [t] = await sql<{ settings: unknown }[]>`select settings from tenants where id = ${R}`;
  oldSettings = t?.settings;
  await sql`update tenants set settings = coalesce(settings, '{}') || ${sql.json({ sms_number: NUMBER })} where id = ${R}`;
  sessionId = (await sql<{ id: string }[]>`insert into class_sessions (tenant_id, location_id, name, program_ids, starts_at, ends_at, occurrence_date, bookable) values (${R}, (select id from locations where tenant_id = ${R} order by is_default desc limit 1), 'Lead reply class', '{}', now() + interval '3 days', now() + interval '3 days 1 hour', current_date + 3, true) returning id`)[0]!.id;
});
afterAll(async () => {
  // Leave nothing behind: the demo seed gives every lead in the school a pipeline of its own.
  const people = (await sql<{ id: string }[]>`select id from people where tenant_id = ${R} and last_name like 'Lead +1555018%'`).map((x) => x.id);
  const homes = (await sql<{ id: string }[]>`select household_id as id from household_members where person_id = any(${people})`).map((x) => x.id);
  await sql`delete from approval_items where kind = 'lead_reply' and person_id = any(${people})`;
  await sql`delete from tasks where person_id = any(${people})`;
  await sql`delete from communications where person_id = any(${people})`;
  await sql`delete from bookings where person_id = any(${people})`;
  await sql`delete from leads where person_id = any(${people})`;
  await sql`delete from message_threads where household_id = any(${homes})`;
  await sql`delete from households where id = any(${homes})`;
  await sql`delete from people where id = any(${people})`;
  await sql`delete from class_sessions where id = ${sessionId}`;
  await sql`update tenants set settings = ${sql.json(oldSettings as never)} where id = ${R}`;
  await sql.end();
});

describe("front desk agent", () => {
  it("answers a lead's text once, waits for approval, then replies by text", async () => {
    const lead = await newLead();
    const m = await text(lead.phone, "Hi, my daughter is 7 and a bit shy. What should she wear to a first class?");
    expect(m).toMatchObject({ lead_id: lead.leadId, person_id: lead.personId });
    expect(m.thread_id).toBeTruthy();
    await run("lead_replies");
    await run("lead_replies");
    const rows = await sql`select id from approval_items where kind = 'lead_reply' and entity_id = ${m.thread_id}`;
    expect(rows).toHaveLength(1);
    const item = (await itemFor(m.thread_id))!;
    expect(item).toMatchObject({ status: "pending", payload: { handoff: null, session_id: null } });
    expect(await sql`select 1 from communications where person_id = ${lead.personId} and direction = 'out'`).toHaveLength(0);
    expect(await approve(item.id)).toMatchObject({ summary: "Reply sent", via: "sms" });
    const [out] = await sql<{ body_text: string; to_address: string; status: string }[]>`select body_text, to_address, status from communications where person_id = ${lead.personId} and direction = 'out' and channel = 'sms'`;
    expect(out).toMatchObject({ body_text: item.payload.body, to_address: lead.phone, status: "queued" });
    // Sending twice is refused.
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    await expect(asClaims(owner, (tx) => tx`select public.send_lead_reply(${item.id})`)).rejects.toMatchObject({ code: "42501" });
  });

  it("books the class they picked into the real schedule, only on approval", async () => {
    const lead = await newLead();
    const m = await text(lead.phone, "The first one works for us");
    await run("lead_replies");
    const item = (await itemFor(m.thread_id))!;
    expect(item.payload.session_id).toBeTruthy();
    expect(await sql`select 1 from bookings where person_id = ${lead.personId}`).toHaveLength(0);
    expect(await approve(item.id)).toMatchObject({ summary: "Trial booked and reply sent" });
    const [b] = await sql<{ session_id: string; status: string }[]>`select session_id, status from bookings where person_id = ${lead.personId}`;
    expect(b).toEqual({ session_id: item.payload.session_id, status: "booked" });
    const [l] = await sql<{ key: string }[]>`select s.key from leads l join pipeline_stages s on s.id = l.stage_id where l.id = ${lead.leadId}`;
    expect(l?.key).toBe("trial_scheduled");
  });

  it("hands over a price that isn't in the school's documents, with a task for staff", async () => {
    const lead = await newLead();
    const m = await text(lead.phone, "How much is it per month?");
    await run("lead_replies");
    const item = (await itemFor(m.thread_id))!;
    expect(item.preview).toMatch(/^Needs you: The draft quoted \$99/);
    expect(item.payload.body).not.toContain("$99");
    expect(await sql`select 1 from tasks where lead_id = ${lead.leadId}`).toHaveLength(1);
  });

  it("won't send over a newer message, and STOP withdraws the draft", async () => {
    const lead = await newLead();
    const m = await text(lead.phone, "How much is it per month?");
    await run("lead_replies");
    const item = (await itemFor(m.thread_id))!;
    await text(lead.phone, "Actually never mind that");
    await expect(approve(item.id)).rejects.toThrow(/newer messages/);
    const other = await newLead();
    const o = await text(other.phone, "How much is it per month?");
    await run("lead_replies");
    await text(other.phone, "STOP");
    expect((await itemFor(o.thread_id))?.status).toBe("expired");
  });

  it("stays out of conversations with families who already train here", async () => {
    const lead = await newLead();
    const m = await text(lead.phone, "How much is it per month?");
    const [hh] = await sql<{ id: string }[]>`select household_id as id from message_threads where id = ${m.thread_id}`;
    const [sib] = await sql<{ id: string }[]>`insert into people (tenant_id, first_name, last_name, type_flags, status) values (${R}, 'Sib', ${`Lead ${lead.phone}`}, '{student}', 'active') returning id`;
    await sql`insert into household_members (tenant_id, household_id, person_id, relationship) values (${R}, ${hh!.id}, ${sib!.id}, 'student')`;
    await run("lead_replies");
    expect(await itemFor(m.thread_id)).toBeUndefined();
  });

  it("the service can send what a school set to automatic, but only once it is marked approved", async () => {
    const lead = await newLead();
    const m = await text(lead.phone, "The first one works for us");
    await run("lead_replies");
    const item = (await itemFor(m.thread_id))!;
    expect((await admin.rpc("send_lead_reply", { p_id: item.id })).error?.code).toBe("42501");
    await sql`update approval_items set status = 'approved', decided_at = now() where id = ${item.id}`;
    expect((await admin.rpc("send_lead_reply", { p_id: item.id })).data).toMatchObject({ summary: "Trial booked and reply sent", via: "sms" });
    expect((await admin.rpc("send_lead_reply", { p_id: item.id })).error?.code).toBe("42501");
  });

  it("sends a staff reply to a text as a text, and to an app message in the app", async () => {
    const lead = await newLead();
    const m = await text(lead.phone, "Are you open Monday?");
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    const reply = (thread: string) => asClaims(owner, async (tx) => (await tx<{ via: string }[]>`select public.reply_in_thread(${thread}, 'Yes, from 3pm') as via`)[0]!.via);
    expect(await reply(m.thread_id)).toBe("sms");
    const [hh] = await sql<{ id: string }[]>`select household_id as id from message_threads where id = ${m.thread_id}`;
    const [th] = await sql<{ id: string }[]>`insert into message_threads (tenant_id, household_id, subject) values (${R}, ${hh!.id}, 'App message') returning id`;
    await sql`insert into thread_messages (tenant_id, thread_id, sender_person_id, from_staff, body) values (${R}, ${th!.id}, ${lead.personId}, false, 'hello')`;
    expect(await reply(th!.id)).toBe("app");
    const harbor = await seededClaims("owner@harborbjj.demo");
    await expect(asClaims(harbor, (tx) => tx`select public.reply_in_thread(${m.thread_id}, 'hi')`)).rejects.toMatchObject({ code: "P0002" });
  });

  it("answers someone who texted first even without a consent form, but never after STOP", async () => {
    const lead = await newLead();
    const m = await text(lead.phone, "Are you open Monday?");
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    await asClaims(owner, (tx) => tx`select public.reply_in_thread(${m.thread_id}, 'Yes, from 3pm')`);
    await run("outbox_dispatch");
    const last = async () => (await sql<{ status: string }[]>`select status from communications where person_id = ${lead.personId} and direction = 'out' order by created_at desc limit 1`)[0]?.status;
    expect(["unsent_no_provider", "deferred"]).toContain(await last());
    await text(lead.phone, "STOP");
    await asClaims(owner, (tx) => tx`select public.reply_in_thread(${m.thread_id}, 'One more thing')`);
    await run("outbox_dispatch");
    expect(await last()).toBe("opted_out");
  });
});
