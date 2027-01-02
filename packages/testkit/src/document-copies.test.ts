/**
 * The steps of the document reader are only in the package of the fetches: the conditional request, the 304 rule, the bad-body
 * rule and the observation of an answer.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { documentCopies, documentCopyLine } from "./document-copies.ts";

const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));

/** The home of the reader, and this package with the forms of the scan. */
const HOMES: readonly string[] = ["fetch", "testkit"];

/**
 * The read of a live stream has no document: its body ends at a time limit, and the observation tells of the read. Thus the source
 * makes its observation from the request.
 */
const STREAMS: readonly string[] = ["source-wikimedia/src/fetch.ts"];

const files = readdirSync(PACKAGES)
  .filter((name) => !HOMES.includes(name) && existsSync(join(PACKAGES, name, "src")))
  .flatMap((name) =>
    readdirSync(join(PACKAGES, name, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .map((file) => `${name}/src/${file}`),
  );
const copiesOf = (file: string) => documentCopies(readFileSync(join(PACKAGES, file), "utf8"));
const found = (text: string): readonly string[] => documentCopies(text).map((copy) => copy.step);

describe("the packages", () => {
  it("have no second copy of a step of the document reader", () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files.filter((file) => !STREAMS.includes(file)).flatMap((file) => copiesOf(file).map((copy) => documentCopyLine(file, copy)))).toEqual([]);
  });

  it("have no exception that is not necessary", () => {
    for (const file of STREAMS) expect(copiesOf(file).map((copy) => copy.step), file).toEqual(["the observation"]);
  });
});

describe("the scan for a step of the document reader", () => {
  it("finds a store of validators in a file with the types of the crawler", () => {
    const stored = (text: string): readonly string[] => found(`import type { Condition } from "polite-crawler/api";\n${text}`);
    expect(stored("const known = new Map<string, Condition>();")).toEqual(["the conditional request"]);
    expect(stored("const store: Conditions = { get: () => last, set: () => {} };")).toEqual(["the conditional request"]);
    expect(stored("const replies = keptReplies<Extra>();")).toEqual(["the conditional request"]);
    expect(stored('await requester.send({ path, what: "a list", conditions }, signal);')).toEqual(["the conditional request"]);
    expect(found("const known = new Map<string, Condition>();")).toEqual([]);
  });

  it("finds a 304 rule, a bad-body rule and an observation", () => {
    expect(found('if (answer.classified.outcome === "not-modified") return last;')).toEqual(["the 304 rule"]);
    expect(found("if (reply.status === 304) return last;")).toEqual(["the 304 rule"]);
    expect(found("const status = answer.reply?.status ?? 304;")).toEqual(["the 304 rule"]);
    expect(found("return fail(`truncated or malformed answer: ${url}`);")).toEqual(["the bad-body rule"]);
    expect(found("conditions.delete(url);")).toEqual(["the bad-body rule"]);
    expect(found("transport: { url, status: answer.reply.status, latency },")).toEqual(["the observation"]);
    expect(found("transport: { url: requested.url, status, latency },")).toEqual(["the observation"]);
  });

  it("lets go a comment, a use of the reader and a list of conditions of another kind", () => {
    expect(found('// if (outcome === "not-modified") conditions.delete(url);')).toEqual([]);
    expect(found("const document = await reader.get({ path, what, parse }, signal);")).toEqual([]);
    expect(found("const conditions = rules.map(read); return { conditions, rows };")).toEqual([]);
    expect(found("return document.observation({ contentType, body });")).toEqual([]);
    expect(found("transport: { url, status: reply.status, latency },")).toEqual([]);
  });

  it("names the file, the line and the step", () => {
    const [copy] = documentCopies('\nconst a = "not-modified";');
    expect(copy && documentCopyLine("source-a/src/fetch.ts", copy)).toBe(
      "source-a/src/fetch.ts:2 has the 304 rule of the document reader again. Use createDocumentReader or readDocument of @mark1russell7/alerts-fetch.",
    );
  });
});
