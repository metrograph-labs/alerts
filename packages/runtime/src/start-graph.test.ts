import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

// The start of a runtime loads each module of its static imports, and the source text and the code stay on the heap. The start
// gate measures that live memory. This test names the packages that only an option of a copy uses, thus it finds the cause before
// a measure. Each of them loads at its first use.
const LAZY: Readonly<Record<string, string>> = {
  "@procedures/geo": "the geocoder of the news reader, only with the setting `news.geocode`",
  "@procedures/compiler": "a dependency of `@procedures/geo`",
  "@procedures/llm": "the language models of the news reader, only with the setting `news.cap`",
  "@procedures/http": "the reader of an event stream, only with the setting `attention`",
  "@xmpp/client": "the session of NWWS-OI, only with an account",
  "libphonenumber-js": "the region of a phone number, only with the keys of Twilio",
};

// The modules of the runtime that load at the first call of a procedure. The first one brings the root entry of the collections.
const FIRST_CALL = ["./gap-ledger.ts", "./drill-ledger.ts", "./news-week.ts", "./placement-ask.ts"];

// The root entry of the collections: about 190 KB of source text, which the start of the runtime does not need.
const COLLECTIONS_ROOT = "/node_modules/@mark1russell7/collections/build/index.js";

// The version of the statistics in the URL of one of its files, from the name of its folder in the store of pnpm.
const STATISTICS = /\/@mark1russell7\+rigor-statistics@([\d.]+)[^/]*\//u;

/** This function gives the URLs of the files that a fresh Node process loads for the modules of this folder, in the order of the load. */
async function loadedFiles(modules: readonly string[], use = ""): Promise<readonly string[]> {
  const script = [
    'import { registerHooks } from "node:module";',
    "const urls = new Set();",
    "registerHooks({ load(url, context, next) {",
    "  urls.add(url);",
    "  return next(url, context);",
    "} });",
    ...modules.map((module) => `await import(${JSON.stringify(new URL(module, import.meta.url).href)});`),
    use,
    "process.stdout.write(JSON.stringify([...urls]), () => process.exit(0));",
  ].join("\n");
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", script], { timeout: 50_000 });
  return JSON.parse(stdout) as readonly string[];
}

/** This function gives the names of the installed packages that a fresh Node process loads for the modules of this folder. */
async function loadedPackages(modules: readonly string[], use = ""): Promise<ReadonlySet<string>> {
  // The last folder `node_modules` of the URL holds the package. A package of the workspace has no such folder.
  const names = (await loadedFiles(modules, use)).filter((url) => url.includes("/node_modules/")).map((url) => {
    const [first = "", second = ""] = url.slice(url.lastIndexOf("/node_modules/") + 14).split("/");
    return first.startsWith("@") ? `${first}/${second}` : first;
  });
  return new Set(names);
}

describe("the modules that the start of a runtime loads", () => {
  it("loads no package that only an option of a copy uses", { timeout: 60_000 }, async () => {
    const names = await loadedPackages(["./index.ts", "./measured-start.ts"]);
    // The read finds the packages: the start always loads these two.
    expect([...names]).toEqual(expect.arrayContaining(["polite-crawler", "@procedures/client"]));
    expect(Object.keys(LAZY).filter((name) => names.has(name))).toEqual([]);
  });

  it("loads one version of the statistics", { timeout: 60_000 }, async () => {
    // The core and the collections use this package. With two versions in the lockfile, each start holds the code of the two.
    const versions = new Set((await loadedFiles(["./index.ts", "./measured-start.ts"])).flatMap((url) => STATISTICS.exec(url)?.[1] ?? []));
    // An old version of the collections brings the line 0.1. It comes with another package, as the check of the root entry tells.
    expect([...versions].filter((version) => !version.startsWith("0.1."))).toHaveLength(1);
  });

  it("loads the calculation of the ledgers at the first call, not at the start", { timeout: 60_000 }, async () => {
    const urls = FIRST_CALL.map((module) => new URL(module, import.meta.url).href);
    const start = ["./index.ts", "./measured-start.ts"];
    const [before, after] = await Promise.all([loadedFiles(start), loadedFiles([...start, ...FIRST_CALL])]);
    // The read finds the files of this folder: the start loads the procedures of the ledgers.
    expect(before).toEqual(expect.arrayContaining(["./gap-ledger-call.ts", "./drill-ledger-call.ts", "./news-week-call.ts", "./placement-ask-call.ts"].map((module) => new URL(module, import.meta.url).href)));
    expect(before.filter((url) => urls.includes(url))).toEqual([]);
    expect(after).toEqual(expect.arrayContaining(urls));
    // An older version of the collections can come with another package. Thus the check counts the files of the root entry.
    const roots = (files: readonly string[]): number => files.filter((url) => url.endsWith(COLLECTIONS_ROOT)).length;
    expect(roots(after) - roots(before)).toBe(1);
  });

  it("imports only the types of the ledgers in each module of the runtime", () => {
    const folder = new URL("./", import.meta.url);
    const files = readdirSync(folder).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    // The entry `main.ts` starts a service, thus the test reads its text. A static import with a value has no word `type` after `import`.
    const found = files.flatMap((name) => [...readFileSync(new URL(name, folder), "utf8").matchAll(/^(?:import|export)(?! type\b)[^;]*?from "(\.\/(?:gap|drill)-ledger\.ts)";/gmu)].map((match) => `${name}: ${match[1]!}`));
    expect(files).toContain("main.ts");
    expect(found).toEqual([]);
  });

  it("loads the phone library at the first region of a phone number", { timeout: 60_000 }, async () => {
    const twilio = "../../channel-twilio/src/carrier.ts";
    expect([...(await loadedPackages([twilio]))]).not.toContain("libphonenumber-js");
    const use = `const { phoneRegion } = await import(${JSON.stringify(new URL(twilio, import.meta.url).href)}); if (phoneRegion("+12025550100") !== "north-america") throw new Error("no region");`;
    expect([...(await loadedPackages([twilio], use))]).toContain("libphonenumber-js");
  });
});
