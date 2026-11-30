import { describe, expect, it } from "vitest";
import { processHeapLimit, ROUTE_POINTS, routeLine, routeLineText } from "./route-line.ts";
import { ROUTE_LIMIT } from "./runtime.ts";

describe("the points of the capacity package (AL-258)", () => {
  it("reads the line file of the package: points in the order of the ceiling, each hold under its fail", () => {
    expect(ROUTE_POINTS.length).toBeGreaterThan(0);
    for (const [index, point] of ROUTE_POINTS.entries()) {
      expect(point.hold).toBeLessThan(point.fail);
      if (index > 0) expect(point.ceiling).toBeGreaterThan(ROUTE_POINTS[index - 1]!.ceiling);
    }
    expect(Object.keys(ROUTE_POINTS[0]!).sort()).toEqual(["ceiling", "fail", "hold"]);
  });
});

describe("routeLine (AL-249)", () => {
  it("gives the hold of each measured ceiling exactly", () => {
    expect(routeLine(556_269_568)).toEqual({ heapLimit: 556_269_568, limit: 60_480, point: ROUTE_POINTS[0] });
    expect(routeLine(1_174_405_120).limit).toBe(183_000);
    expect(routeLine(2_348_810_240).limit).toBe(408_000);
  });

  it("gives the point below for one byte below each ceiling", () => {
    expect(routeLine(1_174_405_119).limit).toBe(60_480);
    expect(routeLine(2_348_810_239).limit).toBe(183_000);
    // One byte below the lowest ceiling has no point.
    expect(routeLine(556_269_567)).toEqual({ heapLimit: 556_269_567, limit: ROUTE_LIMIT });
  });

  it("keeps the fixed line and gives one log line below the lowest point", () => {
    const line = routeLine(268_435_456);
    expect(line.limit).toBe(40_000);
    expect(line.point).toBeUndefined();
    expect(routeLineText(line)).toEqual({
      warn: true,
      text: "The heap limit of this process is 268435456 bytes, and the capacity line has no point for it. The route line of this copy stays at 40000 routes, with no measurement.",
    });
  });

  it("gives the highest hold for a very large heap limit, with no slope past the last point", () => {
    expect(routeLine(68_719_476_736).limit).toBe(408_000);
    expect(routeLineText(routeLine(68_719_476_736))).toEqual({
      warn: false,
      text: "The heap limit of this process is 68719476736 bytes. The route line of this copy is 408000 routes, from the point at 2348810240 bytes.",
    });
  });

  it("reads the points in any order", () => {
    expect(routeLine(1_500_000_000, [...ROUTE_POINTS].reverse()).limit).toBe(183_000);
  });

  it("reads a heap limit of this process", () => {
    expect(processHeapLimit()).toBeGreaterThan(0);
  });
});
