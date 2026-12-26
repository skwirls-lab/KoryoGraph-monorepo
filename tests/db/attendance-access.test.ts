import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asClaims, createTenantWithOwner, seededClaims, signIn, sql } from "./harness";

// One rule decides who may attend; the kiosk, booking and staff rosters all read it.
let T: string, program: string, other: string, location: string, household: string;
let owner: Record<string, unknown>;
const TOKEN = "kiosk-token-for-access-tests-0123456789abcdef";

interface Access { code: string; allowed: boolean }
const access = async (person: string, session: string, mode = "checkin") => (await sql<Access[]>`select code, allowed from app.attendance_access(${person}, ${session}, ${mode})`)[0] as Access;
const person = async (name: string, status = "active") => {
  const [p] = await sql<{ id: string }[]>`insert into public.people (tenant_id, first_name, last_name, type_flags, status, dob) values (${T}, ${name}, 'Access', '{student}', ${status}, '2015-01-01') returning id`;
  await sql`insert into public.household_members (tenant_id, household_id, person_id, relationship) values (${T}, ${household}, ${p!.id}, 'student')`;
  await sql`insert into public.enrollments (tenant_id, person_id, program_id) values (${T}, ${p!.id}, ${program})`;
  return p!.id;
};
const plan = async (kind: string, extra: { perWeek?: number; pack?: number; programs?: string[] } = {}) => {
  const [r] = await sql<{ id: string }[]>`insert into public.membership_plans (tenant_id, name, kind, interval, price_cents, class_pack_size, program_ids, attendance_rule)
    values (${T}, ${`${kind} ${Math.random()}`}, ${kind}, ${kind === "recurring" ? "month" : null}, 10000, ${extra.pack ?? null}, ${extra.programs ?? []},
      ${sql.json(extra.perWeek ? { unlimited: false, classes_per_week: extra.perWeek } : { unlimited: true })}) returning id`;
  return r!.id;
};
const member = async (personId: string, planId: string, status = "active", pack: number | null = null) => {
  const [m] = await sql<{ id: string }[]>`insert into public.memberships (tenant_id, household_id, person_id, plan_id, status, starts_at, class_pack_remaining)
    values (${T}, ${household}, ${personId}, ${planId}, ${status}, current_date - 30, ${pack}) returning id`;
  return m!.id;
};
let n = 0;
/** Sessions in one local week, some weeks ahead, so the weekly count is predictable. */
const session = async (dayOfWeek: number, opts: { program?: string; today?: boolean } = {}) => {
  n += 1;
  const [s] = await sql<{ id: string }[]>`insert into public.class_sessions (tenant_id, location_id, name, program_ids, starts_at, ends_at, occurrence_date, bookable, capacity)
    select ${T}, ${location}, ${`S${n}`}, ${[opts.program ?? program]}, t, t + interval '45 minutes', t::date, true, 10
      from (select case when ${opts.today ?? false} then now() + make_interval(mins => ${n}) else date_trunc('week', now()) + interval '14 days 17 hours' + make_interval(days => ${dayOfWeek}, mins => ${n}) end as t) x returning id`;
  return s!.id;
};
const checkIn = (p: string, s: string) => sql`insert into public.attendance (tenant_id, session_id, person_id, source) values (${T}, ${s}, ${p}, 'mat') on conflict (session_id, person_id) do nothing`;
const remaining = async (m: string) => (await sql<{ r: number }[]>`select class_pack_remaining as r from public.memberships where id = ${m}`)[0]!.r;

beforeAll(async () => {
  const t = await createTenantWithOwner("Access School");
  T = t.tenantId;
  owner = (await signIn(t.ownerEmail)).claims;
  location = (await sql<{ id: string }[]>`insert into public.locations (tenant_id, name, is_default) select ${T}, 'Main', true where not exists (select 1 from public.locations where tenant_id = ${T}) returning id`)[0]?.id
    ?? (await sql<{ id: string }[]>`select id from public.locations where tenant_id = ${T} limit 1`)[0]!.id;
  program = (await sql<{ id: string }[]>`select id from public.programs where tenant_id = ${T} limit 1`)[0]!.id;
  other = (await sql<{ id: string }[]>`insert into public.programs (tenant_id, name, slug) values (${T}, 'Hapkido', 'hapkido') returning id`)[0]!.id;
  household = (await sql<{ id: string }[]>`insert into public.households (tenant_id, name) values (${T}, 'Access family') returning id`)[0]!.id;
  await sql`insert into public.kiosk_devices (tenant_id, location_id, name, token_hash) values (${T}, ${location}, 'Test', encode(extensions.digest(${TOKEN}, 'sha256'), 'hex'))`;
  await sql`insert into public.kiosk_pins (tenant_id, household_id, pin_hash) values (${T}, ${household}, extensions.crypt('1234', extensions.gen_salt('bf', 4)))`;
});
afterAll(() => sql`delete from public.tenants where id = ${T}`);

describe("attendance access rule", () => {
  it("doesn't police schools that have no plans yet", async () => {
    expect(await access(await person("Early"), await session(0))).toEqual({ code: "ok", allowed: true });
  });

  it("explains each membership state", async () => {
    const s = await session(1);
    const monthly = await plan("recurring");
    const hapkidoOnly = await plan("recurring", { programs: [other] });
    const cases: [string, string][] = [["active", "ok"], ["past_due", "past_due"], ["suspended", "suspended"], ["on_hold", "on_hold"], ["expired", "expired"]];
    for (const [status, code] of cases) {
      const p = await person(status);
      await member(p, monthly, status);
      expect((await access(p, s)).code, status).toBe(code);
    }
    const nobody = await person("None");
    expect(await access(nobody, s)).toEqual({ code: "no_membership", allowed: false });
    expect(await access(await person("Trial", "trial"), s)).toEqual({ code: "trial", allowed: true });
    const wrong = await person("Wrong");
    await member(wrong, hapkidoOnly);
    expect((await access(wrong, s)).code).toBe("program_not_included");
    // Any one membership that covers the class is enough.
    await member(wrong, monthly);
    expect((await access(wrong, s)).code).toBe("ok");
  });

  it("applies the weekly limit per calendar week, counting future bookings when booking", async () => {
    const p = await person("Twice");
    await member(p, await plan("recurring", { perWeek: 2 }));
    const [a, b, c] = [await session(0), await session(1), await session(2)];
    await checkIn(p, a!);
    expect((await access(p, b!)).code).toBe("ok");
    await sql`insert into public.bookings (tenant_id, session_id, person_id, status) values (${T}, ${b!}, ${p}, 'booked')`;
    expect((await access(p, c!)).code).toBe("ok");
    expect((await access(p, c!, "book")).code).toBe("weekly_limit");
    await checkIn(p, b!);
    expect(await access(p, c!)).toEqual({ code: "weekly_limit", allowed: false });
    // Staff can still check them in; the row says why it needs a look.
    await checkIn(p, c!);
    const [row] = await sql<{ access_code: string }[]>`select access_code from public.attendance where person_id = ${p} and session_id = ${c!}`;
    expect(row!.access_code).toBe("weekly_limit");
  });

  it("counts class packs down once per class, back up on undo, and prompts a renewal at two left", async () => {
    const p = await person("Pack");
    const m = await member(p, await plan("class_pack", { pack: 10 }), "active", 3);
    const [a, b, c, d] = [await session(3), await session(4), await session(5), await session(6)];
    await checkIn(p, a!);
    await checkIn(p, a!); // a repeat tap must not spend a second class
    expect(await remaining(m)).toBe(2);
    expect((await sql`select 1 from public.tasks where person_id = ${p} and title like 'Offer%class pack'`).length).toBe(1);
    await sql`delete from public.attendance where person_id = ${p} and session_id = ${a!}`;
    expect(await remaining(m)).toBe(3);
    for (const s of [a, b, c]) await checkIn(p, s!);
    expect(await remaining(m)).toBe(0);
    expect(await access(p, d!)).toEqual({ code: "pack_empty", allowed: false });
  });
});

describe("kiosk and online booking follow the rule", () => {
  const kiosk = (p: string, s: string) => asClaims({ role: "anon" }, (tx) => tx<{ n: number }[]>`select public.kiosk_check_in(${TOKEN}, ${household}, '1234', ${tx.json([{ person_id: p, session_id: s }])}) as n`);

  it("lets a suspended student in with a flag by default, and stops them when the school blocks", async () => {
    const p = await person("Kiosk");
    await member(p, await plan("recurring"), "suspended");
    const [a, b] = [await session(0, { today: true }), await session(0, { today: true })];
    expect((await kiosk(p, a!))[0]!.n).toBe(1);
    expect((await sql<{ c: string }[]>`select access_code as c from public.attendance where person_id = ${p} and session_id = ${a!}`)[0]!.c).toBe("suspended");
    await sql`update public.tenants set settings = jsonb_set(coalesce(settings, '{}'), '{attendance}', '{"enforce":"block"}') where id = ${T}`;
    await expect(kiosk(p, b!)).rejects.toThrow(/see the front desk/);
    const rows = await asClaims({ role: "anon" }, (tx) => tx<{ access_code: string | null; blocked: boolean }[]>`select access_code, blocked from public.kiosk_sessions(${TOKEN}, ${[p]})`);
    expect(rows.length).toBeGreaterThan(0);
    // The lobby tablet never reveals the reason.
    expect(rows.every((r) => r.blocked && r.access_code === "see_desk")).toBe(true);
    await sql`update public.tenants set settings = settings - 'attendance' where id = ${T}`;
  });

  it("refuses former members at the kiosk", async () => {
    const p = await person("Former", "cancelled");
    await expect(kiosk(p, await session(0, { today: true }))).rejects.toThrow(/not in this family/);
  });

  it("holds families to their plan online but never staff", async () => {
    const p = await person("Online");
    await member(p, await plan("class_pack", { pack: 5 }), "active", 0);
    const s = await session(2);
    const staff = await asClaims(owner, (tx) => tx<{ status: string }[]>`select status from public.book_session(${s}, ${p})`);
    expect(staff[0]!.status).toBe("booked");

    const parent = await seededClaims("parent@ridgelinetkd.demo");
    const [kid] = await sql<{ id: string; tenant_id: string; household_id: string }[]>`select p.id, p.tenant_id, hm.household_id from public.people p join public.household_members hm on hm.person_id = p.id where p.first_name = 'Maya' and p.last_name = 'Cooper' limit 1`;
    await sql.begin(async (tx) => {
      await tx`delete from public.memberships where person_id = ${kid!.id}`;
      const [pl] = await tx<{ id: string }[]>`select id from public.membership_plans where tenant_id = ${kid!.tenant_id} and kind = 'recurring' limit 1`;
      await tx`insert into public.memberships (tenant_id, household_id, person_id, plan_id, status, starts_at) values (${kid!.tenant_id}, ${kid!.household_id}, ${kid!.id}, ${pl!.id}, 'suspended', current_date - 10)`;
      const [sess] = await tx<{ id: string }[]>`insert into public.class_sessions (tenant_id, location_id, name, program_ids, starts_at, ends_at, occurrence_date, bookable)
        select ${kid!.tenant_id}, l.id, 'Rule check', '{}', now() + interval '3 days', now() + interval '3 days 1 hour', current_date + 3, true from public.locations l where l.tenant_id = ${kid!.tenant_id} limit 1 returning id`;
      await tx`select set_config('request.jwt.claims', ${JSON.stringify(parent)}, true)`;
      await tx`set local role authenticated`;
      await expect(tx`select * from public.book_session(${sess!.id}, ${kid!.id})`).rejects.toThrow(/access:suspended/);
      throw new Error("rollback");
    }).catch((e: Error) => { if (e.message !== "rollback" && !/aborted/.test(e.message)) throw e; });
  });
});
