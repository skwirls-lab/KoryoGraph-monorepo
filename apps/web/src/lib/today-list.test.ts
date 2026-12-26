import { describe, expect, it } from "vitest";
import { sinceWords, todayList } from "./today-list";

const now = new Date("2026-12-26T15:00:00Z");
const money = (c: number) => `$${c / 100}`;

describe("todayList", () => {
  it("is empty when nothing needs a person", () => {
    expect(todayList({ new_leads: { n: 0, oldest: null, names: null, first: null }, past_due: { cents: 0, n: 0, families: 0 }, approvals: {}, at_risk: 0, unread: 0, next_test: null }, now, money)).toEqual([]);
  });
  it("puts people waiting first and links one lead straight to its page", () => {
    const l = todayList({ new_leads: { n: 1, oldest: "2026-12-26T14:20:00Z", names: ["Ana Rivera"], first: "abc" }, low_stock: 2, failed_payments: { n: 3, cents: 45000 }, approvals: { drift_outreach: 5, parent_narrative: 111 }, at_risk: 7 }, now, money);
    expect(l.map((i) => i.key)).toEqual(["leads", "failed", "drift", "approvals", "stock"]);
    expect(l[0]).toMatchObject({ title: "Call Ana Rivera", detail: "New lead. Waiting 40 minutes.", href: "/desk/crm/leads/abc" });
    expect(l[1]?.detail).toContain("$450");
  });
  it("shows a test only when it's close", () => {
    const t = (starts_at: string) => todayList({ next_test: { id: "t", name: "Belt test", starts_at, registered: 3, invited: 11 } }, now, money);
    expect(t("2027-02-20T15:00:00Z")).toHaveLength(0);
    expect(t("2027-01-02T15:00:00Z")[0]?.detail).toBe("3 students registered, 11 invited and not registered yet.");
  });
  it("says how long someone has waited", () => {
    expect(sinceWords("2026-12-26T14:59:50Z", now)).toBe("1 minute");
    expect(sinceWords("2026-12-23T15:00:00Z", now)).toBe("3 days");
  });
  it("never says cards are being retried when Stripe isn't connected", () => {
    const detail = (ready: boolean) => todayList({ failed_payments: { n: 1, cents: 14900 } }, now, money, ready)[0]?.detail;
    expect(detail(true)).toContain("Cards are retried");
    expect(detail(false)).toContain("Card retries need Stripe");
  });
});
