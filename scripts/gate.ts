import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadEnv, repoRoot } from "./lib/env";

// Milestone gate (KORYOGRAPH-BUILD.md Appendix B.1). Cumulative: m2 runs m0–m2 e2e suites.
// usage: npm run gate -- <m0|m1|m2|m3|m4|m5|all>

loadEnv();

const MILESTONES = ["m0", "m1", "m2", "m3", "m4", "m5"] as const;
type Milestone = (typeof MILESTONES)[number];

const arg = process.argv[2];
if (!arg || !(arg === "all" || (MILESTONES as readonly string[]).includes(arg))) {
  console.error("usage: npm run gate -- <m0|m1|m2|m3|m4|m5|all>");
  process.exit(2);
}
const target = arg as Milestone | "all";
const level = target === "all" ? MILESTONES.length - 1 : MILESTONES.indexOf(target);

/** Task ids listed in PROGRESS.md's "Blocked" table — the only sanctioned way to exclude a red test. */
function blockedIds(): string[] {
  const progress = readFileSync(path.join(repoRoot, "docs/build/PROGRESS.md"), "utf8");
  const section = progress.split("## Blocked")[1]?.split("\n## ")[0] ?? "";
  return [...section.matchAll(/^\|\s*(M\d\.\d{2})\s*\|/gm)].map((m) => m[1] ?? "").filter(Boolean);
}

const blocked = blockedIds();
const keyTags: { tag: string; env: string }[] = [
  { tag: "@stripe", env: "STRIPE_SECRET_KEY" },
  { tag: "@ai-live", env: "OPENROUTER_API_KEY" },
  { tag: "@email", env: "RESEND_API_KEY" },
];
const skippedForKeys = keyTags.filter((k) => !process.env[k.env]);

interface Step {
  name: string;
  cmd: string;
  env?: Record<string, string>;
}

const e2eDirs = MILESTONES.slice(0, level + 1)
  .map((m) => `tests/e2e/${m}`)
  .filter((d) => existsSync(path.join(repoRoot, d)));
// The §6 walkthrough runs on its own, on a fresh demo reset, after the other specs (it changes a lot of the
// demo data, so it must not share the database with specs running in parallel).
const demoWalkthrough = level >= MILESTONES.indexOf("m5") && existsSync(path.join(repoRoot, "tests/e2e/demo"));

const invert = [...blocked.map((id) => `@blocked:${id}`), ...skippedForKeys.map((k) => k.tag)];
const grepInvert = invert.length ? ` --grep-invert "${invert.join("|")}"` : "";
const demoSeedReady = readFileSync(path.join(repoRoot, "scripts/seed/index.ts"), "utf8").includes("seedDemo(");

const steps: Step[] = [
  { name: "typecheck", cmd: "npm run typecheck" },
  { name: "lint", cmd: "npm run lint" },
  { name: "unit", cmd: "npx tsx scripts/stripe-mock.ts && npx vitest run --project unit" },
  ...(level >= 2 ? [{ name: "billing engine coverage (100% branches)", cmd: "npm run test:billing" }] : []),
  {
    name: "db",
    cmd: "npx supabase db reset && npx tsx scripts/seed/index.ts --profile minimal && npx vitest run --project db",
  },
];
if (level >= 1 && demoSeedReady) {
  steps.push({ name: "seed demo", cmd: "npx tsx scripts/seed/index.ts --profile demo" });
  steps.push({ name: "seed invariants", cmd: "npx vitest run --project seed" });
}
if (level >= MILESTONES.indexOf("m4")) steps.push({ name: "AI transport is fixture for e2e", cmd: "npx tsx scripts/check-ai-transport.ts" });
// A few spec files at a time, each with its own dev server: one server for the whole suite keeps every compiled page
// in memory and outgrows a 16 GB machine.
const E2E_FILES_PER_SERVER = 5;
const specs = e2eDirs.flatMap((d) => readdirSync(path.join(repoRoot, d)).filter((f) => f.endsWith(".spec.ts")).sort().map((f) => `${d}/${f}`));
for (let i = 0; i < specs.length; i += E2E_FILES_PER_SERVER) {
  const files = specs.slice(i, i + E2E_FILES_PER_SERVER);
  steps.push({
    name: `e2e ${i / E2E_FILES_PER_SERVER + 1}/${Math.ceil(specs.length / E2E_FILES_PER_SERVER)} (${files[0]?.replace("tests/e2e/", "")} …)`,
    // Everything in a group may be held back for want of a key; that isn't a failure.
    cmd: `npx playwright test ${files.join(" ")}${grepInvert} --pass-with-no-tests`,
    env: level >= MILESTONES.indexOf("m4") ? { AI_TRANSPORT: "fixture" } : undefined,
  });
}
if (demoWalkthrough) {
  steps.push({
    name: "§6 demo walkthrough (fresh demo reset)",
    cmd: "npx supabase db reset && npx tsx scripts/seed/index.ts --profile demo && npx playwright test tests/e2e/demo --workers=1",
    env: { AI_TRANSPORT: "fixture" },
  });
}
if (level >= MILESTONES.indexOf("m5")) {
  steps.push({
    name: "production build: client bundle has no secrets",
    cmd: "npm run build -w @koryo/web && npx vitest run --project bundle",
    env: { NEXT_DIST_DIR: ".next-audit" },
  });
  steps.push({ name: "dependency audit (npm audit --omit=dev, high+)", cmd: "npm audit --omit=dev --audit-level=high" });
}
if (level >= MILESTONES.indexOf("m4") && process.env.OPENROUTER_API_KEY) steps.push({ name: "ai:eval (live)", cmd: "npm run ai:eval" });

interface Result {
  name: string;
  status: "pass" | "fail" | "not run";
  seconds: number;
}

const results: Result[] = [];
let failed = false;
for (const step of steps) {
  if (failed) {
    results.push({ name: step.name, status: "not run", seconds: 0 });
    continue;
  }
  console.log(`\n━━ gate ${target} › ${step.name}\n$ ${step.cmd}`);
  const started = Date.now();
  const r = spawnSync(step.cmd, { shell: true, stdio: "inherit", cwd: repoRoot, env: { ...process.env, ...step.env } });
  const ok = r.status === 0;
  results.push({ name: step.name, status: ok ? "pass" : "fail", seconds: (Date.now() - started) / 1000 });
  if (!ok) failed = true;
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const lines = [
  `# Gate ${target} — ${failed ? "RED" : "GREEN"}`,
  "",
  `Run: ${new Date().toISOString()} · commit ${spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot }).stdout.toString().trim()}`,
  "",
  "| Step | Result | Time |",
  "|---|---|---|",
  ...results.map((r) => `| ${r.name} | ${r.status.toUpperCase()} | ${r.seconds.toFixed(1)}s |`),
  "",
  `Blocked (excluded via @blocked tags): ${blocked.length ? blocked.join(", ") : "none"}`,
  "",
  "## HANDOFF (not verified live)",
  ...(skippedForKeys.length
    ? skippedForKeys.map((k) => `- specs tagged ${k.tag} skipped: ${k.env} not set — these are NOT counted as passes`)
    : ["- none: every key-dependent suite ran"]),
  "",
];
const report = lines.join("\n");
console.log(`\n${report}`);
const dir = path.join(repoRoot, "docs/build/gates");
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, `${target}-${stamp}.md`), report);
process.exit(failed ? 1 : 0);
