import { afterAll, describe, expect, it } from "vitest";
import { sid } from "../../scripts/lib/ids";
import { asClaims, seededClaims, sql } from "./harness";

const R = sid("tenant:ridgeline");
const MAYA = sid("person:ridgeline:maya-cooper");
const loc = sid("location:ridgeline:main");

afterAll(async () => {
  await sql`delete from class_templates where tenant_id = ${R} and name = 'Roster test'`;
  await sql.end();
});
type Hit = Record<string, unknown> & { id: string };

describe("search", () => {
  it("finds people by any part of their name, for this school only", async () => {
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    const harbor = await seededClaims("owner@harborbjj.demo");
    const find = (c: Record<string, unknown>, q: string) => asClaims(c, (tx) => tx<Hit[]>`select * from public.search_desk(${q}, 8)`);
    for (const q of ["maya", "coop", "Maya Cooper"]) expect((await find(owner, q)).map((h) => h.id), q).toContain(MAYA);
    expect((await find(harbor, "Maya Cooper")).map((h) => h.id)).not.toContain(MAYA);
    expect(await find(owner, "100% _")).toEqual([]);
  });
  it("shows a family nothing: search and Today are for staff", async () => {
    const parent = await seededClaims("parent@ridgelinetkd.demo");
    const r = await asClaims(parent, (tx) => tx<Hit[]>`select * from public.search_desk('a', 50)`).catch((e: { code: string }) => e.code);
    if (Array.isArray(r)) {
      const [mine] = await sql<{ ids: string[] }[]>`select array_agg(m2.person_id::text) || array_agg(m2.household_id::text) as ids from household_members m join household_members m2 on m2.household_id = m.household_id where m.person_id = ${MAYA}`;
      for (const h of r) expect(mine!.ids).toContain(h.id);
    } else expect(r).toBe("42501");
  });
});

describe("photos", () => {
  it("a child's photo needs recorded consent and must live in that child's own folder", async () => {
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    const set = (path: string) => asClaims(owner, (tx) => tx`select public.set_person_photo(${MAYA}, ${path})`);
    const mine = `${R}/photos/${MAYA}/a.jpg`;
    await sql`delete from consents where person_id = ${MAYA} and kind = 'photo'`;
    await expect(set(mine)).rejects.toThrow(/parent needs to allow/);
    await sql`insert into consents (tenant_id, person_id, kind, granted, method) values (${R}, ${MAYA}, 'photo', true, 'paper')`;
    await expect(set(`${R}/photos/${sid("person:ridgeline:leo-cooper")}/a.jpg`)).rejects.toThrow();
    await set(mine);
    expect((await sql`select photo_path from people where id = ${MAYA}`)[0]?.photo_path).toBe(mine);
    await sql`update people set photo_path = null where id = ${MAYA}`;
    await sql`delete from consents where person_id = ${MAYA} and kind = 'photo'`;
  });
});

describe("who usually comes, and how fast they're going", () => {
  it("lists regulars of the same weekly class and counts recent classes for the forecast", async () => {
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    const enrolled = () => sql<{ program_id: string; id: string }[]>`select id, program_id from enrollments where person_id = ${MAYA} and status = 'active' limit 1`;
    let [prog] = await enrolled();
    let made: string | null = null;
    if (!prog) {
      made = (await sql<{ id: string }[]>`insert into programs (tenant_id, name, slug) values (${R}, 'Roster test program', 'roster-test') returning id`)[0]!.id;
      await sql`insert into enrollments (tenant_id, person_id, program_id, status, started_at) values (${R}, ${MAYA}, ${made}, 'active', current_date - 200)`;
      [prog] = await enrolled();
    }
    const [t] = await sql<{ id: string }[]>`insert into class_templates (tenant_id, location_id, name, rrule, start_date, start_time, program_ids) values (${R}, ${loc}, 'Roster test', 'FREQ=WEEKLY;BYDAY=MO', '2020-01-06', '17:00', ${[prog!.program_id]}) returning id`;
    const session = async (days: number) => (await sql<{ id: string }[]>`insert into class_sessions (tenant_id, location_id, template_id, name, program_ids, starts_at, ends_at, occurrence_date) values (${R}, ${loc}, ${t!.id}, 'Roster test', ${[prog!.program_id]}, now() + make_interval(days => ${days}), now() + make_interval(days => ${days}, hours => 1), current_date + ${days}::int) returning id`)[0]!.id;
    const pace = async () => (await asClaims(owner, (tx) => tx<{ enrollment_id: string; recent_classes: number }[]>`select * from public.progress_pace(${[MAYA]}::uuid[])`)).find((r) => r.enrollment_id === prog!.id)?.recent_classes ?? 0;
    const before = await pace();
    const [old, last, next] = [await session(-60), await session(-7), await session(1)];
    for (const s of [old, last]) await sql`insert into attendance (tenant_id, session_id, person_id, source, checked_in_at) select ${R}, ${s}, ${MAYA}, 'mat', starts_at from class_sessions where id = ${s}`;
    expect(await asClaims(owner, (tx) => tx`select * from public.session_regulars(${next})`)).toEqual([{ person_id: MAYA, times: 1 }]);
    expect(await pace()).toBe(before + 1); // the one 60 days ago is outside the window
    // A parent sees their own child's pace and nobody else's.
    const parent = await seededClaims("parent@ridgelinetkd.demo");
    const seen = await asClaims(parent, (tx) => tx`select * from public.progress_pace(${[MAYA, sid("person:ridgeline:riley-adams")]}::uuid[])`);
    expect(seen).toHaveLength(1);
    await sql`delete from attendance where session_id = any(${[old, last]})`;
    await sql`delete from class_sessions where id = any(${[old, last, next]})`;
    if (made) {
      await sql`delete from enrollments where program_id = ${made}`;
      await sql`delete from class_templates where name = 'Roster test' and tenant_id = ${R}`;
      await sql`delete from programs where id = ${made}`;
    }
  });
});

describe("Today", () => {
  it("counts what needs doing for staff and refuses families", async () => {
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    const [r] = await asClaims(owner, (tx) => tx<{ t: Record<string, unknown> }[]>`select public.desk_today() as t`);
    expect(r?.t).toEqual(expect.objectContaining({ approvals: expect.anything() }));
    const parent = await seededClaims("parent@ridgelinetkd.demo");
    const refused = await asClaims(parent, (tx) => tx<{ t: unknown }[]>`select public.desk_today() as t`).then((x) => x[0]?.t, (e: { code: string }) => e.code);
    expect([{}, null, "42501"]).toContainEqual(refused);
  });
});
