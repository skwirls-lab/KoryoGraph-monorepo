/**
 * Validates model-written report SQL before it runs (A7). Allowlist-based: one SELECT (or WITH … SELECT),
 * reading only whitelisted views, calling only allowlisted functions, no comments / quoted identifiers /
 * dollar quoting, and LIMIT ≤ 5000 (added when missing). The database repeats the essential checks and runs
 * it as a role that can read nothing else — this is the first line, not the only one.
 */
export const REPORT_VIEWS = {
  v_attendance_weekly: "week_start date, program text, class_name text, sessions int, check_ins int — check-ins per class per week (a class counts for each program it serves)",
  v_members: "display_name, status (active|trial|on_hold|lead|alumni|cancelled|guardian_only), programs text, households text, tags text[], classes_30d int, last_attended_on date, age int",
  v_revenue_monthly: "month date, category text, net_cents int, total_cents int, invoices int — invoiced revenue",
  v_mrr_monthly: "month date, mrr_cents int, new_mrr_cents int, churned_mrr_cents int, memberships int",
  v_payments: "on_date date, kind (payment|refund), method text, amount_cents int, household_name text",
  v_ar_aging: "household_name, bucket (current|1-30|31-60|61-90|90+), balance_cents int, days_overdue int, dunning_stage int, due_at date",
  v_trial_funnel: "period text (YYYY-MM), source text, leads int, trials_booked int, trials_attended int, won int, lost int",
  v_churn: "person_name, plan_name, status, starts_at date, ended_on date, tenure_months int, reason text, still_member bool",
  v_staff_sessions: "staff_name, period text (YYYY-MM), sessions int, hours numeric — classes taught",
  v_risk: "person_name, level (low|medium|high), score int, computed_on date — drift risk",
  v_people: "person_id uuid, household_id uuid, name, household_name, status (active|trial|on_hold|lead|alumni|cancelled|guardian_only), roles text[] (student|guardian|staff|lead), age int, birthday_month int, program, rank, stripes int, plan, membership_status, classes_left_in_pack int, last_class_on date, classes_30d int, joined_on date, tags text[] — one row per person",
  v_belt_progress: "person_id uuid, name, program, rank, next_rank, classes_have int, classes_need int, days_have int, days_need int, skills_signed int, skills_required int, needs_instructor_ok bool, instructor_ok bool, ready_to_test bool, classes_last_8_weeks int — who is ready or close to their next belt",
  v_classes: "class_name, on_date date, weekday (Monday…), start_time 'HH24:MI', programs, instructors, status (scheduled|cancelled|completed), capacity int, booked int, checked_in int — one row per class, last 400 days to 60 days ahead",
  v_belt_tests: "test_name, on_date date, test_status (draft|open|closed|completed), person_id uuid, name, testing_for, registration (invited|registered|paid|confirmed|withdrawn|passed|conditional|failed), fee_cents int — one row per registration; a test with nobody has one row with null name",
  v_events: "event_name, kind (event|camp|party|seminar|tournament|ceremony), on_date date, status, capacity int, registered int",
  v_memberships: "person_id uuid, household_id uuid, name, plan, status (trial|active|past_due|suspended|on_hold|cancelled|expired|pending), monthly_cents int, started_on date, ends_on date, hold_until date, cancel_on date, next_bill_on date, autopay bool, has_card bool",
  v_balances: "household_id uuid, household_name, open_cents int, past_due_cents int, credit_cents int, student_ids uuid[], last_class_on date — families with money owed or credit",
  v_leads: "person_id uuid, name, prospect_age int, stage, stage_kind (open|won|lost), source, interested_in, created_on date, days_in_stage int, next_action, next_action_on date, score int, lost_reason",
  v_stock: "product, category, size, sku, location, on_hand int, reorder_at int, running_low bool, price_cents int",
  v_retail_sales: "on_date date, product, size, qty int, total_cents int, is_return bool",
  v_tasks: "title, about (person), due_on date, done_on date (null = open), overdue bool",
  v_winback: "person_id uuid, name, reached_on date, returned_on date, outcome (returned|not_returned|waiting) — what happened after an at-risk message",
} as const;

const FUNCTIONS = new Set([
  "count", "sum", "avg", "min", "max", "round", "coalesce", "nullif", "greatest", "least", "date_trunc", "extract", "date_part", "to_char",
  "lower", "upper", "trim", "abs", "floor", "ceil", "now", "age", "concat", "length", "string_agg", "cast", "make_date", "to_date", "row_number", "rank", "dense_rank", "lag", "lead", "array_agg", "array_length", "cardinality", "unnest", "bool_or", "bool_and", "mode", "initcap", "split_part", "replace", "left", "right",
]);
/** Words that may precede "(" without being a function call. */
const PAREN_KEYWORDS = new Set(["in", "over", "filter", "as", "exists", "any", "all", "not", "and", "or", "select", "from", "join", "on", "where", "when", "then", "else", "case", "using", "by", "values", "within", "partition"]);
const FORBIDDEN = /\b(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|call|do|execute|set|reset|vacuum|analyze|lock|listen|notify|into|returning|refresh|comment|security|prepare|deallocate|pg_\w*|set_config|current_setting|dblink\w*|lo_\w*)\b/;

export type SqlCheck = { ok: true; sql: string; views: string[] } | { ok: false; error: string };

export function validateReportSql(input: string, maxLimit = 5000): SqlCheck {
  let sql = input.trim().replace(/;\s*$/, "");
  if (!sql) return { ok: false, error: "The query is empty." };
  if (sql.includes(";")) return { ok: false, error: "Only one statement is allowed." };
  if (/--|\/\*/.test(sql)) return { ok: false, error: "Comments aren't allowed." };
  if (/["`$\\]|u&/i.test(sql)) return { ok: false, error: "Quoted identifiers and escapes aren't allowed." };
  const lower = sql.toLowerCase().replace(/'(?:[^']|'')*'/g, "''"); // ignore string literal contents
  if (!/^\s*(select|with)\b/.test(lower)) return { ok: false, error: "Only SELECT queries are allowed." };
  const forbidden = FORBIDDEN.exec(lower);
  if (forbidden) return { ok: false, error: `“${forbidden[1]}” isn't allowed in a report.` };

  // Relations after FROM / JOIN: CTE names or whitelisted views (optionally nl.-qualified).
  const ctes = new Set([...lower.matchAll(/(?:\bwith|,)\s+([a-z_][a-z0-9_]*)\s+as\s*\(/g)].map((m) => m[1] ?? ""));
  const views = new Set<string>();
  for (const m of lower.matchAll(/\b(?:from|join)\s+([a-z_][a-z0-9_.]*)/g)) {
    const raw = m[1] ?? "";
    const name = raw.startsWith("nl.") ? raw.slice(3) : raw;
    if (raw.includes(".") && !raw.startsWith("nl.")) return { ok: false, error: `“${raw}” isn't a report view.` };
    if (ctes.has(name) || name === "lateral") continue;
    if (!(name in REPORT_VIEWS)) return { ok: false, error: `“${name}” isn't one of the report views.` };
    views.add(name);
  }
  if (!views.size) return { ok: false, error: "The query doesn't read any report view." };

  // Function calls: word( — must be allowlisted (casts like numeric(10,2) after :: are fine).
  for (const m of lower.matchAll(/(::\s*)?\b([a-z_][a-z0-9_]*)\s*\(/g)) {
    const name = m[2] ?? "";
    if (m[1] || PAREN_KEYWORDS.has(name) || ctes.has(name) || FUNCTIONS.has(name)) continue;
    return { ok: false, error: `The function “${name}” isn't allowed in a report.` };
  }

  const limit = /\blimit\s+(\d+)\s*$/.exec(lower);
  if (limit) {
    if (Number(limit[1]) > maxLimit) return { ok: false, error: `LIMIT can be at most ${maxLimit}.` };
  } else {
    sql = `${sql}\nlimit ${maxLimit}`;
  }
  return { ok: true, sql, views: [...views] };
}
