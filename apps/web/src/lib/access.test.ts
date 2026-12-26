import { describe, expect, it } from "vitest";
import { accessForFamilies, accessLabel, needsDecision } from "./access";

describe("access codes", () => {
  it("labels only what staff should notice", () => {
    expect(accessLabel("ok")).toBeNull();
    expect(accessLabel(null)).toBeNull();
    expect(accessLabel("made_up")).toBeNull();
    expect(accessLabel("pack_empty")).toBe("Class pack used up");
  });
  it("separates notes from decisions", () => {
    expect(["ok", "trial", "past_due", null].some(needsDecision)).toBe(false);
    expect(["suspended", "weekly_limit", "see_desk", "expired"].every(needsDecision)).toBe(true);
  });
  it("tells families the limit and a next step", () => {
    expect(accessForFamilies("weekly_limit", 2)).toContain("2 classes a week");
    expect(accessForFamilies("suspended")).toMatch(/Billing/);
  });
});
