import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { itemNumbers, MILESTONES_MARK, milestonesFile, milestonesHtml, milestonesOf, milestoneText, planState } from "../milestones-file.ts";

const PLAN = new URL("../../../docs/ROADMAP.md", import.meta.url);
const SMALL = `## Milestones

- **v1: the first <goal>.**
  - Items: AL-1 to AL-3 and AL-5.
- **v2: the second goal.**
  - Items: AL-6 first, then AL-7.

| ID | Item | Status | Summary |
| --- | --- | --- | --- |
| AL-1 | One | done | Text. |
| AL-2 | A \\| pipe | done 2026-12-01 | Text. |
| AL-3 | Three | blocked | Text. |
| AL-6 | Six | in progress | Text. |
| AL-9 | Nine | later | Text. |
`;

describe("the bars of the milestones", () => {
  it("counts the items of each milestone from the plan, and each other item in the last one", () => {
    expect(milestonesOf(SMALL)).toEqual([
      { name: "v1", goal: "the first <goal>", counts: { done: 2, progress: 0, blocked: 1, later: 0 } },
      { name: "v2", goal: "the second goal", counts: { done: 0, progress: 1, blocked: 0, later: 0 } },
      { name: "After v2", goal: "each other item of the plan", counts: { done: 0, progress: 0, blocked: 0, later: 1 } },
    ]);
  });

  it("reads the plan of this repository: each item is in one bar", () => {
    const plan = readFileSync(PLAN, "utf8");
    const milestones = milestonesOf(plan);
    expect(milestones.map((one) => one.name)).toEqual(["v1", "v2", "After v2"]);
    const items = new Set([...plan.matchAll(/^\| (AL-\d+) \|/gm)].map((match) => match[1]));
    expect(milestones.reduce((sum, one) => sum + Object.values(one.counts).reduce((a, b) => a + b, 0), 0)).toBe(items.size);
    for (const one of milestones) expect(one.counts.done).toBeGreaterThan(0);
  });

  it("reads each form of a status, and refuses a word that is not a status", () => {
    expect(["done", "done (#582)", "done in the code", "in progress", "blocked", "later"].map(planState)).toEqual(["done", "done", "progress", "progress", "blocked", "later"]);
    expect(() => planState("soon")).toThrow('"soon"');
  });

  it("reads the lists and the ranges of the items", () => {
    expect(itemNumbers("Items: AL-1 to AL-3, AL-7 and AL-9.")).toEqual([1, 2, 3, 7, 9]);
  });

  it("writes the counts as text, and escapes the words of the plan", () => {
    const [first] = milestonesOf(SMALL);
    expect(milestoneText(first!)).toBe("2 of 3 items are done. 1 blocked.");
    const html = milestonesHtml([first!]);
    expect(html).toContain("the first &lt;goal&gt;");
    expect(html).toContain('<rect class="plan-done" x="0.00" y="0" width="66.67" height="4">');
    expect(html).not.toMatch(/\sstyle=|<script/);
  });

  it("puts the bars into the page of the atlas, and changes no other page", () => {
    const hook = milestonesFile(PLAN).transformIndexHtml as (html: string) => string;
    const page = readFileSync(new URL("../atlas.html", import.meta.url), "utf8");
    expect(page).toContain(MILESTONES_MARK);
    expect(hook(page)).toContain('<ul class="plan"><li><h3>v1: ');
    expect(hook(page)).not.toContain(MILESTONES_MARK);
    expect(hook("<p>Other</p>")).toBe("<p>Other</p>");
  });
});
