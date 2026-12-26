import { describe, expect, it } from "vitest";
import { EVAL_CASES } from "./index";

describe("eval cases", () => {
  it.each(EVAL_CASES.map((c) => [`${c.task.id}: ${c.name}`, c] as const))("%s", (_n, c) => {
    expect(c.task.input.safeParse(c.input).error).toBeUndefined();
    for (const o of [c.good, c.bad]) expect(c.task.output.safeParse(o).error).toBeUndefined();
    expect(c.problem(c.good)).toBeNull();
    expect(c.problem(c.bad)).toEqual(expect.any(String));
  });
});
