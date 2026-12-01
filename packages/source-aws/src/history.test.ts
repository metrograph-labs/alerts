import { describe, expect, it } from "vitest";
import { HISTORY_HOST, HISTORY_PATH, hostSpans, readHealthHistory, spansOf } from "./index.ts";

// Each event is made up. It has the structure of an event of the history file, not the text of a real event.
const T = 1_780_000_000;
const ms = (seconds: number): number => seconds * 1000;
function event(arn: string, log: readonly (readonly [number, number | string])[], summary = "Made-up event"): unknown {
  return { summary, arn, status: "1", date: String(log[0]?.[0] ?? 0), event_log: log.map(([at, status]) => ({ message: "Made up.", summary, status: String(status), timestamp: at })) };
}

const FILE = JSON.stringify({
  "ec2-zz-north-1": [event("arn:made-up:1", [[T, 1], [T + 3600, 2], [T + 5400, 2], [T + 7200, 1], [T + 9000, 0]])],
  "multipleservices-zz-north-1": [event("arn:made-up:2", [[T + 100_000, 1], [T + 103_600, 3]])],
  cloudfront: [event("arn:made-up:3", [[T, 2], [T + 600, 0]])],
  "s3-zz-south-2": [event("arn:made-up:4", [[T, 3], [T + 600, 0]]), { summary: "No log", arn: "arn:made-up:5" }],
  "internetconnectivity-zz-south-2": [event("arn:made-up:6", [[T, 1]], "[RESOLVED] Made-up event")],
});

describe("readHealthHistory (AL-271)", () => {
  it("reads the service, the region and the spans of each level of each event, and counts the events that it skips", () => {
    const history = readHealthHistory(FILE);
    expect(history?.listed).toBe(6);
    expect(history?.skipped).toBe(1);
    expect(history?.events.map((each) => [each.arn, each.service, each.region])).toEqual([
      ["arn:made-up:1", "ec2", "zz-north-1"],
      ["arn:made-up:2", "multipleservices", "zz-north-1"],
      ["arn:made-up:3", "cloudfront", undefined],
      ["arn:made-up:4", "s3", "zz-south-2"],
      ["arn:made-up:6", "internetconnectivity", "zz-south-2"],
    ]);
    // An event with the mark of the resolve and no update of level 0 ends at its last update.
    expect(history?.events[4]?.spans).toEqual([{ level: 1, start: ms(T), end: ms(T) }]);
    expect(history?.events[0]?.spans).toEqual([
      { level: 1, start: ms(T), end: ms(T + 3600) },
      { level: 2, start: ms(T + 3600), end: ms(T + 7200) },
      { level: 1, start: ms(T + 7200), end: ms(T + 9000) },
    ]);
    // An event with no resolve has not ended: its last span has no end.
    expect(history?.events[1]?.spans).toEqual([
      { level: 1, start: ms(T + 100_000), end: ms(T + 103_600) },
      { level: 3, start: ms(T + 103_600), end: undefined },
    ]);
  });

  it("gives undefined for a body that is not a JSON object of lists", () => {
    expect(readHealthHistory("<html>An error</html>")).toBeUndefined();
    expect(readHealthHistory("[1, 2]")).toBeUndefined();
    expect(readHealthHistory('{"ec2-zz-north-1": 3}')).toBeUndefined();
    expect(readHealthHistory("{}")).toEqual({ listed: 0, skipped: 0, events: [] });
    expect(`https://${HISTORY_HOST}${HISTORY_PATH}`).toBe("https://history-events-us-east-1-prod.s3.amazonaws.com/historyevents.json");
  });

  it("orders the updates by time and leaves out an update with no level", () => {
    expect(spansOf([{ at: 30, level: 0 }, { at: 10, level: 2 }, { at: 20, level: 3 }])).toEqual([
      { level: 2, start: 10, end: 20 },
      { level: 3, start: 20, end: 30 },
    ]);
    expect(spansOf([{ at: 10, level: 1 }, { at: 20, level: 2 }], true)).toEqual([
      { level: 1, start: 10, end: 20 },
      { level: 2, start: 20, end: 20 },
    ]);
  });
});

describe("hostSpans (AL-271)", () => {
  const spans = [
    { level: 1, start: 0, end: 10 },
    { level: 2, start: 10, end: 20 },
    { level: 3, start: 20, end: undefined },
  ];
  it("counts the network and many services at each level, EC2 from the level degraded, and no other service", () => {
    expect(hostSpans({ service: "internetconnectivity", spans })).toEqual(spans);
    expect(hostSpans({ service: "multipleservices", spans })).toEqual(spans);
    expect(hostSpans({ service: "ec2", spans })).toEqual(spans.slice(1));
    expect(hostSpans({ service: "s3", spans })).toEqual([]);
    expect(hostSpans({ service: "cloudfront", spans })).toEqual([]);
  });
});
