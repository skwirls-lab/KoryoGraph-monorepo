import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REPORT_VIEWS, validateReportSql } from "@koryo/ai";
import { asClaims, seededClaims, sql } from "./harness";

afterAll(async () => {
  await sql.end();
});

type Claims = Record<string, unknown>;

const run = async (claims: Claims, q: string) => {
  const check = validateReportSql(q);
  if (!check.ok) throw new Error(check.error);
  const [row] = await asClaims(claims, (tx) => tx<{ r: Record<string, unknown>[] }[]>`select public.run_nl_report(${check.sql}) as r`);
  return row?.r ?? [];
};

describe("the copilot's data views", () => {
  it("describes every view exactly as it is: no column the model is told about is missing", async () => {
    const cols = await sql<{ table_name: string; column_name: string }[]>`select table_name, column_name from information_schema.columns where table_schema = 'nl'`;
    const actual = new Map<string, Set<string>>();
    for (const c of cols) actual.set(c.table_name, (actual.get(c.table_name) ?? new Set()).add(c.column_name));
    expect([...actual.keys()].sort()).toEqual(Object.keys(REPORT_VIEWS).sort());
    for (const [view, text] of Object.entries(REPORT_VIEWS)) {
      const described = text.split("—")[0]?.replace(/\([^)]*\)/g, "").split(",").map((c) => c.trim().split(/\s+/)[0] ?? "").filter(Boolean) ?? [];
      expect(described.filter((c) => !actual.get(view)?.has(c)), view).toEqual([]);
    }
  });

  it("answers each view for the owner, and shows another school none of it", async () => {
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    const harbor = await seededClaims("owner@harborbjj.demo");
    for (const view of Object.keys(REPORT_VIEWS)) await run(owner, `select * from ${view} limit 5`);
    expect(await run(owner, "select name from v_people where name = 'Maya Cooper'")).toHaveLength(1);
    expect(await run(harbor, "select name from v_people where name = 'Maya Cooper'")).toHaveLength(0);
    const ids = new Set((await run(owner, "select person_id from v_belt_progress")).map((r) => r.person_id));
    expect((await run(harbor, "select person_id from v_belt_progress")).some((r) => ids.has(r.person_id))).toBe(false);
  });

  it("hides money and leads from staff who can't see them elsewhere", async () => {
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    const app = owner.app_metadata as { permissions: string[] };
    const limited = { ...owner, app_metadata: { ...app, permissions: ["people.read", "reports.read"] } } as Claims;
    for (const view of ["v_memberships", "v_balances", "v_leads", "v_retail_sales"]) expect(await run(limited, `select * from ${view}`), view).toEqual([]);
    expect(await run(limited, "select plan from v_people where plan is not null")).toEqual([]);
  });

  it("runs every query in the recorded copilot answers", async () => {
    const owner = await seededClaims("owner@ridgelinetkd.demo");
    const dir = join(process.cwd(), "tests/fixtures/ai/copilot_step");
    const queries = readdirSync(dir).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as { output: { tool?: string; args?: { sql?: string } } }).filter((f) => f.output.tool === "query_data").map((f) => f.output.args?.sql ?? "");
    expect(queries.length).toBeGreaterThanOrEqual(2);
    for (const q of queries) expect((await run(owner, q)).length, q).toBe(1);
  });
});
