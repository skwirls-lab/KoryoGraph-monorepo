import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTenantWithOwner, sql } from "./harness";

// The charge itself is the only double here: everything around it (ledger, states, messages) is real.
const charge = vi.hoisted(() => vi.fn());
vi.mock("@/server/billing/charge", () => ({ chargeInvoiceWithCard: charge }));
vi.mock("@koryo/payments", async (original) => ({ ...(await original<object>()), stripeFromEnv: () => ({}) }));
const { runJob } = await import("@/server/jobs/runner");

const schools: { T: string; household: string; person: string; plan: string; card: string }[] = [];
const NOW = new Date("2027-03-01T15:00:00Z");
const DAY = (d: number) => new Date(`2027-03-${String(d).padStart(2, "0")}T15:00:00Z`);

async function school(name: string) {
  const { tenantId: T } = await createTenantWithOwner(name);
  await sql`update public.tenants set stripe_account_id = ${`acct_${T.slice(0, 8)}`}, stripe_onboarding_complete = true where id = ${T}`;
  await sql`update public.tenant_entitlements set ends_at = null where tenant_id = ${T}`;
  const [p] = await sql<{ id: string }[]>`insert into public.people (tenant_id, first_name, last_name, email, email_consent, type_flags, status) values (${T}, 'Pat', 'Payer', ${`pat-${T}@example.test`}, true, '{student}', 'active') returning id`;
  const [h] = await sql<{ id: string }[]>`insert into public.households (tenant_id, name, primary_payer_person_id) values (${T}, 'Payer family', ${p!.id}) returning id`;
  await sql`insert into public.household_members (tenant_id, household_id, person_id, relationship) values (${T}, ${h!.id}, ${p!.id}, 'student')`;
  const [pl] = await sql<{ id: string }[]>`insert into public.membership_plans (tenant_id, name, kind, interval, price_cents) values (${T}, 'Monthly', 'recurring', 'month', 15000) returning id`;
  const [pm] = await sql<{ id: string }[]>`insert into public.payment_methods (tenant_id, household_id, stripe_payment_method_id, kind, brand, last4, is_default) values (${T}, ${h!.id}, ${`pm_${T.slice(0, 8)}`}, 'card', 'visa', '4242', true) returning id`;
  const s = { T, household: h!.id, person: p!.id, plan: pl!.id, card: pm!.id };
  schools.push(s);
  return s;
}
const membership = async (s: (typeof schools)[number], autopay: boolean) => (await sql<{ id: string }[]>`insert into public.memberships (tenant_id, household_id, person_id, plan_id, status, starts_at, next_bill_at, billing_day, autopay, payment_method_id)
  values (${s.T}, ${s.household}, ${s.person}, ${s.plan}, 'active', '2027-02-01', '2027-03-01', 1, ${autopay}, ${autopay ? s.card : null}) returning id`)[0]!.id;
const invoice = async (m: string) => (await sql<{ id: string; status: string; dunning_state: { stage?: number; attempted?: boolean } }[]>`select id, status, dunning_state from public.invoices where membership_id = ${m}`)[0]!;
const messages = (id: string) => sql<{ template_key: string; channel: string }[]>`select template_key, channel from public.communications where related_id = ${id} order by created_at`;

let one: (typeof schools)[number], two: (typeof schools)[number];
beforeAll(async () => { one = await school("Resilient One"); two = await school("Resilient Two"); });
beforeEach(() => charge.mockReset());
afterAll(async () => { for (const s of schools) await sql`delete from public.tenants where id = ${s.T}`; });

describe("billing run recovers", () => {
  it("charges on the next run when a run died after invoicing, and only once", async () => {
    const m = await membership(one, true);
    charge.mockRejectedValueOnce(new Error("socket hang up"));
    // Simulate the crash: the invoice exists, nothing recorded a charge, and no failure was written.
    await runJob("billing_run", { tenantId: one.T, now: NOW });
    const inv = await invoice(m);
    await sql`update public.invoices set dunning_state = '{}' where id = ${inv.id}`;
    charge.mockImplementation(async () => {
      await sql`insert into public.payments (tenant_id, household_id, invoice_id, amount_cents, method, status) values (${one.T}, ${one.household}, ${inv.id}, 15000, 'card', 'pending')`;
      return { status: "pending" };
    });
    const again = await runJob("billing_run", { tenantId: one.T, now: NOW });
    expect(again.stats).toMatchObject({ invoices: 0, charges_attempted: 1, charges_succeeded: 1 });
    // Same idempotency key as the lost attempt, so Stripe would return the original charge if it had gone through.
    expect(charge.mock.calls.map((c) => (c[4] as { attemptKey: string }).attemptKey)).toEqual(["autopay", "autopay"]);
    const third = await runJob("billing_run", { tenantId: one.T, now: NOW });
    expect(third.stats.charges_attempted).toBe(0);
  });

  it("one school's failure doesn't stop the next school, and the run still reports it", async () => {
    const bad = await membership(one, false);
    const good = await membership(two, false);
    // A line that can't be billed: the plan's price is made impossible for this school only.
    await sql`alter table public.invoices add constraint tmp_block check (tenant_id <> ${sql.unsafe(`'${one.T}'`)}) not valid`;
    try {
      const r = await runJob("billing_run", { now: NOW });
      expect(r.status).toBe("error");
      expect(r.error).toContain(one.T);
    } finally {
      await sql`alter table public.invoices drop constraint tmp_block`;
    }
    expect((await sql`select 1 from public.invoices where membership_id = ${good}`).length).toBe(1);
    expect((await sql`select 1 from public.invoices where membership_id = ${bad}`).length).toBe(0);
  });
});

describe("dunning talks to families only when it has to", () => {
  it("retries first and says nothing when the retry works", async () => {
    const m = await membership(two, true);
    charge.mockResolvedValue({ status: "failed", error: "Your card was declined." });
    await runJob("billing_run", { tenantId: two.T, now: NOW });
    charge.mockResolvedValue({ status: "succeeded" });
    const r = await runJob("dunning", { tenantId: two.T, now: DAY(2) });
    expect(r.stats.recovered).toBe(1);
    expect(await messages((await invoice(m)).id)).toHaveLength(0);
    await sql`delete from public.invoices where membership_id = ${m}`;
    await sql`delete from public.memberships where id = ${m}`;
  });

  it("writes after a failed retry, one step per run even when several are overdue", async () => {
    const m = await membership(two, true);
    charge.mockResolvedValue({ status: "failed", error: "Your card was declined." });
    await runJob("billing_run", { tenantId: two.T, now: NOW });
    await runJob("dunning", { tenantId: two.T, now: DAY(20) }); // every step is overdue by now
    const inv = await invoice(m);
    expect(inv.dunning_state).toMatchObject({ stage: 1, attempted: true });
    expect((await messages(inv.id)).map((x) => x.template_key)).toEqual(["payment_failed_1"]);
    expect((await sql<{ status: string }[]>`select status from public.memberships where id = ${m}`)[0]!.status).toBe("past_due");
  });

  it("calls an unpaid invoice overdue, not a failed payment, when nothing was ever charged", async () => {
    const m = await membership(two, false);
    charge.mockResolvedValue({ status: "no_card", error: "No usable card on file." });
    await runJob("billing_run", { tenantId: two.T, now: NOW });
    const inv = await invoice(m);
    await sql`update public.invoices set status = 'past_due' where id = ${inv.id}`;
    await runJob("dunning", { tenantId: two.T, now: DAY(3) });
    expect((await messages(inv.id)).map((x) => x.template_key)).toEqual(["payment_overdue"]);
  });
});
