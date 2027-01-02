import { describe, expect, it } from "vitest";
import { COVERAGE_KINDS, FETCHES, FIRST_FETCH, PEOPLE, PLACES, SOURCES, STEPS } from "./demo.ts";
import { atStep, demoMoments, lookOf, MINUTE_MS, minuteOf, momentAt, momentSpan, momentWords, quietFrame } from "./demo-time.ts";
import { clock } from "./explain.ts";
import { replay, type Frame } from "./replay.ts";
import { counts } from "./view.ts";

const WORLD = { sources: SOURCES, fetches: FETCHES, start: FIRST_FETCH, kinds: COVERAGE_KINDS };
const frames = replay(STEPS, PEOPLE, PLACES, WORLD);
const moments = demoMoments(frames, PEOPLE, PLACES, WORLD);
const span = momentSpan(moments);
const at = (time: string): number => Date.parse(`2026-05-04T${time}:00Z`);

const live = (frame: Frame): string[] => frame.incidents.filter((incident) => incident.live).map((incident) => incident.kind.code);
const levels = (frame: Frame): string[] => frame.assessments.filter((one) => one.level !== "none").map((one) => `${one.person} ${one.level}`);
const shown = (time: string): { incidents: string[]; levels: string[]; health: string[]; system: number } => {
  const { frame } = momentAt(moments, at(time));
  return {
    incidents: live(frame),
    levels: levels(frame),
    health: frame.sources.health.map((entry) => entry.state),
    system: frame.sources.incidents.filter((incident) => incident.live).length,
  };
};

describe("the moments of the demo", () => {
  it("are the steps, the stop of the API and the end of the wind", () => {
    const quiet = moments.filter((moment) => moment.quiet).map((moment) => clock(moment.at));
    expect(quiet).toEqual(["13:10 UTC", "18:00 UTC"]);
    expect(moments.filter((moment) => !moment.quiet).map((moment) => moment.at)).toEqual(STEPS.map((step) => step.at));
    expect(moments.map((moment) => moment.at)).toEqual(moments.map((moment) => moment.at).sort((a, b) => a - b));
    expect(span).toEqual({ from: STEPS[0]!.at, to: STEPS.at(-1)!.at });
  });

  it("keep the frame of each step", () => {
    const own = moments.filter((moment) => !moment.quiet);
    own.forEach((moment, index) => {
      expect(moment.step).toBe(index);
      expect(moment.frame).toBe(frames[index]);
      expect(moment.frames).toEqual(frames.slice(0, index + 1));
    });
  });

  it("hold each change of the picture: a replay to each minute shows the moment of that minute", () => {
    const wrong: string[] = [];
    for (let minute = span.from; minute <= span.to; minute += MINUTE_MS) {
      if (STEPS.some((step) => step.at === minute)) continue;
      if (lookOf(quietFrame(minute, STEPS, PEOPLE, PLACES, WORLD)) !== lookOf(momentAt(moments, minute).frame)) wrong.push(clock(minute));
    }
    expect(wrong).toEqual([]);
  });
});

describe("a past time of the demo", () => {
  it("shows the incidents and the levels of that time", () => {
    expect(shown("11:58")).toEqual({ incidents: [], levels: [], health: ["healthy", "healthy"], system: 0 });
    const wind = shown("12:10");
    expect(wind.incidents).toHaveLength(1);
    expect(shown("12:00")).toEqual(wind);
    const flood = shown("12:50");
    expect(flood.incidents).toHaveLength(2);
    expect(flood.levels).toContain("person-a life-safety");
    expect(flood.levels).not.toContain("person-b life-safety");
    expect(shown("13:07").levels).toContain("person-b life-safety");
  });

  it("shows the stop of the API before the step that tells it", () => {
    expect(shown("13:09").health).toEqual(["healthy", "healthy"]);
    expect(shown("13:10")).toMatchObject({ health: ["failing", "healthy"], system: 3 });
  });

  it("shows no live incident from the end of the wind warning", () => {
    expect(shown("17:59").incidents).toHaveLength(1);
    expect(shown("18:00")).toMatchObject({ incidents: [], levels: [] });
  });

  it("counts the messages that arrived up to that time", () => {
    const count = (time: string): number => {
      const moment = momentAt(moments, at(time));
      return counts(moment.frames, moment.frames.length - 1).messages;
    };
    expect([count("11:58"), count("12:10"), count("13:10"), count("18:00")]).toEqual([0, 1, 4, 6]);
  });
});

describe("the time of the slider", () => {
  it("has the precision of one minute, also for a fraction of a second before the minute", () => {
    expect(minuteOf(at("13:10"))).toBe(at("13:10"));
    expect(minuteOf(at("13:10") - 0.25)).toBe(at("13:10"));
    expect(minuteOf(at("13:10") - 1000)).toBe(at("13:09"));
    expect(momentAt(moments, at("13:10") - 0.25).at).toBe(at("13:10"));
  });

  it("stays in the range", () => {
    expect(momentAt(moments, span.from - 1e9)).toBe(moments[0]);
    expect(momentAt(moments, span.to + 1e9)).toBe(moments.at(-1));
  });
});

describe("the words of a time", () => {
  const words = (time: string): { title: string; story: string } => momentWords(momentAt(moments, at(time)), at(time), STEPS.length);

  it("are the words of the step at the time of the step", () => {
    expect(words("12:20")).toEqual({ title: "Step 3 of 10: A flash flood", story: STEPS[2]!.story });
    expect(atStep(momentAt(moments, at("12:20")), at("12:20"))).toBe(true);
  });

  it("name the last step at each other time", () => {
    expect(words("12:30")).toEqual({ title: "After step 3 of 10: A flash flood", story: STEPS[2]!.story });
    expect(atStep(momentAt(moments, at("12:30")), at("12:30"))).toBe(false);
  });

  it("tell the cause of a change with no message", () => {
    expect(words("13:12")).toEqual({ title: "After step 5 of 10: The flood grows", story: "No message arrives at 13:10 UTC. The health of a source changes." });
    expect(words("18:05")).toEqual({ title: "After step 9 of 10: The all clear", story: "No message arrives at 18:00 UTC. A message expires, so its incident ends." });
  });
});
