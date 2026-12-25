import { describe, expect, it } from "vitest";
import { installedScalePoints, SCALE_LEVELS, SCALE_LINE_FILE, scalePointOf, scalePoints, scaleRead } from "./scale-line.ts";

const MIB = 1_048_576;

// Made-up holds in the format of the line file. The file of the capacity package gives the real holds.
const hold = (value: number, binding: string): object => ({ hold: value, low: value, estimate: value + 5, binding, end: 3000, extrapolated: false });
const FILE = {
  format: "capacity-line/1",
  points: [
    { instance: "large", cpu: 2, memory: 1000 * MIB, heap: 500 * MIB, holds: { persons: hold(2000, "heap"), feeds: hold(9000, "heap"), incidents: hold(1000, "memory") } },
    { instance: "small", cpu: 0.25, memory: 600 * MIB, heap: 500 * MIB, holds: { persons: hold(200, "cpu"), feeds: hold(4000, "memory"), incidents: hold(900, "cpu") } },
  ],
};
const POINTS = scalePoints(FILE);
const SMALL = { cpu: 2, memory: 960 * MIB };

describe("the scale line of a copy", () => {
  it("reads the points, the smallest first, and no point of another format or a point with a bad size", () => {
    expect(POINTS.map((point) => point.instance)).toEqual(["small", "large"]);
    expect(POINTS[0]!.holds.persons).toEqual({ hold: 200, binding: "cpu" });
    expect(scalePoints({ ...FILE, format: "capacity-line/2" })).toEqual([]);
    expect(scalePoints({ ...FILE, points: [{ ...FILE.points[0], memory: "1 GB" }] })).toEqual([]);
    expect(scalePoints(undefined)).toEqual([]);
  });

  it("takes the largest instance that fits in the memory and the processors of the host", () => {
    expect(scalePointOf(SMALL, POINTS)?.instance).toBe("small");
    expect(scalePointOf({ cpu: 8, memory: 32_000 * MIB }, POINTS)?.instance).toBe("large");
    expect(scalePointOf({ cpu: 1, memory: 32_000 * MIB }, POINTS)?.instance).toBe("small");
    expect(scalePointOf({ cpu: 8, memory: 500 * MIB }, POINTS)).toBeUndefined();
  });

  it("warns for each level above its hold, and not at the hold", () => {
    expect(scaleRead({ persons: 200, feeds: 4000, incidents: 900 }, SMALL, POINTS).warnings).toEqual([]);
    const { warnings } = scaleRead({ persons: 201, feeds: 10, incidents: 901 }, SMALL, POINTS);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toBe("This copy has 201 persons, more than the 200 that one copy holds on the instance small. The first limit is cpu.");
    expect(warnings[1]).toContain("901 open incidents, more than the 900");
  });

  it("leaves out a level with no value, and tells a heap limit below the heap of the measure", () => {
    const read = scaleRead({ persons: 2 }, { ...SMALL, heapLimit: 448 * MIB }, POINTS);
    expect(read.text).toBe("The scale line of this copy comes from the instance small: 2 of 200 persons. The heap limit of this copy is 448 MiB, below the 500 MiB of the measure. Thus its real limit can be lower.");
    expect(scaleRead({ persons: 2 }, { ...SMALL, heapLimit: 500 * MIB }, POINTS).text).not.toContain("heap limit");
  });

  it("gives no warning and a clear text with no line file and with no instance for the host", () => {
    expect(scaleRead({ persons: 1e6 }, SMALL, [])).toEqual({ warnings: [], text: "The installed capacity package has no scale line. This copy does not compare its persons, feeds and incidents with a limit." });
    expect(scaleRead({ persons: 1e6 }, { cpu: 1, memory: 100 * MIB }, POINTS).text).toContain("no instance as small as this host");
  });

  it("reads the file of the installed package at run time, and a package with no file gives no point", () => {
    const ids: string[] = [];
    expect(installedScalePoints((id) => (ids.push(id), FILE))).toEqual(POINTS);
    expect(ids).toEqual([SCALE_LINE_FILE]);
    const failure = (code: string) => (): never => {
      throw Object.assign(new Error("no file"), { code });
    };
    expect(installedScalePoints(failure("MODULE_NOT_FOUND"))).toEqual([]);
    expect(() => installedScalePoints(failure("EACCES"))).toThrow("no file");
  });

  it("compares with the measured holds of the installed package: each level has a hold on each instance", () => {
    const points = installedScalePoints();
    expect(points.length).toBeGreaterThan(0);
    for (const point of points) for (const level of SCALE_LEVELS) expect(point.holds[level]?.hold, `${point.instance} ${level}`).toBeGreaterThan(0);
    // The smallest measured instance holds a small copy, and ten thousand persons are above each measured hold.
    const host = { cpu: points[0]!.cpu, memory: points[0]!.memory };
    expect(scaleRead({ persons: 2, feeds: 10, incidents: 100 }, host).warnings).toEqual([]);
    expect(scaleRead({ persons: 10_000 }, host).warnings).toEqual([expect.stringContaining("This copy has 10000 persons, more than the ")]);
  });
});
