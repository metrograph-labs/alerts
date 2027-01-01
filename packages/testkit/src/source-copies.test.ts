/**
 * No source package defines the shared functions of the sources again. The core makes the procedures of each source
 * (`createSource`) and guards each map function (`guardMap`, `mapOfProvider`), and it has `withValues` and the age rule of the canaries (`ageCanary`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { copyLine, sourceCopies, withoutComments, withoutTemplates } from "./source-copies.ts";

const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));

/** The names of the source packages. */
const SOURCES = readdirSync(PACKAGES).filter((name) => name.startsWith("source-"));

/** The names of the packages that can have a canary check: the sources and the formats that they share. */
const CHECKERS = readdirSync(PACKAGES).filter((name) => name.startsWith("source-") || name.startsWith("format-"));

/** This function gives the paths of the source files of a package, from the folder of the packages, with no test. */
const filesOf = (name: string): readonly string[] =>
  readdirSync(join(PACKAGES, name, "src"), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => `${name}/src/${file}`);

const read = (file: string): string => readFileSync(join(PACKAGES, file), "utf8");
const found = (text: string): readonly string[] => sourceCopies(text).map((copy) => copy.of);

describe("the source packages", () => {
  it("are more than 30, each with source files", () => {
    expect(SOURCES.length).toBeGreaterThan(30);
    expect(SOURCES.filter((name) => filesOf(name).length === 0)).toEqual([]);
  });

  it("define no shared function of the core again", () => {
    expect(CHECKERS.flatMap(filesOf).flatMap((file) => sourceCopies(read(file)).map((copy) => copyLine(file, copy)))).toEqual([]);
  });

  it("each make their procedures with createSource", () => {
    expect(SOURCES.filter((name) => !filesOf(name).some((file) => /\bcreateSource\(/.test(withoutComments(read(file)))))).toEqual([]);
  });
});

describe("the scan for a copy", () => {
  it("finds the procedures of a source that a package makes by hand", () => {
    expect(found("return {\n  describe: () => DESCRIPTOR,\n  fetch: (input, signal) => fetch(input, signal),\n};")).toEqual(["createSource"]);
    expect(found("const source = { fetch, describe() { return DESCRIPTOR; } };")).toEqual(["createSource"]);
    expect(found("const source = { describe, fetch };")).toEqual(["createSource"]);
  });

  it("finds the guard of a map under each name", () => {
    const guard = 'export function anyName(o: Observation): MapResult {\n  try {\n    return mapOrThrow(o);\n  } catch (error) {\n    return { reports: [], problems: [{ path: "", message: `failed: ${errorMessage(error)}`, fatal: true }] };\n  }\n}';
    expect(sourceCopies(guard)).toEqual([{ of: "guardMap", line: 2 }]);
    expect(found('try { return mapOrThrow(o); } catch (error) { return fatal("", errorMessage(error)); }')).toEqual(["guardMap"]);
    expect(found('try { return JSON.parse(a).b.map(read); } catch { return { problems: [{ path: "", message: "no", fatal: true }], reports: [] }; }')).toEqual(["guardMap"]);
    expect(found('try { const value = JSON.parse(body); return map(value); } catch { return { reports: [], problems: [{ path: "", message: "no", fatal: true }] }; }')).toEqual(["guardMap"]);
  });

  it("finds the map of a provider and the filter of the parameters", () => {
    expect(found("export const mapOf = (provider: Provider) => (observation: Observation) => mapObservation(provider, observation);")).toEqual(["mapOfProvider"]);
    expect(found("const mapOf = (provider: Provider): ObservationMap => (o: Observation): MapResult => { return mapOne(provider, o); };")).toEqual(["mapOfProvider"]);
    expect(found("const filled = (all) => Object.fromEntries(Object.entries(all).filter(([, values]) => values.length > 0));")).toEqual(["withValues"]);
    expect(found("const filled = (all) => Object.fromEntries(Object.entries(all).filter(([_key, list]) => list.length !== 0));")).toEqual(["withValues"]);
  });

  it("finds the age rule of a canary in each form that the packages had", () => {
    expect(found("if (age > LIMIT) return { pass: false, reason: `${minutes} minutes old`, late: true, age: age, limit: LIMIT };")).toEqual(["ageCanary"]);
    expect(found("return { pass: true, reason: `of ${time}, ${a.map((b) => `${b}`)} old`, age, limit: provider.maxAge };")).toEqual(["ageCanary"]);
    expect(found("return { pass: Math.max(...ages) <= provider.maxAge, reason };")).toEqual(["ageCanary"]);
    expect(found("const check = (): CanaryResult => (newest.fetched - newest.start > LIMIT ? late(newest) : good);")).toEqual(["ageCanary"]);
  });

  it("finds the age rule also when its result has no age and no limit", () => {
    const check = (body: string): string => `export function check(newest: Newest): CanaryResult {\n${body}\n}`;
    expect(found(check("const age = newest.fetched - newest.start;\nif (age > LIMIT) return { pass: false, reason, late: true };\nreturn { pass: true, reason };"))).toEqual(["ageCanary"]);
    expect(found(check("const old = newest.fetched - newest.start;\nreturn LIMIT < old ? bad : good;"))).toEqual(["ageCanary"]);
    expect(found(check("if (observation.fetched - dayStart(day) > maxAge) return bad;"))).toEqual(["ageCanary"]);
    expect(found(check("if (newest.start < newest.fetched - LIMIT) return { pass: false, reason, late: true };"))).toEqual(["ageCanary"]);
    expect(found(check("const age: number = newest.fetched - newest.start;\nif (age > LIMIT) return { pass: false, reason, late: true };"))).toEqual(["ageCanary"]);
  });

  it("finds the age rule in a file that does not name the type of the result", () => {
    expect(found("return createSource({ check: ([one]) => (one.fetched - newestOf(one) > LIMIT ? { pass: false, reason, late: true } : { pass: true, reason }) });")).toEqual(["ageCanary"]);
  });

  it("blanks each template text with its parts, and reads a long text in a short time", () => {
    const blank = (text: string): string => withoutTemplates(text).replace(/ +/g, "_");
    expect(blank("a(`x`, { b })")).toBe("a(_,_{_b_})");
    expect(blank("a(`x ${f({ c: { d: 1 } })} y`, 2)")).toBe("a(_,_2)");
    expect(blank("a(`x ${list.map((one) => `<${one}>`)} y`, ``)")).toBe("a(_,_)");
    expect(blank("a(`x \\` $ \\${ y`, 3)")).toBe("a(_,_3)");
    expect(withoutTemplates("a(`x\ny`)\nb")).toBe("a(  \n  )\nb");
    // A text with no end stays. A pattern with two ways to read a part needs an exponential time here.
    const open = `\`${"${{}}".repeat(20_000)}`;
    expect(withoutTemplates(open)).toBe(open);
  });

  it("lets go the call of the age rule and a canary with no age", () => {
    expect(found("return ageCanary({ item: `the file is of ${time}`, newest: at, fetched: newest.fetched, limit: LIMIT });")).toEqual([]);
    expect(found('if (newest === undefined) return { pass: false, reason: "the fetch has no head" };')).toEqual([]);
    expect(found('return { pass: false, reason: "the meter has a gap", late: true };')).toEqual([]);
    expect(found("const age = observation.fetched - at;")).toEqual([]);
    expect(found("if (fetched - dated.time > ENTRY_WINDOW_MS) break;")).toEqual([]);
  });

  it("lets go a call, an import, a comment, a string and a read of JSON", () => {
    expect(found("const id = source.describe().id;")).toEqual([]);
    expect(found('import { describe, it } from "vitest";')).toEqual([]);
    expect(found("// { describe: () => DESCRIPTOR }\n/* return { describe: 1 } */")).toEqual([]);
    expect(found('const url = "https://a.example"; const next = { fetch };')).toEqual([]);
    expect(found('let value;\ntry {\n  value = JSON.parse(body);\n} catch {\n  return { reports: [], problems: [{ path: "", message: "The body is not JSON.", fatal: true }] };\n}')).toEqual([]);
    expect(found("try { await send(); } catch (error) { return { ok: false }; }")).toEqual([]);
    expect(found("return createSource({ descriptor, fetch, map });")).toEqual([]);
  });

  it("names the package, the line and the shared function", () => {
    expect(copyLine("source-a/src/map.ts", { of: "guardMap", line: 7 })).toBe("source-a/src/map.ts:7 defines guardMap again. Import guardMap from @mark1russell7/alerts.");
  });
});
