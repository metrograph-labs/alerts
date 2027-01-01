import { random, seedsFrom, type Random } from "@mark1russell7/rigor-generators";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ADDED_AREA_SPAN,
  eventSpan,
  formatVtec,
  formatVtecTime,
  mainVtec,
  NO_TIME,
  parseVtec,
  parseVtecTime,
  vtecEventKey,
  vtecKey,
  vtecKeys,
  vtecYear,
  type Vtec,
  type VtecClass,
} from "./vtec.ts";

/** The seeds of the property tests. `SEED=17` or `SEED=1-50` replays or widens a run. */
const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4, 5]);
const CASES = 400;

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const ALNUM = `${LETTERS}0123456789`;
const word = (draw: Random, alphabet: string, length: number): string =>
  Array.from({ length }, () => alphabet.charAt(draw.below(alphabet.length))).join("");

/** A time to the minute from 2000 to 2099, or no time. */
const time = (draw: Random): number | undefined =>
  draw.chance(0.2) ? undefined : Date.UTC(2000, 0, 1) + draw.below(100 * 365 * 24 * 60) * 60_000;

/** One VTEC value in the domain of `formatVtec`. */
function vtecOf(draw: Random): Vtec {
  const start = time(draw);
  const end = time(draw);
  return {
    productClass: draw.pick<VtecClass>(["O", "T", "E", "X"]),
    action: word(draw, LETTERS, 3),
    office: word(draw, ALNUM, 4),
    phenomenon: word(draw, LETTERS, 2),
    significance: word(draw, LETTERS, 1),
    eventNumber: draw.below(10_000),
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
  };
}

/**
 * A VTEC text whose times are real times, the zero time, or fields a little past their ranges: a
 * month to 19, a day to 39, an hour to 29 and a minute to 69. Thus part of the times are not real dates.
 */
function looseText(draw: Random): string {
  const two = (below: number): string => String(draw.below(below)).padStart(2, "0");
  const loose = (): string => {
    const choice = draw.next();
    if (choice < 0.1) return NO_TIME;
    if (choice < 0.55) return formatVtecTime(Date.UTC(2000, 0, 1) + draw.below(100 * 365 * 24 * 60) * 60_000);
    return `${two(100)}${two(20)}${two(40)}T${two(30)}${two(70)}Z`;
  };
  return formatVtec(vtecOf(draw)).replace(/\d{6}T\d{4}Z-\d{6}T\d{4}Z/, `${loose()}-${loose()}`);
}

describe("parseVtec", () => {
  it("reads each part of a P-VTEC string", () => {
    expect(parseVtec("/O.EXT.KCRP.FL.W.0029.261115T0300Z-261117T0700Z/")).toEqual({
      productClass: "O",
      action: "EXT",
      office: "KCRP",
      phenomenon: "FL",
      significance: "W",
      eventNumber: 29,
      start: Date.UTC(2026, 10, 15, 3, 0),
      end: Date.UTC(2026, 10, 17, 7, 0),
    });
  });

  it("gives no start for an event that already started", () => {
    const vtec = parseVtec("/O.CON.PAFG.BZ.W.0037.000000T0000Z-261115T1600Z/");
    expect(vtec?.start).toBeUndefined();
    expect(vtec?.end).toBe(Date.UTC(2026, 10, 15, 16, 0));
  });

  it("gives undefined for a text that is not P-VTEC", () => {
    expect(parseVtec("")).toBeUndefined();
    expect(parseVtec("/O.EXT.KCRP.FL.W.29.261115T0300Z-261117T0700Z/")).toBeUndefined();
    expect(parseVtec("/1.ROU.KCRP.FL.W.0029.261115T0300Z-261117T0700Z/")).toBeUndefined();
  });

  it("gives undefined for a time that is not a real date", () => {
    expect(parseVtec("/O.NEW.KTOP.TO.W.0001.261315T0300Z-261117T0700Z/")).toBeUndefined();
    expect(parseVtec("/O.NEW.KTOP.TO.W.0001.261115T0300Z-260230T0700Z/")).toBeUndefined();
  });

  it("does not throw for any text", () => {
    fc.assert(fc.property(fc.string(), (text) => parseVtec(text) === undefined || typeof parseVtec(text)?.office === "string"));
  });
});

describe("parseVtecTime", () => {
  it("gives undefined for the zero time, a bad form and a date that does not exist", () => {
    expect(parseVtecTime(NO_TIME)).toBeUndefined();
    expect(parseVtecTime("26111T0300Z")).toBeUndefined();
    expect(parseVtecTime("261315T0300Z")).toBeUndefined();
    expect(parseVtecTime("261131T0300Z")).toBeUndefined();
    expect(parseVtecTime("261115T2400Z")).toBeUndefined();
    expect(parseVtecTime("261115T0360Z")).toBeUndefined();
    expect(parseVtecTime("280229T0000Z")).toBe(Date.UTC(2028, 1, 29));
  });

  it("is the inverse of formatVtecTime", () => {
    expect(formatVtecTime(undefined)).toBe(NO_TIME);
    expect(formatVtecTime(Date.UTC(2027, 0, 2, 3, 4))).toBe("270102T0304Z");
  });
});

describe("formatVtec and parseVtec", () => {
  for (const seed of SEEDS) {
    it(`parseVtec(formatVtec(v)) is v (seed ${String(seed)})`, () => {
      const draw = random(seed);
      for (let index = 0; index < CASES; index += 1) {
        const vtec = vtecOf(draw);
        expect(parseVtec(formatVtec(vtec)), `seed ${String(seed)} case ${String(index)}`).toEqual(vtec);
      }
    });

    it(`formatVtec(parseVtec(s)) is s for each text that parses (seed ${String(seed)})`, () => {
      const draw = random(seed).fork("loose");
      let parsed = 0;
      for (let index = 0; index < CASES; index += 1) {
        const text = looseText(draw);
        const vtec = parseVtec(text);
        if (vtec === undefined) continue;
        parsed += 1;
        expect(formatVtec(vtec), `seed ${String(seed)} case ${String(index)}`).toBe(text);
      }
      // The loose times are real dates in part of the cases only. The test must see some of each.
      expect(parsed).toBeGreaterThan(0);
      expect(parsed).toBeLessThan(CASES);
    });
  }
});

describe("vtecYear", () => {
  const at = (text: string): number => Date.parse(text);
  const DAY = 86_400_000;

  it("gives the year of the sent time to a NEW with a start in the next year, as in the example of section 2.1.6", () => {
    expect(vtecYear({ sent: at("2025-12-31T21:00:00Z"), start: at("2026-01-02T00:00:00Z") })).toBe(2025);
  });

  it("gives the old year to a message that is sent in the new year, with a start in the old year", () => {
    const times = { sent: at("2026-01-01T03:00:00Z"), start: at("2025-12-31T22:00:00Z") };
    expect(vtecYear(times)).toBe(2025);
    expect(vtecYear({ ...times, action: "CON" })).toBe(2025);
  });

  it("gives the year of the sent time to a NEW with no start", () => {
    expect(vtecYear({ sent: at("2025-12-31T23:59:00Z") })).toBe(2025);
    expect(vtecYear({ sent: at("2026-01-01T00:00:00Z"), start: undefined })).toBe(2026);
  });

  it("gives no year to a CON on 1 January that tells nothing about its first message", () => {
    const con = { action: "CON", sent: at("2026-01-01T01:00:00Z") };
    expect(vtecYear(con)).toBeUndefined();
    // Its start in the new year is the start of an area, and the event is possibly older.
    expect(vtecYear({ ...con, start: at("2026-01-01T02:00:00Z") })).toBeUndefined();
    // A message of the same day in the new year is not the first message with certainty.
    expect(vtecYear({ ...con, named: [at("2026-01-01T00:10:00Z")], namesEach: true })).toBeUndefined();
  });

  it("gives the old year to a CON on 1 January that names a message of the old year", () => {
    const named = [at("2026-01-01T00:10:00Z"), at("2025-12-31T20:00:00Z")];
    expect(vtecYear({ action: "CON", sent: at("2026-01-01T01:00:00Z"), named })).toBe(2025);
    expect(vtecYear({ action: "CON", sent: at("2026-01-01T01:00:00Z"), named, namesEach: true })).toBe(2025);
  });

  it("gives the new year when each earlier message is named, and the oldest one is more than the added-area span after the new year", () => {
    const con = { action: "CON", sent: at("2026-01-20T00:00:00Z"), namesEach: true };
    expect(vtecYear({ ...con, named: [at("2026-01-13T00:00:00Z")] })).toBe(2026);
    expect(vtecYear({ ...con, named: [at("2026-01-12T00:00:00Z")] })).toBeUndefined();
    // A copy that names only its last message does not tell the time of the first one.
    expect(vtecYear({ ...con, named: [at("2026-01-19T00:00:00Z")], namesEach: false })).toBeUndefined();
  });

  it("gives no year when the list of named messages is possibly cut, as for the river floods of KMLB", () => {
    // On 30 December 2026, two flood warnings of KMLB had a first text of 18 November and an oldest reference of 30 November.
    const sent = at("2027-02-10T14:00:00Z");
    const named = Array.from({ length: 58 }, (_, index) => sent - (index + 1) * (DAY / 2));
    expect(vtecYear({ action: "EXT", sent, named, namesEach: true })).toBeUndefined();
    expect(vtecYear({ action: "EXT", sent: at("2027-06-01T14:00:00Z"), named, namesEach: true })).toBe(2027);
  });

  it("gives the year to a message with no named message when an event of its kind is too short for the old year", () => {
    const con = { action: "CON", sent: at("2026-01-09T00:00:00Z") };
    expect(vtecYear({ ...con, phenomenon: "FF" })).toBe(2026);
    expect(vtecYear({ ...con, phenomenon: "FF", sent: at("2026-01-06T00:00:00Z") })).toBeUndefined();
    expect(vtecYear({ ...con, phenomenon: "WS" })).toBeUndefined();
    expect(vtecYear({ ...con, phenomenon: "WS", sent: at("2026-02-16T00:00:00Z") })).toBe(2026);
    expect(vtecYear({ ...con, phenomenon: "FL", sent: at("2026-05-04T00:00:00Z") })).toBeUndefined();
    expect(vtecYear({ ...con, phenomenon: "FL", sent: at("2026-05-12T00:00:00Z") })).toBe(2026);
    // With no phenomenon, the event is possibly a river flood.
    expect(vtecYear({ ...con, sent: at("2026-05-04T00:00:00Z") })).toBeUndefined();
  });

  it("gives no year to an area that an event adds in the first 12 days of a year, with no named message", () => {
    for (const action of ["EXA", "EXB"]) {
      expect(vtecYear({ action, sent: at("2026-01-12T00:00:00Z"), namesEach: true })).toBeUndefined();
      expect(vtecYear({ action, sent: at("2026-01-14T00:00:00Z"), namesEach: true })).toBe(2026);
      // The same message in a copy that names no message, or only one message.
      expect(vtecYear({ action, sent: at("2026-01-14T00:00:00Z") })).toBe(2026);
    }
  });

  /** A time to the minute from 2000 to 2099. Half of the times are less than three days from a new year. */
  const instant = fc.oneof(
    fc.integer({ min: 0, max: 100 * 365 * 24 * 60 }).map((minutes) => Date.UTC(2000, 0, 1) + minutes * 60_000),
    fc.tuple(fc.integer({ min: 2001, max: 2099 }), fc.integer({ min: -3 * 24 * 60, max: 3 * 24 * 60 })).map(([year, minutes]) => Date.UTC(year, 0, 1) + minutes * 60_000),
  );
  const yearOf = (time: number): number => new Date(time).getUTCFullYear();

  it("gives a NEW the earlier of the year of the sent time and the year of the start", () => {
    fc.assert(
      fc.property(instant, fc.option(instant, { nil: undefined }), (sent, start) => {
        expect(vtecYear({ sent, start })).toBe(Math.min(yearOf(sent), yearOf(start ?? sent)));
      }),
    );
  });

  /**
   * One event as a list of its messages, with the spans of the measured events. The area of the last message joins the
   * event less than 12 days after the first message. The event has a message at least each nine days, and the list of
   * references has the messages of the last 30 days.
   */
  const events = fc
    .record({
      first: instant,
      phenomenon: fc.constantFrom("FL", "FF", "TO", "WS", "SU", undefined),
      joined: fc.integer({ min: 0, max: ADDED_AREA_SPAN - 1 }),
      steps: fc.array(fc.oneof(fc.integer({ min: 60_000, max: DAY }), fc.integer({ min: 60_000, max: 9 * DAY })), { maxLength: 60 }),
      started: fc.option(fc.integer({ min: 0, max: 5 * DAY }), { nil: undefined }),
    })
    .map(({ first, phenomenon, joined, steps, started }) => {
      const chain = steps.reduce((times, step) => [...times, (times.at(-1) ?? 0) + step], [first + joined]).filter((time) => time - first <= eventSpan(phenomenon));
      const sent = chain.at(-1) ?? first;
      const named = chain.slice(0, -1).filter((time) => time > sent - 30 * DAY);
      return { first, phenomenon, sent, named, start: started === undefined ? undefined : first + started };
    });

  it("never gives a wrong year to a later message of an event, and gives the year when a named message has it", () => {
    let known = 0;
    let unknown = 0;
    fc.assert(
      fc.property(events, fc.boolean(), ({ first, phenomenon, sent, named, start }, namesEach) => {
        const action = named.length === 0 ? "EXA" : "CON";
        const year = vtecYear({ action, phenomenon, sent, start, named: namesEach ? named : named.slice(-1), namesEach });
        if (year === undefined) unknown += 1;
        else known += 1;
        if (year !== undefined) expect(year).toBe(yearOf(first));
        if (namesEach && named.some((time) => yearOf(time) < yearOf(sent))) expect(year).toBe(yearOf(first));
      }),
      { numRuns: 2_000 },
    );
    // The test must see some of each.
    expect(known).toBeGreaterThan(100);
    expect(unknown).toBeGreaterThan(100);
  });
});

describe("vtecKey", () => {
  const sent = Date.UTC(2025, 11, 31, 22, 0);

  it("takes the year of the sent time when the start is in the next year", () => {
    const vtec = parseVtec("/O.NEW.KTOP.WS.W.0003.260101T0600Z-260102T0000Z/") as Vtec;
    expect(vtecKey(vtec, sent)).toEqual({ system: "vtec", id: "KTOP.WS.W.0003.2025" });
  });

  it("takes the year from the sent time when the event already started", () => {
    const vtec = parseVtec("/O.CON.KTOP.WS.W.0003.000000T0000Z-260102T0000Z/") as Vtec;
    expect(vtecKey(vtec, sent)).toEqual({ system: "vtec", id: "KTOP.WS.W.0003.2025" });
  });

  it("takes the year of the start when the start is in the year before the sent time", () => {
    const vtec = parseVtec("/O.EXT.KTOP.WS.W.0003.251231T2300Z-260102T0000Z/") as Vtec;
    expect(vtecKey(vtec, Date.UTC(2026, 0, 1, 2, 0))).toEqual({ system: "vtec", id: "KTOP.WS.W.0003.2025" });
  });

  it("takes the year from the named messages, and gives no key when no message tells the year", () => {
    const vtec = parseVtec("/O.CON.KTOP.WS.W.0003.000000T0000Z-260102T0000Z/") as Vtec;
    const later = Date.UTC(2026, 0, 1, 2, 0);
    expect(vtecKey(vtec, later, { named: [sent] })).toEqual({ system: "vtec", id: "KTOP.WS.W.0003.2025" });
    expect(vtecKey(vtec, later)).toBeUndefined();
  });
});

describe("vtecKeys", () => {
  const sent = Date.UTC(2026, 10, 15);
  const parse = (...texts: string[]): Vtec[] => texts.map((text) => parseVtec(text) as Vtec);
  const warning = "/O.NEW.KTOP.WS.W.0004.261115T0000Z-261115T1200Z/";

  it("gives the key of each operational event one time, in the order of the strings", () => {
    const upgrade = "/O.UPG.KTOP.WS.A.0002.261115T0000Z-261115T1200Z/";
    expect(vtecKeys(parse(upgrade, warning, warning), sent).map((key) => key.id)).toEqual(["KTOP.WS.A.0002.2026", "KTOP.WS.W.0004.2026"]);
  });

  it.each([
    ["a test", "/T.NEW.KTOP.TO.W.0009.261115T0000Z-261115T0100Z/"],
    ["an experiment", "/E.NEW.KTOP.TO.W.0009.261115T0000Z-261115T0100Z/"],
    ["an experiment in an operational message", "/X.NEW.KTOP.TO.W.0009.261115T0000Z-261115T0100Z/"],
    ["a routine statement of a river", "/O.ROU.KTOP.FL.S.0000.000000T0000Z-000000T0000Z/"],
    ["the event number 0", "/O.NEW.KTOP.FL.W.0000.261115T0000Z-261115T0100Z/"],
  ])("gives no key for %s", (_what, text) => {
    expect(parse(text)).toEqual([expect.objectContaining({ office: "KTOP" })]);
    expect(vtecKeys(parse(text, warning), sent).map((key) => key.id)).toEqual(["KTOP.WS.W.0004.2026"]);
  });

  it("gives no key for a sent time that is no time, and passes the named messages on", () => {
    expect(vtecKeys(parse(warning), Number.NaN)).toEqual([]);
    const later = parse("/O.CON.KTOP.WS.W.0003.000000T0000Z-260102T0000Z/");
    const newYear = Date.UTC(2026, 0, 1, 2);
    expect(vtecKeys(later, newYear)).toEqual([]);
    expect(vtecKeys(later, newYear, { named: [Date.UTC(2025, 11, 31, 22)] }).map((key) => key.id)).toEqual(["KTOP.WS.W.0003.2025"]);
  });
});

describe("vtecEventKey", () => {
  it("gives the key of vtecKey from the parts of the event", () => {
    const vtec = parseVtec("/O.NEW.KEWX.FF.W.0108.261108T1923Z-261108T2315Z/") as Vtec;
    const key = vtecEventKey({ office: "KEWX", phenomenon: "FF", significance: "W", eventNumber: 108, year: 2026 });
    expect(key).toEqual({ system: "vtec", id: "KEWX.FF.W.0108.2026" });
    expect(vtecKey(vtec, Date.UTC(2026, 10, 8, 19, 23))).toEqual(key);
  });
});

describe("mainVtec", () => {
  const parse = (text: string): Vtec => parseVtec(text) as Vtec;
  const cancel = parse("/O.CAN.KTOP.WS.A.0002.000000T0000Z-261115T1200Z/");
  const upgrade = parse("/O.UPG.KTOP.WS.A.0002.000000T0000Z-261115T1200Z/");
  const warning = parse("/O.NEW.KTOP.WS.W.0004.261115T0000Z-261115T1200Z/");
  const test = parse("/T.NEW.KTOP.TO.W.9999.261115T0000Z-261115T0100Z/");

  it("chooses the first operational VTEC that does not close its event", () => {
    expect(mainVtec([upgrade, warning])).toBe(warning);
    expect(mainVtec([test, cancel, warning])).toBe(warning);
  });

  it("gives the first operational VTEC when each one closes its event", () => {
    expect(mainVtec([cancel, upgrade])).toBe(cancel);
  });

  it("does not choose a routine statement, which names no event", () => {
    const routine = parse("/O.ROU.KTOP.FL.S.0000.000000T0000Z-000000T0000Z/");
    expect(mainVtec([routine, warning])).toBe(warning);
    expect(mainVtec([routine])).toBeUndefined();
  });

  it("gives undefined with no operational VTEC", () => {
    expect(mainVtec([test])).toBeUndefined();
    expect(mainVtec([])).toBeUndefined();
  });
});
