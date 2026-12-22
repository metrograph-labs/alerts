/**
 * The judge of the bench test of the receiver with a real dongle. The bench script records each line of the decoder with
 * its time. The judge puts the record through the real source, and it passes when the source gives a weekly or a monthly
 * test of the transmitter. A record of a file and the lines of a running receiver get the same judge.
 *
 * The root of the package does not export it. The judge has no clock and no I/O.
 */

import type { Instant } from "@mark1russell7/alerts";
import { parseSameHeader } from "@mark1russell7/alerts-format-nws";
import { testIssuedAt } from "./check.ts";
import { createLineFeed } from "./feed.ts";
import { createNwrSource } from "./index.ts";
import { readDecoderLine } from "./lines.ts";

/** One line of the record: the time and the text of a line of the decoder. */
export interface BenchLine {
  readonly at: Instant;
  readonly text: string;
}

/** One test that the bench heard. */
export interface BenchTest {
  readonly header: string;
  readonly heard: Instant;
  /** The time from the issue of the test to its receipt, in milliseconds. */
  readonly delay: number;
  /** The SAME codes of the counties of the test. The owner compares them with the field `coverage` of the copy. */
  readonly counties: readonly string[];
}

/** The result of the bench. */
export interface BenchResult {
  readonly pass: boolean;
  /** The reason of a failure. A pass has no reason. */
  readonly reason?: string;
  readonly tests: readonly BenchTest[];
  /** The other headers: a real warning or a statement of the station. */
  readonly others: readonly string[];
  /** The count of the lines of the record that have a header. A bad signal gives headers, and none of them is complete. */
  readonly headerLines: number;
}

/** The largest delay of a test that the bench accepts. A header has whole minutes, and a relay of a station adds some minutes. */
export const BENCH_MAX_DELAY_MS: number = 15 * 60_000;

/** This function gives the line of the record file for one line of the decoder. */
export function benchRecord(line: BenchLine): string {
  return `${JSON.stringify({ at: new Date(line.at).toISOString(), text: line.text })}\n`;
}

/** This function reads the text of a record file. A line that is not a record throws an `Error` with its number. */
export function readBenchRecord(text: string): BenchLine[] {
  return text.split(/\r?\n/u).flatMap((row, index): BenchLine[] => {
    if (row.trim() === "") return [];
    const wrong = new Error(`The line ${String(index + 1)} of the record is not a record of the bench.`);
    let value: unknown;
    try {
      value = JSON.parse(row);
    } catch {
      throw wrong;
    }
    if (typeof value !== "object" || value === null || !("at" in value) || !("text" in value) || typeof value.at !== "string" || typeof value.text !== "string") throw wrong;
    const at = Date.parse(value.at);
    if (Number.isNaN(at)) throw wrong;
    return [{ at, text: value.text }];
  });
}

/** This function judges the lines of a bench at the time `now`. */
export async function judgeBench(lines: readonly BenchLine[], now: Instant): Promise<BenchResult> {
  const feed = createLineFeed(Math.max(1, lines.length));
  feed.start(lines[0]?.at ?? now);
  for (const { text, at } of lines) feed.add(text, at);
  const headerLines = lines.filter(({ text }) => readDecoderLine(text)?.kind === "header").length;
  const outcome = await createNwrSource({ feed, clock: { now: () => now }, coverage: [] }).fetch({ watch: { places: [] } });
  // The feed of the judge runs, thus the fetch does not fail.
  const observations = outcome.ok ? outcome.observations : [];
  const tests = new Map<string, BenchTest>();
  const others = new Set<string>();
  for (const observation of observations) {
    const issued = testIssuedAt(observation);
    if (issued === undefined) others.add(observation.body);
    else if (!tests.has(observation.body)) tests.set(observation.body, { header: observation.body, heard: observation.fetched, delay: observation.fetched - issued, counties: parseSameHeader(observation.body)?.locations.map(String) ?? [] });
  }
  const heard = [...tests.values()];
  const good = heard.some((test) => Math.abs(test.delay) <= BENCH_MAX_DELAY_MS);
  const reason = good
    ? undefined
    : heard.length > 0
      ? "The time of each test is more than 15 minutes from the clock of the host. Examine the clock of the host."
      : lines.length === 0
        ? "The decoder wrote no line."
        : headerLines === 0
          ? "The decoder heard no header."
          : others.size > 0
            ? "The decoder heard headers, and none is a weekly or a monthly test."
            : "The decoder heard parts of headers, and no header was complete. Examine the antenna, the channel and the frequency error.";
  return { pass: good, ...(reason === undefined ? {} : { reason }), tests: heard, others: [...others], headerLines };
}

/** This function gives the report of a bench in Markdown. */
export function benchReport(result: BenchResult): string {
  const rows = result.tests.map((test) => `- Test \`${test.header}\`, heard at ${new Date(test.heard).toISOString()}, ${String(Math.round(test.delay / 60_000))} min after its issue. Counties: ${test.counties.join(", ") || "none"}.`);
  return [
    `The bench ${result.pass ? "passed" : "failed"}.${result.reason === undefined ? "" : ` ${result.reason}`}`,
    "",
    ...rows,
    ...result.others.map((header) => `- Other header \`${header}\``),
    `- Lines with a header: ${String(result.headerLines)}`,
    "",
  ].join("\n");
}
