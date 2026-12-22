import { DISALLOW_ALL, parseRobots, unreachableRobots, type Robots } from "polite-crawler/robots";
import { describe, expect, it } from "vitest";

import type { Source } from "./atlas.ts";
import { readAtlas } from "./read.ts";
import { checkRobots, plannedPaths, robotsText } from "./robots.ts";

const TOKEN = "alerts";

/** This function gives a source with the fields that the check reads. */
const source = (id: string, url: string, decision: Source["decision"] = "plan"): Source => ({ id, url, decision }) as Source;

/** This function gives a reader over a table of robots.txt files, and the origins that the check asked for. */
function reader(files: Readonly<Record<string, Robots>>): { read: (origin: string) => Promise<Robots>; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    read: (origin) => {
      asked.push(origin);
      const robots = files[origin];
      return robots === undefined ? Promise.reject(new Error("connect ECONNREFUSED")) : Promise.resolve(robots);
    },
  };
}

describe("the planned paths", () => {
  it("keep only the planned sources, by origin", () => {
    const paths = plannedPaths([source("a", "https://one.example/x"), source("b", "https://one.example/y"), source("c", "https://two.example/"), source("d", "https://three.example/", "later")]);
    expect([...paths.keys()]).toEqual(["https://one.example", "https://two.example"]);
    expect(paths.get("https://one.example")?.map((path) => path.source)).toEqual(["a", "b"]);
  });

  it("hold each planned source of the committed atlas", () => {
    const { sources } = readAtlas();
    const planned = sources.filter(({ decision }) => decision === "plan");
    expect(planned.length).toBeGreaterThan(0);
    expect([...plannedPaths(sources).values()].flat()).toHaveLength(planned.length);
  });
});

describe("the robots check", () => {
  it("reads each origin one time and finds the path that a rule forbids", async () => {
    const { read, asked } = reader({ "https://one.example": parseRobots("User-agent: *\nDisallow: /api/\n") });
    const report = await checkRobots([source("api", "https://one.example/api/records?limit=5"), source("file", "https://one.example/data.csv")], read, TOKEN);
    expect(asked).toEqual(["https://one.example"]);
    expect(report).toEqual({
      sources: 2,
      origins: 1,
      permitted: 1,
      refused: [{ source: "api", url: "https://one.example/api/records?limit=5", rule: "/api/", line: 2 }],
      unread: [],
    });
  });

  it("compares the query of the path too", async () => {
    const { read } = reader({ "https://one.example": parseRobots("User-agent: *\nDisallow: /*?format=\n") });
    const { refused } = await checkRobots([source("query", "https://one.example/feed?format=json")], read, TOKEN);
    expect(refused.map((path) => path.source)).toEqual(["query"]);
  });

  it("obeys the group of its own token before the group of all agents", async () => {
    const { read } = reader({ "https://one.example": parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: alerts\nAllow: /\n") });
    expect((await checkRobots([source("own", "https://one.example/feed")], read, TOKEN)).refused).toEqual([]);
  });

  it("gives an origin with no answer as unread, not as a refusal", async () => {
    const { read } = reader({ "https://down.example": unreachableRobots("status 503"), "https://shut.example": DISALLOW_ALL });
    const report = await checkRobots([source("down", "https://down.example/a"), source("dead", "https://dead.example/a"), source("shut", "https://shut.example/a")], read, TOKEN);
    expect(report.unread).toEqual([
      { origin: "https://down.example", reason: "status 503", sources: ["down"] },
      { origin: "https://dead.example", reason: "connect ECONNREFUSED", sources: ["dead"] },
    ]);
    expect(report.refused.map((path) => path.source)).toEqual(["shut"]);
    expect(report.permitted).toBe(0);
  });

  it("names each refusal and each unread origin in the text", async () => {
    const { read } = reader({ "https://one.example": parseRobots("User-agent: *\nDisallow: /api/\n") });
    const text = robotsText(await checkRobots([source("api", "https://one.example/api/x"), source("dead", "https://dead.example/a")], read, TOKEN));
    expect(text).toContain("- `api`: https://one.example/api/x (rule `/api/`, line 2)");
    expect(text).toContain("- https://dead.example: connect ECONNREFUSED (`dead`)");
  });
});
