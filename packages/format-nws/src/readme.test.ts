/** The gate of the README: each example runs, and it gives the value of its comment. */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as formats from "./index.ts";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const EXAMPLES = [...README.matchAll(/^(\S.*); \/\/ (.+)$/gm)].map((match) => [match[1] as string, match[2] as string] as const);

describe("the README", () => {
  it("has an example for each of the five formats", () => {
    const text = EXAMPLES.map(([code]) => code).join("\n");
    for (const name of ["parseVtec", "fromSameCode", "countyUgcOfSame", "parseSameHeader", "WEA_EVENT_CODES"]) expect(text).toContain(name);
  });

  it.each(EXAMPLES)("%s gives %s", (code, value) => {
    const names = Object.keys(formats);
    const run = new Function(...names, `return ${code};`) as (...values: unknown[]) => unknown;
    expect(run(...Object.values(formats))).toEqual(JSON.parse(value));
  });
});
