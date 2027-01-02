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

const files = readdirSync(PACKAGES)
  .filter((name) => !HOMES.includes(name) && existsSync(join(PACKAGES, name, "src")))
  .flatMap((name) =>
    readdirSync(join(PACKAGES, name, "src"), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .map((file) => `${name}/src/${file}`),
  );
const copiesOf = (file: string) => documentCopies(readFileSync(join(PACKAGES, file), "utf8"), file.startsWith("source-"));
const found = (text: string): readonly string[] => documentCopies(text, true).map((copy) => copy.step);

describe("the packages", () => {
  it("have no second copy of a step of the document reader", () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files.flatMap((file) => copiesOf(file).map((copy) => documentCopyLine(file, copy)))).toEqual([]);
  });

  it("have sources that make an observation with no answer of a request", () => {
    // The radio and the message stream have no request. The scan reads them, and it lets them go.
    for (const file of ["source-nwr/src/fetch.ts", "source-nwws/src/fetch.ts"]) {
      expect(files).toContain(file);
      const text = readFileSync(join(PACKAGES, file), "utf8");
      expect(text, file).toMatch(/\bobservationId\(/);
      expect(documentCopies(text, true), file).toEqual([]);
      // The same text with the requester of the fetches is a copy.
      expect(documentCopies(`import { createRequester } from "@mark1russell7/alerts-fetch";\n${text}`, true), file).toMatchObject([{ step: "the observation" }]);
    }
  });
});

describe("the scan for a step of the document reader", () => {
  it("finds a store of validators in a file with the types of the crawler", () => {
    const stored = (text: string): readonly string[] => found(`import type { Condition } from "polite-crawler/api";\n${text}`);
    expect(stored("const known = new Map<string, Condition>();")).toEqual(["the conditional request"]);
    expect(stored("const store: Conditions = { get: () => last, set: () => {} };")).toEqual(["the conditional request"]);
    expect(stored("const replies = keptReplies<Extra>();")).toEqual(["the conditional request"]);
    expect(stored('await requester.get({ path, what: "a list", conditions }, signal);')).toEqual(["the conditional request"]);
    expect(found("const known = new Map<string, Condition>();")).toEqual([]);
  });

  it("finds a 304 rule, a bad-body rule and an observation", () => {
    expect(found('if (answer.classified.outcome === "not-modified") return last;')).toEqual(["the 304 rule"]);
    expect(found("if (reply.status === 304) return last;")).toEqual(["the 304 rule"]);
    expect(found("const status = answer.reply?.status ?? 304;")).toEqual(["the 304 rule"]);
    expect(found("return fail(`truncated or malformed answer: ${url}`);")).toEqual(["the bad-body rule"]);
    expect(found("conditions.delete(url);")).toEqual(["the bad-body rule"]);
    expect(found("const items = readItems(JSON.parse(requested.answer.reply.body));")).toEqual(["the read of a body"]);
    expect(found("return readAnswer(requested.answer.reply, requested.url);")).toEqual(["the read of a body"]);
    expect(found("const { reply } = requested.answer; const document = JSON.parse(reply.body);")).toEqual(["the read of a body"]);
    expect(found("const given = requested.answer.reply; const document = JSON.parse(given.body);")).toEqual(["the read of a body"]);
    expect(found("const { answer, url } = requested; const document = JSON.parse(answer.reply.body);")).toEqual(["the read of a body"]);
    for (const text of ["if (requested.answer?.reply.status === 404) return 0;", "if (!document.ok && isEmpty(document.requested?.answer?.reply)) return 0;", "return { ok: true, ...answer.value };", 'if (file.answer?.classified.outcome === "not-found") return 0;', "if (failed.answer === undefined) return 0;"]) expect(found(text), text).toEqual([]);
    const fetched = (text: string): readonly string[] => found(`import { createRequester } from "@mark1russell7/alerts-fetch";\n${text}`);
    expect(fetched("transport: { url, status: answer.reply.status, latency },")).toEqual(["the observation"]);
    expect(fetched("transport: { url: requested.url, status, latency },")).toEqual(["the observation"]);
    expect(fetched("return { id: observationId({ source: SOURCE_ID, contentType, url, body }), transport };")).toEqual(["the observation"]);
    expect(fetched("const id = observationId({ source, contentType, url, body });\nreturn { id, source, fetched, contentType, body, transport };")).toEqual(["the observation"]);
  });

  it("lets go a comment, a use of the reader and a list of conditions of another kind", () => {
    expect(found('// if (outcome === "not-modified") conditions.delete(url);')).toEqual([]);
    expect(found("const document = await reader.get({ path, what, parse }, signal);")).toEqual([]);
    expect(found("const conditions = rules.map(read); return { conditions, rows };")).toEqual([]);
    expect(found("return document.observation({ contentType, body });")).toEqual([]);
    expect(found("return { id: observationId({ source: SOURCE_ID, contentType, body }), transport: { latency: 0 } };")).toEqual([]);
    expect(found('import { createObserver } from "@mark1russell7/alerts-fetch";\nconst observe = createObserver(SOURCE_ID, fetched, { url, status: reply.status, latency });')).toEqual([]);
  });

  it("lets a tool of the runtime read the answer of a management API", () => {
    expect(documentCopies("const found = checkOf(asked.answer.reply.body);", false)).toEqual([]);
    expect(documentCopies("const found = checkOf(asked.answer.reply.body);", true)).toEqual([{ step: "the read of a body", line: 1 }]);
  });

  it("names the file, the line and the step", () => {
    const [copy] = documentCopies('\nconst a = "not-modified";', true);
    expect(copy && documentCopyLine("source-a/src/fetch.ts", copy)).toBe(
      "source-a/src/fetch.ts:2 has the 304 rule of the document reader again. Use createDocumentReader, readDocument or createObserver of @mark1russell7/alerts-fetch.",
    );
  });
});
