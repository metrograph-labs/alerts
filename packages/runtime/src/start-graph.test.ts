import { execFile } from "node:child_process";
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

/** This function gives the names of the installed packages that a fresh Node process loads for the modules of this folder. */
async function loadedPackages(modules: readonly string[], use = ""): Promise<ReadonlySet<string>> {
  const script = [
    'import { registerHooks } from "node:module";',
    "const names = new Set();",
    // The last folder `node_modules` of the URL holds the package. A package of the workspace has no such folder.
    "registerHooks({ load(url, context, next) {",
    '  const [first, second] = url.includes("/node_modules/") ? url.slice(url.lastIndexOf("/node_modules/") + 14).split("/") : [];',
    '  if (first !== undefined) names.add(first.startsWith("@") ? `${first}/${second}` : first);',
    "  return next(url, context);",
    "} });",
    ...modules.map((module) => `await import(${JSON.stringify(new URL(module, import.meta.url).href)});`),
    use,
    "process.stdout.write(JSON.stringify([...names]), () => process.exit(0));",
  ].join("\n");
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", script], { timeout: 50_000 });
  return new Set(JSON.parse(stdout) as readonly string[]);
}

describe("the modules that the start of a runtime loads", () => {
  it("loads no package that only an option of a copy uses", { timeout: 60_000 }, async () => {
    const names = await loadedPackages(["./index.ts", "./measured-start.ts"]);
    // The read finds the packages: the start always loads these two.
    expect([...names]).toEqual(expect.arrayContaining(["polite-crawler", "@procedures/client"]));
    expect(Object.keys(LAZY).filter((name) => names.has(name))).toEqual([]);
  });

  it("loads the phone library at the first region of a phone number", { timeout: 60_000 }, async () => {
    const twilio = "../../channel-twilio/src/carrier.ts";
    expect([...(await loadedPackages([twilio]))]).not.toContain("libphonenumber-js");
    const use = `const { phoneRegion } = await import(${JSON.stringify(new URL(twilio, import.meta.url).href)}); if (phoneRegion("+12025550100") !== "north-america") throw new Error("no region");`;
    expect([...(await loadedPackages([twilio], use))]).toContain("libphonenumber-js");
  });
});
