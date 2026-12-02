import { describe, expect, it } from "vitest";

import { parseAnswer } from "./answer.ts";
import { item, KINDS } from "./fixtures.ts";
import { answerSchema, buildPrompt, MAX_TEXT_CHARS } from "./prompt.ts";

const kinds = new Set(KINDS);

describe("the prompt", () => {
  it("lists each kind with its plain name and gives the hint", () => {
    const prompt = buildPrompt(item("a", "Tornado near a farm town", "A funnel cloud touched down."), KINDS, { kind: "met.tornado", probability: 0.62, by: "rules" });
    expect(prompt.system).toContain("- met.tornado: Tornado");
    expect(prompt.user).toContain("Title: Tornado near a farm town");
    expect(prompt.user).toContain("(rules) gave the kind met.tornado with the probability 0.62");
  });

  it("cuts a long text", () => {
    const prompt = buildPrompt(item("b", "Long", "word ".repeat(5000)), KINDS);
    expect(prompt.user.length).toBeLessThan(MAX_TEXT_CHARS + 200);
  });

  it("gives a schema with the kinds as an enum", () => {
    expect(answerSchema(["met.flood"])).toMatchObject({ properties: { kind: { enum: ["met.flood"] } } });
  });
});

describe("the answer parser", () => {
  it("gives a valid answer with the point as longitude then latitude", () => {
    const parsed = parseAnswer({ kind: "met.flood", place: "a city on a river", point: { lat: 10, lon: 20 }, probability: 0.9, reason: "Water in streets." }, kinds);
    expect(parsed).toEqual({ tag: "ok", value: { kind: "met.flood", place: "a city on a river", point: [20, 10], probability: 0.9, reason: "Water in streets." } });
  });

  it("drops an empty place", () => {
    const parsed = parseAnswer({ kind: "met.flood", place: "", probability: 0.5, reason: "" }, kinds);
    expect(parsed).toMatchObject({ tag: "ok", value: { kind: "met.flood" } });
    expect(parsed.tag === "ok" && "place" in parsed.value).toBe(false);
  });

  it.each([
    ["not a record", "text", "shape"],
    ["a missing field", { kind: "met.flood", probability: 0.5 }, "shape"],
    ["a kind not in the list", { kind: "met.fog", place: "", probability: 0.5, reason: "" }, "kind"],
    ["a kind not in the taxonomy", { kind: "met.made-up", place: "", probability: 0.5, reason: "" }, "kind"],
    ["a probability above 1", { kind: "met.flood", place: "", probability: 1.5, reason: "" }, "probability"],
    ["a bad latitude", { kind: "met.flood", place: "", point: { lat: 95, lon: 0 }, probability: 0.5, reason: "" }, "point"],
  ])("refuses %s without a throw", (_name, answer, code) => {
    const parsed = parseAnswer(answer, kinds);
    expect(parsed.tag).toBe("err");
    if (parsed.tag === "err") expect(parsed.error.code).toBe(code);
  });
});
