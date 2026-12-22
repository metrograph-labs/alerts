import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { ONLY_COPY, type CopySettings, type SourceProcedures, type Watch } from "@mark1russell7/alerts";
import { NWR_FREQUENCIES } from "@mark1russell7/alerts-source-nwr";
import type { ReceiverChild, StartProgram } from "@mark1russell7/alerts-source-nwr/receiver";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { weatherRadioProblems, weatherRadioSource } from "./weather-radio.ts";

const AT = Date.parse("2026-11-25T17:00:30Z");
// A made-up header in the form of 47 CFR 11.31. The sender is a made-up station.
const WEEKLY = "ZCZC-WXR-RWT-029095-029037+0015-3291700-KXYZ/NWS-";
const RADIO: CopySettings = { ...ONLY_COPY, weatherRadio: { frequency: 162_550_000, coverage: ["029095", "029037"], ppm: -3 } };
const WATCH = { person: "one", places: [], interests: [] } as unknown as Watch;

/** A fake process: three streams, and an exit at a stop. */
class FakeChild extends EventEmitter implements ReceiverChild {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly command: string;
  readonly args: readonly string[];
  stopped = false;
  constructor(command: string, args: readonly string[]) {
    super();
    this.command = command;
    this.args = args;
  }
  kill(): boolean {
    this.stopped = true;
    queueMicrotask(() => this.emit("exit", null, "SIGTERM"));
    return true;
  }
}

/** This function gives a fake start of the programs and the list of each process that it started. */
function programs(): { readonly start: StartProgram; readonly children: FakeChild[] } {
  const children: FakeChild[] = [];
  return {
    children,
    start: (command, args) => {
      const child = new FakeChild(command, args);
      children.push(child);
      return child;
    },
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** This function makes the source of a copy with the field. */
function radio(start: StartProgram, clock = fakeWallClock(AT)): SourceProcedures {
  const source = weatherRadioSource(RADIO, { clock, start });
  if (source === undefined) throw new Error("The copy has no source of the weather radio.");
  return source;
}

describe("the source of the weather radio of a copy", () => {
  it("has no source for a copy with no field, and starts no program before the first fetch", async () => {
    const { start, children } = programs();
    expect(weatherRadioSource(ONLY_COPY, { clock: fakeWallClock(AT), start })).toBeUndefined();
    const source = radio(start);
    expect(source.describe().coverage).toEqual([
      { type: "code", system: "same", code: "029095" },
      { type: "code", system: "same", code: "029037" },
    ]);
    await source.close?.();
    expect(children).toEqual([]);
  });

  it("starts the receiver at the first fetch, gives each header that the decoder writes, and stops the programs at its close", async () => {
    const { start, children } = programs();
    const clock = fakeWallClock(AT);
    const source = radio(start, clock);
    expect(await source.fetch({ watch: WATCH })).toEqual({ ok: true, observations: [], complete: true });
    expect(children.map((child) => child.command)).toEqual(["rtl_fm", "multimon-ng"]);
    expect(children[0]?.args).toEqual(["-f", "162550000", "-M", "fm", "-s", "22050", "-E", "dc", "-p", "-3", "-"]);
    children[1]?.stdout.write(`EAS: ${WEEKLY}\n`);
    await tick();
    await clock.advance(60_000);
    const heard = await source.fetch({ watch: WATCH });
    expect(heard.ok && heard.observations.map((observation) => observation.body)).toEqual([WEEKLY]);
    // The second fetch starts no new program.
    expect(children).toHaveLength(2);
    await source.close?.();
    expect(children.every((child) => child.stopped)).toBe(true);
    expect(await source.fetch({ watch: WATCH })).toMatchObject({ ok: false, failure: { message: "the receiver of the radio is closed" } });
    expect(children).toHaveLength(2);
  });

  it("fails with the reason of the stop when the host does not have a program, and hears again after the restart", async () => {
    const { start, children } = programs();
    const clock = fakeWallClock(AT);
    const source = radio(start, clock);
    await source.fetch({ watch: WATCH });
    children[1]?.emit("error", new Error("spawn multimon-ng ENOENT"));
    await tick();
    expect(await source.fetch({ watch: WATCH })).toEqual({
      ok: false,
      failure: { kind: "network", message: "the decoder of the radio does not run: multimon-ng did not start or failed: spawn multimon-ng ENOENT" },
    });
    // The first wait of the backoff is 5 seconds or less.
    await clock.advance(5_000);
    expect(children).toHaveLength(4);
    expect(await source.fetch({ watch: WATCH })).toMatchObject({ ok: true });
    await source.close?.();
  });

  it("starts no program when the close comes before the end of the load of the receiver", async () => {
    const { start, children } = programs();
    const source = radio(start);
    const fetched = source.fetch({ watch: WATCH });
    await source.close?.();
    await fetched;
    expect(children).toEqual([]);
  });
});

describe("weatherRadioProblems", () => {
  it("passes each channel of the weather radio, and refuses each other frequency with no code of a county", () => {
    expect(weatherRadioProblems(ONLY_COPY)).toEqual([]);
    for (const frequency of NWR_FREQUENCIES) expect(weatherRadioProblems({ ...ONLY_COPY, weatherRadio: { frequency, coverage: ["029095"] } })).toEqual([]);
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_000_000_000 }).filter((hertz) => !NWR_FREQUENCIES.includes(hertz)), (frequency) => {
        const [problem, ...more] = weatherRadioProblems({ ...ONLY_COPY, weatherRadio: { frequency, coverage: ["029095"] } });
        expect(problem).toMatch(/^The file copy\.json: the field weatherRadio: The frequency \d+ Hz is not a channel/u);
        expect(problem).not.toContain("029095");
        expect(more).toEqual([]);
      }),
    );
  });
});
