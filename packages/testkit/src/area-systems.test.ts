/**
 * Each system of a region code in the source of a package is a system of the places, or a system of its own (AL-282).
 *
 * A place has codes in the systems of `SUBJECT_SYSTEMS`, for example `iso3166`. An area in a near form of one of these
 * systems, for example `iso3166-1`, matches no place, and no check tells it. Two sources gave their national readings
 * in the system `iso3166-1`, thus the readings of the Netherlands and Finland met no place. This probe reads each system
 * name in the source of each package. A name that is not in `SUBJECT_SYSTEMS` must not start with the letters of a
 * system of `SUBJECT_SYSTEMS`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SUBJECT_SYSTEMS } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";

const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));

/** The patterns of a system name: a field `system` and a constant whose name ends in `_SYSTEM`. */
const SYSTEM_PATTERNS: readonly RegExp[] = [/\bsystem: "([^"]+)"/g, /_SYSTEM(?::\s*[A-Za-z]+)?\s*=\s*"([^"]+)"/g];

/** This function gives the letters and the digits of a system name, in lower case. */
const letters = (system: string): string => system.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * This function gives the system of `SUBJECT_SYSTEMS` that a system name is a near form of, or `undefined`. A system of
 * `SUBJECT_SYSTEMS` is not a near form. A near form has the letters of a known system in another case or with other
 * punctuation, or with digits after them. A name that ends in a colon is the prefix of a key, not a system.
 */
function nearSystemOf(system: string): string | undefined {
  if (Object.hasOwn(SUBJECT_SYSTEMS, system) || system.endsWith(":")) return undefined;
  const name = letters(system);
  return Object.keys(SUBJECT_SYSTEMS).find((known) => {
    const base = letters(known);
    if (base.length < 3 || !name.startsWith(base)) return false;
    // A name such as `iso3166-1` or `ISO 3166` is a near form. A name such as `ugc-fire` is a system of its own when it is in the list.
    return name === base || /^[0-9]/.test(name.slice(base.length)) || system.toLowerCase() !== system;
  });
}

/** This function gives each source file of the packages: the `.ts` files of each `src` folder, with no test. */
function sourceFiles(): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(PACKAGES, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const src = join(PACKAGES, entry.name, "src");
    let names: string[];
    try {
      names = readdirSync(src, { recursive: true, encoding: "utf8" });
    } catch {
      continue;
    }
    for (const name of names) if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.includes("node_modules")) files.push(join(src, name));
  }
  return files;
}

describe("the systems of the region codes (AL-282)", () => {
  it("finds the near forms of a system of the places", () => {
    expect(nearSystemOf("iso3166-1")).toBe("iso3166");
    expect(nearSystemOf("iso3166-2")).toBe("iso3166");
    expect(nearSystemOf("ISO3166")).toBe("iso3166");
    expect(nearSystemOf("iso3166")).toBeUndefined();
    expect(nearSystemOf("ugc-fire")).toBeUndefined();
    expect(nearSystemOf("gfz-kp-interval")).toBeUndefined();
    expect(nearSystemOf("swpc-watch-day")).toBeUndefined();
    expect(nearSystemOf("place:")).toBeUndefined();
  });

  it("reads source files", () => {
    expect(sourceFiles().length).toBeGreaterThan(100);
  });

  it("gives no near form of a system of the places in the source of a package", () => {
    const found: string[] = [];
    for (const file of sourceFiles()) {
      const text = readFileSync(file, "utf8");
      for (const pattern of SYSTEM_PATTERNS) {
        for (const match of text.matchAll(pattern)) {
          const system = match[1] as string;
          const near = nearSystemOf(system);
          if (near !== undefined) found.push(`${file.slice(PACKAGES.length)}: "${system}" is a near form of "${near}"`);
        }
      }
    }
    expect(found).toEqual([]);
  });
});
