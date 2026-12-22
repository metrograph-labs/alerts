import { describe, expect, it } from "vitest";
import { BENCH_MAX_DELAY_MS, benchRecord, benchReport, judgeBench, readBenchRecord, type BenchLine } from "./bench.ts";
import { weeklyTestHeader } from "./same-audio.test-helpers.ts";

const AT = Date.parse("2026-12-23T18:00:00Z");
const HEADER = weeklyTestHeader(AT, ["029095", "029037"]);
const TORNADO = "ZCZC-WXR-TOR-029095-129037+0045-3571800-KXYZ/NWS-";
// The lines of a real message: three copies one second apart, then the end of the message.
const message = (header: string, at: number): BenchLine[] => [...[0, 1, 2].map((i) => ({ at: at + i * 1000, text: `EAS (part): ${header}` })), { at: at + 8000, text: "EAS: NNNN" }];
const LATER = AT + 60_000;

describe("the judge of the bench of the receiver", () => {
  it("passes at a weekly test, and tells its delay and its counties", async () => {
    const result = await judgeBench([{ at: AT, text: "Enabled demodulators: EAS" }, ...message(HEADER, AT + 20_000)], LATER);
    expect(result).toEqual({ pass: true, tests: [{ header: HEADER, heard: AT + 20_000, delay: 20_000, counties: ["029095", "029037"] }], others: [], headerLines: 3 });
    expect(benchReport(result)).toContain("The bench passed.");
    expect(benchReport(result)).toContain("Counties: 029095, 029037.");
  });

  it("fails with no line, with no header, and with a warning that is not a test", async () => {
    expect((await judgeBench([], LATER)).reason).toBe("The decoder wrote no line.");
    expect((await judgeBench([{ at: AT, text: "Enabled demodulators: EAS" }], LATER)).reason).toBe("The decoder heard no header.");
    const warning = await judgeBench(message(TORNADO, AT), LATER);
    expect(warning).toMatchObject({ pass: false, others: [TORNADO], reason: "The decoder heard headers, and none is a weekly or a monthly test." });
  });

  it("fails at copies that do not agree, and tells the antenna as the cause", async () => {
    const broken = ["ZCZC-WXR-R", "ZCZC-WX", "ZCZC-WXR-RWT-0290"].map((text, i) => ({ at: AT + i * 1000, text: `EAS (part): ${text}` }));
    const result = await judgeBench(broken, LATER);
    expect(result).toMatchObject({ pass: false, tests: [], headerLines: 3 });
    expect(result.reason).toMatch(/^The decoder heard parts of headers/u);
  });

  it("fails when the clock of the host is wrong", async () => {
    const late = AT + BENCH_MAX_DELAY_MS + 1000;
    expect((await judgeBench(message(HEADER, late), late + 60_000)).reason).toMatch(/clock of the host/u);
  });

  it("reads its own record file, and refuses a line that is not a record", () => {
    const lines = message(HEADER, AT);
    expect(readBenchRecord(lines.map(benchRecord).join(""))).toEqual(lines);
    for (const row of ["not json", "null", '{"at":"no time","text":"x"}', '{"at":"2026-12-23T18:00:00Z"}']) expect(() => readBenchRecord(`\n${row}\n`)).toThrow("The line 2 of the record");
  });
});
