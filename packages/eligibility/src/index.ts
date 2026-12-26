/**
 * Rank-eligibility engine (F4.2). Pure: no I/O, no clock — callers pass counts and dates.
 *
 *   eligible — every requirement for the next rank is met
 *   almost   — only small gaps remain (see thresholds); the testing roster lists these with their gaps
 *   not_yet  — anything else (including inactive enrollments and students already at the top rank)
 *
 * Stripes do not affect eligibility.
 */

export type EligibilityStatus = "eligible" | "almost" | "not_yet";

export type Gap =
  | { kind: "classes"; have: number; need: number; short: number }
  | { kind: "days"; have: number; need: number; short: number }
  | { kind: "skills"; missing: string[] }
  | { kind: "approval" }
  | { kind: "inactive" }
  | { kind: "no_next_rank" };

export interface Requirements {
  minClasses: number;
  minDays: number;
  requiredSkillIds: readonly string[];
  requiresApproval: boolean;
}

export interface EligibilityInput {
  enrollment: { status: "active" | "paused" | "ended"; hasNextRank: boolean };
  /** Requirements for the next rank; null = none configured (eligible once active with a next rank). */
  requirements: Requirements | null;
  /** Classes attended since the last promotion (or since enrollment). */
  attendanceCount: number;
  /** Whole days since the last promotion (or since enrollment). */
  daysSince: number;
  /** Skill ids signed off for this enrollment. */
  signoffs: readonly string[];
  /** Whether an instructor approved the student for the next rank. */
  approved: boolean;
}

export interface Thresholds {
  /** Max classes short to count as "almost": max(minClassesShort, ceil(fraction × need)). */
  classesShortMin: number;
  classesShortFraction: number;
  /** Max days short: max(daysShortMin, ceil(fraction × need)). */
  daysShortMin: number;
  daysShortFraction: number;
  /** Max missing required skills. */
  skillsMissing: number;
  /** Max number of distinct gaps. */
  maxGaps: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  classesShortMin: 2,
  classesShortFraction: 0.2,
  daysShortMin: 7,
  daysShortFraction: 0.15,
  skillsMissing: 1,
  maxGaps: 2,
};

export interface EligibilityResult {
  status: EligibilityStatus;
  gaps: Gap[];
}

export function evaluate(input: EligibilityInput, t: Thresholds = DEFAULT_THRESHOLDS): EligibilityResult {
  if (!input.enrollment.hasNextRank) return { status: "not_yet", gaps: [{ kind: "no_next_rank" }] };
  if (input.enrollment.status !== "active") return { status: "not_yet", gaps: [{ kind: "inactive" }] };
  const req = input.requirements;
  if (!req) return { status: "eligible", gaps: [] };

  const gaps: Gap[] = [];
  const classes = Math.max(0, Math.floor(input.attendanceCount));
  const days = Math.max(0, Math.floor(input.daysSince));
  if (classes < req.minClasses) gaps.push({ kind: "classes", have: classes, need: req.minClasses, short: req.minClasses - classes });
  if (days < req.minDays) gaps.push({ kind: "days", have: days, need: req.minDays, short: req.minDays - days });
  const signed = new Set(input.signoffs);
  const missing = [...new Set(req.requiredSkillIds)].filter((s) => !signed.has(s));
  if (missing.length > 0) gaps.push({ kind: "skills", missing });
  if (req.requiresApproval && !input.approved) gaps.push({ kind: "approval" });

  if (gaps.length === 0) return { status: "eligible", gaps };
  return { status: isSmall(gaps, t) ? "almost" : "not_yet", gaps };
}

function isSmall(gaps: Gap[], t: Thresholds): boolean {
  if (gaps.length > t.maxGaps) return false;
  return gaps.every((g) => {
    switch (g.kind) {
      case "classes":
        return g.short <= Math.max(t.classesShortMin, Math.ceil(g.need * t.classesShortFraction));
      case "days":
        return g.short <= Math.max(t.daysShortMin, Math.ceil(g.need * t.daysShortFraction));
      case "skills":
        return g.missing.length <= t.skillsMissing;
      case "approval":
        return true;
      default:
        return false;
    }
  });
}

/** Human-readable gap, e.g. "3 more classes", "12 more days", "2 skills to sign off". */
export function describeGap(g: Gap, skillName: (id: string) => string = (id) => id): string {
  switch (g.kind) {
    case "classes":
      return `${g.short} more class${g.short === 1 ? "" : "es"} (${g.have}/${g.need})`;
    case "days":
      return `${g.short} more day${g.short === 1 ? "" : "s"} (${g.have}/${g.need})`;
    case "skills":
      return g.missing.length === 1 ? `Sign off: ${skillName(g.missing[0] ?? "")}` : `${g.missing.length} skills to sign off`;
    case "approval":
      return "Instructor approval";
    case "inactive":
      return "Enrollment is not active";
    case "no_next_rank":
      return "Highest rank in this program";
  }
}

// ---------------------------------------------------------------------------------------------
// Belt readiness forecast: when will this student be ready, at the pace they actually train?
// ---------------------------------------------------------------------------------------------

export interface ForecastInput {
  result: EligibilityResult;
  /** Classes attended in the recent window, and how many days that window covers (new students have shorter ones). */
  recentClasses: number;
  observedDays: number;
  /** YYYY-MM-DD in the school's timezone. */
  today: string;
  /** The next belt test open to this program, if one is scheduled. */
  test?: { name: string; on: string } | null;
}

export interface Forecast {
  state: "ready" | "on_track" | "stalled" | "top" | "inactive";
  /** Classes a week, one decimal. */
  pace: number;
  /** When classes and time in rank will both be met at this pace; null when not training. Skills and approval are listed, never guessed. */
  readyOn: string | null;
  limitedBy: "classes" | "days" | null;
  remaining: { classes: number; days: number; skills: number; approval: boolean };
  /** Against the next test: on_track at the current pace, push = needs more classes a week, no = time in rank or too far. */
  test: { name: string; on: string; verdict: "on_track" | "push" | "no"; perWeek: number } | null;
}

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysUntil = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
/** Nobody should be told to train more than this to make a test. */
export const MAX_PUSH_PER_WEEK = 5;

export function forecast(i: ForecastInput): Forecast {
  const gap = <K extends Gap["kind"]>(k: K) => i.result.gaps.find((g): g is Extract<Gap, { kind: K }> => g.kind === k);
  const pace = Math.round((i.recentClasses / Math.max(14, i.observedDays)) * 7 * 10) / 10;
  const remaining = { classes: gap("classes")?.short ?? 0, days: gap("days")?.short ?? 0, skills: gap("skills")?.missing.length ?? 0, approval: Boolean(gap("approval")) };
  const base = { pace, readyOn: null, limitedBy: null, remaining, test: null } as const;
  if (gap("no_next_rank")) return { ...base, state: "top" };
  if (gap("inactive")) return { ...base, state: "inactive" };
  if (i.result.status === "eligible") return { ...base, state: "ready", readyOn: i.today };

  const classDays = remaining.classes === 0 ? 0 : pace > 0 ? Math.ceil((remaining.classes / pace) * 7) : Infinity;
  const wait = Math.max(classDays, remaining.days);
  let test: Forecast["test"] = null;
  if (i.test && i.test.on > i.today) {
    const left = daysUntil(i.today, i.test.on);
    const perWeek = remaining.classes === 0 ? 0 : Math.ceil(remaining.classes / Math.max(left / 7, 1 / 7));
    const verdict = remaining.days > left || perWeek > MAX_PUSH_PER_WEEK ? "no" : classDays <= left ? "on_track" : "push";
    test = { ...i.test, verdict, perWeek };
  }
  return {
    pace, remaining, test, state: Number.isFinite(wait) ? "on_track" : "stalled", readyOn: Number.isFinite(wait) ? addDays(i.today, wait) : null,
    limitedBy: wait === 0 ? null : classDays >= remaining.days ? "classes" : "days",
  };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The forecast in one to three plain sentences, for families and staff. `date` formats YYYY-MM-DD. */
export function describeForecast(f: Forecast, name: string, rank: string, date: (d: string) => string): string {
  const { classes, days, skills, approval } = f.remaining;
  if (f.state === "top") return `${name} holds the highest rank in this program.`;
  if (f.state === "inactive") return `${name} isn't training in this program right now.`;
  if (f.state === "ready") return `${name} is ready to test for ${rank}.`;
  if (f.state === "stalled") return `${name} needs ${count(classes, "more class", "more classes")} for ${rank} and hasn't trained lately.`;
  const parts = [classes || days
    ? `${classes ? `At ${count(f.pace, "class", "classes")} a week, ` : ""}${name} will have the ${classes ? "classes and time" : "time in rank"} for ${rank} around ${date(f.readyOn ?? "")}.`
    : `${name} has the classes and time for ${rank}.`];
  if (f.test?.verdict === "on_track") parts.push(`That's in time for the test on ${date(f.test.on)}.`);
  if (f.test?.verdict === "push") parts.push(`To make the test on ${date(f.test.on)}, train ${f.test.perWeek} times a week.`);
  const still = [skills ? `${count(skills, "skill", "skills")} to sign off` : "", approval ? "the instructor's OK" : ""].filter(Boolean);
  if (still.length) parts.push(`Still needed: ${still.join(" and ")}.`);
  return parts.join(" ");
}
