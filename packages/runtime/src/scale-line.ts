/**
 * The scale line of a copy: the persons, the transit feeds and the open incidents that one copy holds on its host.
 *
 * The capacity project measures one copy on some instances, and it writes the holds to the file
 * `limits/alerts-scale.line.json` of the package `@mark1russell7/capacity` (format `capacity-line/1`). This module finds the
 * instance of a host, and it tells each level of a copy above its hold.
 *
 * - The file is not in each version of the package. With no file, the check tells that it has no line, and it stops nothing.
 * - A hold is the low end of the interval of the law, and at most the largest measured value.
 * - The configuration check gives the persons and the feeds. The start also gives the open incidents, after its first pass.
 */
import { createRequire } from "node:module";
import { arrayOf, fieldOf, numberOf, recordOf, textOf } from "@mark1russell7/optional/read";
import type { RuntimeLevels } from "./metrics.ts";
import { ROUTE_LINE_FORMAT } from "./route-line.ts";

/** The levels of the scale line, in the order of the texts. */
export const SCALE_LEVELS = ["persons", "feeds", "incidents"] as const satisfies readonly (keyof RuntimeLevels)[];

const LEVEL_TEXT: Readonly<Record<keyof RuntimeLevels, string>> = { persons: "persons", feeds: "transit feeds", incidents: "open incidents" };

/** The hold of one level on one instance. */
export interface ScaleHold {
  /** The largest count that the copy holds: the low end of the interval of the law, at most the largest measured count. */
  readonly hold: number;
  /** The resource that ends first: `cpu`, `memory` or `heap`. */
  readonly binding: string;
}

/** One measured instance of the scale line. The sizes are in bytes. */
export interface ScalePoint {
  readonly instance: string;
  /** The processors of the instance. A share of one processor is less than 1. */
  readonly cpu: number;
  /** The memory that the instance gives to the copy. */
  readonly memory: number;
  /** The heap limit of the measured process. */
  readonly heap: number;
  readonly holds: Partial<Readonly<Record<keyof RuntimeLevels, ScaleHold>>>;
}

/** The size of a host. The heap limit is absent when the reader does not know the process of the runtime. */
export interface ScaleHost {
  readonly cpu: number;
  readonly memory: number;
  readonly heapLimit?: number | undefined;
}

/** This function reads the points of a line file, the smallest instance first. A file of another format gives no point. */
export function scalePoints(file: unknown): readonly ScalePoint[] {
  if (textOf(file, "format") !== ROUTE_LINE_FORMAT) return [];
  const points = arrayOf(file, "points", (entry): ScalePoint | undefined => {
    const [instance, cpu, memory, heap] = [textOf(entry, "instance"), numberOf(entry, "cpu"), numberOf(entry, "memory"), numberOf(entry, "heap")];
    if (instance === undefined || cpu === undefined || memory === undefined || heap === undefined) return undefined;
    const holds = recordOf(entry, "holds");
    const read = SCALE_LEVELS.flatMap((level) => {
      const hold = numberOf(fieldOf(holds, level), "hold");
      return hold === undefined ? [] : [[level, { hold, binding: textOf(fieldOf(holds, level), "binding") ?? "unknown" }] as const];
    });
    return { instance, cpu, memory, heap, holds: Object.fromEntries(read) };
  });
  return [...(points ?? [])].sort((a, b) => a.memory - b.memory || a.cpu - b.cpu);
}

/** The name of the line file in the package of the capacity project. */
export const SCALE_LINE_FILE = "@mark1russell7/capacity/limits/alerts-scale.line.json";

/** This function reads the points of the installed package. A package with no line file gives no point. Another error throws. */
export function installedScalePoints(load: (id: string) => unknown = createRequire(import.meta.url)): readonly ScalePoint[] {
  try {
    return scalePoints(load(SCALE_LINE_FILE));
  } catch (error) {
    if (["MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
    throw error;
  }
}

/** This function gives the largest measured instance that fits in the host. A host smaller than each instance has none. */
export function scalePointOf(host: ScaleHost, points: readonly ScalePoint[]): ScalePoint | undefined {
  return points.filter((point) => point.memory <= host.memory && point.cpu <= host.cpu).at(-1);
}

/** The result of the check of the levels of a copy. */
export interface ScaleRead {
  /** The text of each level above its hold. */
  readonly warnings: readonly string[];
  /** The text of the line: the instance and its holds, or the reason of no read. */
  readonly text: string;
}

/** This function compares the levels of a copy with the scale line of its host. A level with no value has no check. */
export function scaleRead(levels: Partial<RuntimeLevels>, host: ScaleHost, points: readonly ScalePoint[] = installedScalePoints()): ScaleRead {
  if (points.length === 0) return { warnings: [], text: "The installed capacity package has no scale line. This copy does not compare its persons, feeds and incidents with a limit." };
  const point = scalePointOf(host, points);
  if (point === undefined) return { warnings: [], text: `The scale line has no instance as small as this host. The smallest has ${mib(points[0]!.memory)} MiB of memory.` };
  const heap = host.heapLimit !== undefined && host.heapLimit < point.heap ? ` The heap limit of this copy is ${mib(host.heapLimit)} MiB, below the ${mib(point.heap)} MiB of the measure. Thus its real limit can be lower.` : "";
  const known = SCALE_LEVELS.flatMap((level) => {
    const [value, hold] = [levels[level], point.holds[level]];
    return value === undefined || hold === undefined ? [] : [{ level, value, ...hold }];
  });
  return {
    warnings: known
      .filter(({ value, hold }) => value > hold)
      .map(({ level, value, hold, binding }) => `This copy has ${String(value)} ${LEVEL_TEXT[level]}, more than the ${String(hold)} that one copy holds on the instance ${point.instance}. The first limit is ${binding}.${heap}`),
    text: `The scale line of this copy comes from the instance ${point.instance}: ${known.map(({ level, value, hold }) => `${String(value)} of ${String(hold)} ${LEVEL_TEXT[level]}`).join(", ")}.${heap}`,
  };
}

/** This function gives a size in bytes as whole MiB. */
const mib = (bytes: number): string => (bytes / 1_048_576).toFixed(0);
