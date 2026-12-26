import { describe, expect, it } from "vitest";
import { describeForecast, evaluate, forecast, type ForecastInput } from "./index";

const today = "2026-12-26";
const date = (d: string) => d;
const result = (classes: number, days: number, signed: string[] = ["a", "b"], extra: { approval?: boolean; approved?: boolean } = {}) =>
  evaluate({ enrollment: { status: "active", hasNextRank: true }, requirements: { minClasses: 30, minDays: 60, requiredSkillIds: ["a", "b"], requiresApproval: extra.approval ?? false }, attendanceCount: classes, daysSince: days, signoffs: signed, approved: extra.approved ?? false });
const f = (i: Partial<ForecastInput> & Pick<ForecastInput, "result">) => forecast({ recentClasses: 16, observedDays: 56, today, ...i });

describe("belt readiness forecast", () => {
  it("projects from the student's real pace", () => {
    const x = f({ result: result(22, 60) }); // 8 classes short at 2 a week
    expect(x).toMatchObject({ state: "on_track", pace: 2, readyOn: "2027-01-23", limitedBy: "classes", remaining: { classes: 8, days: 0, skills: 0, approval: false } });
  });
  it("waits for time in rank when that takes longer", () => {
    expect(f({ result: result(28, 20) })).toMatchObject({ readyOn: "2027-02-04", limitedBy: "days" });
  });
  it("is ready only when everything is met, and says what a person still has to do", () => {
    expect(f({ result: result(30, 60) }).state).toBe("ready");
    const x = f({ result: result(30, 60, ["a"], { approval: true }) });
    expect(x).toMatchObject({ state: "on_track", readyOn: today, limitedBy: null });
    expect(describeForecast(x, "Leo", "Blue belt", date)).toBe("Leo has the classes and time for Blue belt. Still needed: 1 skill to sign off and the instructor's OK.");
  });
  it("doesn't promise a date to someone who has stopped training", () => {
    const x = f({ result: result(22, 60), recentClasses: 0 });
    expect(x).toMatchObject({ state: "stalled", readyOn: null });
    expect(describeForecast(x, "Leo", "Blue belt", date)).toBe("Leo needs 8 more classes for Blue belt and hasn't trained lately.");
  });
  it("judges the next test: on track, a push, or honestly not this one", () => {
    const at = (on: string, classes = 22, days = 60) => f({ result: result(classes, days), test: { name: "Belt test", on } }).test;
    expect(at("2027-02-20")).toMatchObject({ verdict: "on_track" });
    expect(at("2027-01-16")).toMatchObject({ verdict: "push", perWeek: 3 });
    expect(at("2027-01-01")).toMatchObject({ verdict: "no" }); // would need 10 a week
    expect(at("2027-01-16", 30, 20)).toMatchObject({ verdict: "no" }); // time in rank can't be hurried
    expect(at("2026-12-20")).toBeNull();
  });
  it("doesn't judge a new student's pace over weeks they weren't enrolled", () => {
    expect(f({ result: result(6, 21), recentClasses: 6, observedDays: 21 }).pace).toBe(2);
    expect(f({ result: result(1, 1), recentClasses: 1, observedDays: 1 }).pace).toBe(0.5); // one class on day one isn't seven a week
  });
  it("reads naturally", () => {
    const x = f({ result: result(22, 60, ["a"]), test: { name: "Belt test", on: "2027-01-16" } });
    expect(describeForecast(x, "Leo", "Blue belt", date)).toBe("At 2 classes a week, Leo will have the classes and time for Blue belt around 2027-01-23. To make the test on 2027-01-16, train 3 times a week. Still needed: 1 skill to sign off.");
    expect(describeForecast(f({ result: result(30, 50), recentClasses: 8 }), "Leo", "Blue belt", date)).toBe("Leo will have the time in rank for Blue belt around 2027-01-05.");
  });
});
