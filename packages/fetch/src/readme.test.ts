/** The source of the README, as code that runs. The README has the text between the two marks, so its example stays true. */

import { readFileSync } from "node:fs";

import type { Transport } from "polite-crawler/api";
import { describe, expect, it } from "vitest";

// example-start
import type { FetchOutcome, FetchSignal, SourceId } from "@mark1russell7/alerts";
import { createDocumentReader, createRequester, parsedOr, type RequestPace } from "@mark1russell7/alerts-fetch";

const SOURCE = "river-levels" as SourceId;

interface RiverOptions {
  readonly pace: RequestPace;
  readonly transport: Transport;
  readonly userAgent: string;
}

function levelsOf(body: string): readonly unknown[] | undefined {
  try {
    const value: unknown = JSON.parse(body);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function createRiverFetch({ pace, transport, userAgent }: RiverOptions): (signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: SOURCE,
    pace,
    transport,
    baseUrl: "https://rivers.example",
    headers: { accept: "application/json", "user-agent": userAgent },
  });
  const reader = createDocumentReader<readonly unknown[]>(requester, { keep: "value" });
  return async (signal) => {
    const document = await reader.get({ path: "/levels.json", what: "the river levels", parse: ({ body }) => parsedOr(levelsOf(body)) }, signal);
    if (!document.ok) return document;
    const observations = document.value.map((level) => document.observation({ contentType: "application/json", body: JSON.stringify(level) }));
    return { ok: true, observations, complete: true };
  };
}
// example-end

import { testPace } from "./testing.ts";

const textOfFile = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");

describe("the source of the README", () => {
  const answers = (...bodies: readonly { readonly status: number; readonly body: string }[]): Transport => {
    const left = [...bodies];
    return async () => {
      const { status, body } = left.shift() ?? { status: 500, body: "" };
      return { status, statusText: "", headers: { etag: '"1"' }, body };
    };
  };

  it("has the same text as the code of this file", () => {
    const [, example = ""] = /\/\/ example-start\n([\s\S]*?)\/\/ example-end\n/u.exec(textOfFile("./readme.test.ts")) ?? [];
    expect(example).not.toBe("");
    expect(textOfFile("../README.md")).toContain(`\`\`\`ts\n${example}\`\`\`\n`);
  });

  it("gives one observation for each item, the kept document after a 304, and a failure for a bad body", async () => {
    const { pace } = testPace(Date.parse("2026-11-15T00:00:00Z"));
    const transport = answers({ status: 200, body: '[{"level":1},{"level":2}]' }, { status: 304, body: "" }, { status: 200, body: "[" });
    const fetch = createRiverFetch({ pace, transport, userAgent: "test" });
    const first = await fetch();
    expect(first.ok && first.observations.map(({ body }) => body)).toEqual(['{"level":1}', '{"level":2}']);
    const second = await fetch();
    expect(second.ok && second.observations.length).toBe(2);
    expect(await fetch()).toEqual({ ok: false, failure: { kind: "network", message: "truncated or malformed body: https://rivers.example/levels.json" } });
  });
});
