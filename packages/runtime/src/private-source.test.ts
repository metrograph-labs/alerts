import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnvFile } from "@mark1russell7/service/host";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { runCommand, type CommandOptions, type CommandResult } from "@procedures/shell/command";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { copyTexts, decryptSource, differenceText, encryptSource, keyDifference, keysOfCopy, mergeCopy, parseDecryptedSource, parseEncryptedSource, parseKeysArgs, PRIVATE_SOURCE_FORMAT, recipientsOf, secretsText, sourceGaps, type CopySource, type PrivateSource } from "./private-source.ts";
import { startTelemetry } from "./telemetry.ts";

const MAIL = { EMAIL_SMTP_HOST: "made-up-host", EMAIL_SMTP_PASS: "made-up-pass", EMAIL_SMTP_USER: "made-up-user" };
const source = (copies: Readonly<Record<string, CopySource>>, shared: Readonly<Record<string, string>> = { COPY_TOKEN: "made-up-token" }): PrivateSource => ({ format: PRIVATE_SOURCE_FORMAT, shared, copies });
const TWO = source({
  "copy-a": { keys: { EIA_API_KEY: "made-up-a" }, only: { HEALTHCHECKS_PING_URL: "https://example.org/a" }, settings: { format: "alerts-copy/1", id: "copy-a", rank: 0 } },
  "copy-b": { keys: { EIA_API_KEY: "made-up-b" }, only: { HEALTHCHECKS_PING_URL_CLOUD: "https://example.org/b" } },
});

/** This function gives the form of the source that SOPS writes: each value encrypted, each name in the clear, and the metadata. */
const encrypted = (value: PrivateSource): string => {
  const hide = (each: unknown): unknown => {
    if (Array.isArray(each)) return each.map(hide);
    if (typeof each === "object" && each !== null) return Object.fromEntries(Object.entries(each).map(([name, field]) => [name, hide(field)]));
    return "ENC[AES256_GCM,data:bWFkZS11cA==,iv:bWFkZS11cA==,tag:bWFkZS11cA==,type:str]";
  };
  return JSON.stringify({ ...(hide(value) as object), sops: { version: "3.9.0" } });
};

const folders: string[] = [];
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("the gate of the names", () => {
  it("passes when each copy has each key of its own values", () => {
    expect(sourceGaps(TWO)).toEqual([]);
  });

  it("fails for each key that one copy has and the other copy lacks", () => {
    const gaps = sourceGaps(source({ home: { keys: MAIL }, cloud: {} }));
    expect(gaps).toEqual(Object.keys(MAIL).map((name) => `The copy cloud has no key ${name}, but the copy home has it.`));
    expect(sourceGaps(source({ home: { keys: MAIL }, cloud: {} }, MAIL)).some((gap) => gap.includes("cloud"))).toBe(false);
  });

  it("fails for a key from two places, and for a source with no copy", () => {
    expect(sourceGaps(source({ home: { keys: { COPY_TOKEN: "x" }, only: { COPY_TOKEN: "y" } } }))).toEqual(["The copy home gets the key COPY_TOKEN from two places."]);
    expect(sourceGaps(source({}))).toEqual(["The source of the private files has no copy."]);
  });

  it("finds each removed key, for each set of copies", () => {
    const names = fc.uniqueArray(fc.stringMatching(/^[A-Z][A-Z0-9_]{0,8}$/u), { minLength: 1, maxLength: 6 });
    fc.assert(
      fc.property(names, fc.integer({ min: 2, max: 4 }), fc.nat(), fc.nat(), (keys, count, copyAt, keyAt) => {
        const full = Object.fromEntries(keys.map((name) => [name, "v"]));
        const ids = Array.from({ length: count }, (_, index) => `copy-${String(index)}`);
        const all = Object.fromEntries(ids.map((id) => [id, { keys: full }]));
        expect(sourceGaps(source(all, {}))).toEqual([]);
        const lost = keys[keyAt % keys.length] ?? "";
        const copy = ids[copyAt % ids.length] ?? "";
        const { [lost]: _gone, ...rest } = full;
        const gaps = sourceGaps(source({ ...all, [copy]: { keys: rest } }, {}));
        expect(gaps).toHaveLength(1);
        expect(gaps[0]).toContain(`The copy ${copy} has no key ${lost},`);
      }),
      { seed: 277, numRuns: 100 },
    );
  });
});

describe("the parse of the source", () => {
  it("reads the names of the encrypted text with no decrypt", () => {
    const read = parseEncryptedSource(encrypted(TWO));
    expect(read.tag === "ok" ? Object.keys(keysOfCopy(read.value, "copy-b") ?? {}).sort() : read.error).toEqual(["COPY_TOKEN", "EIA_API_KEY", "HEALTHCHECKS_PING_URL_CLOUD"]);
    expect(read.tag === "ok" ? sourceGaps(read.value) : read.error).toEqual([]);
  });

  it("refuses a source that is not encrypted, or that has one value in the clear, with no value in the problem", () => {
    expect(parseEncryptedSource(JSON.stringify(TWO))).toEqual({ tag: "err", error: ["The source of the private files has no metadata of SOPS, thus it is not encrypted."] });
    const text = JSON.parse(encrypted(TWO)) as { shared: Record<string, string> };
    text.shared["COPY_TOKEN"] = "made-up-token";
    expect(parseEncryptedSource(JSON.stringify(text))).toEqual({ tag: "err", error: ["The source of the private files: the value of shared.COPY_TOKEN is not encrypted."] });
  });

  it("gives problems that hold no value", () => {
    for (const text of ["made-up-pass", JSON.stringify({ ...TWO, format: "made-up-pass" }), JSON.stringify({ ...TWO, shared: { COPY_TOKEN: ["made-up-pass"] } }), JSON.stringify({ ...TWO, copies: "made-up-pass" })]) {
      const read = parseDecryptedSource(text);
      expect(read.tag).toBe("err");
      expect(JSON.stringify(read)).not.toContain("made-up-pass");
    }
  });
});

describe("the texts of a copy", () => {
  it("gives secrets.env with the shared keys and the keys of the copy, and copy.json from the settings", () => {
    const texts = copyTexts(TWO, "copy-a");
    if (texts.tag === "err") throw new Error(texts.error.join(" "));
    expect(parseEnvFile(texts.value.secrets)).toEqual({ env: { COPY_TOKEN: "made-up-token", EIA_API_KEY: "made-up-a", HEALTHCHECKS_PING_URL: "https://example.org/a" }, problems: [] });
    expect(JSON.parse(texts.value.settings ?? "")).toEqual({ format: "alerts-copy/1", id: "copy-a", rank: 0 });
    const other = copyTexts(TWO, "copy-b");
    expect(other.tag === "ok" && other.value.settings === undefined).toBe(true);
  });

  it("refuses a gap, an unknown copy, and the settings of another copy", () => {
    expect(copyTexts(source({ home: { keys: MAIL }, cloud: {} }), "home").tag).toBe("err");
    expect(copyTexts(TWO, "copy-c")).toEqual({ tag: "err", error: ["The source of the private files has no copy copy-c."] });
    expect(copyTexts(source({ "copy-a": { settings: { format: "alerts-copy/1", id: "copy-b", rank: 0 } } }), "copy-a")).toEqual({ tag: "err", error: ["The settings of the copy copy-a in the source name another copy in copy.json."] });
  });

  it("writes each value so that it reads back, or gives a problem with no value", () => {
    fc.assert(
      fc.property(fc.oneof(fc.string({ minLength: 1 }), fc.stringMatching(/^["' #$\\a-z\n]{1,12}$/u)), (value) => {
        const text = secretsText({ SOME_KEY: value });
        if (text.tag === "ok") expect(parseEnvFile(text.value)).toEqual({ env: { SOME_KEY: value }, problems: [] });
        else expect(text.error).toHaveLength(1);
      }),
      { seed: 277, numRuns: 300 },
    );
    expect(secretsText({ SOME_KEY: "OTHER_KEY=made-up" }).tag).toBe("err");
  });
});

describe("the difference to a host", () => {
  it("gives the counts and the names, and takes an empty value as no key", () => {
    const difference = keyDifference({ A_KEY: "x", B_KEY: "", OLD_KEY: "y" }, { A_KEY: "x", B_KEY: "z" });
    expect(difference).toEqual({ count: 2, absent: ["B_KEY"], extra: ["OLD_KEY"] });
    expect(differenceText("home", difference)).toBe("The copy home has 2 keys in the source. The host lacks 1 (B_KEY) of them. The host has 1 (OLD_KEY) more.");
  });
});

describe("mergeCopy", () => {
  it("makes a source from the first copy, and moves a key with one value in each copy to the shared part", () => {
    const first = mergeCopy(undefined, { copy: "home", keys: { COPY_TOKEN: "t", EIA_API_KEY: "a", PING_URL: "p", OLD_KEY: "" }, settings: { id: "home" } }, ["PING_URL"]);
    if (first.tag === "err") throw new Error(first.error.join(" "));
    expect(first.value).toEqual(source({ home: { keys: { COPY_TOKEN: "t", EIA_API_KEY: "a" }, only: { PING_URL: "p" }, settings: { id: "home" } } }, {}));
    expect(mergeCopy(first.value, { copy: "cloud", keys: { COPY_TOKEN: "t", EIA_API_KEY: "b" } })).toEqual({
      tag: "ok",
      value: source({ cloud: { keys: { EIA_API_KEY: "b" } }, home: { keys: { EIA_API_KEY: "a" }, only: { PING_URL: "p" }, settings: { id: "home" } } }, { COPY_TOKEN: "t" }),
    });
  });

  it("stops at a key that one copy lacks, and at a name of --only that no copy has, with no value", () => {
    expect(mergeCopy(TWO, { copy: "copy-c", keys: { EIA_API_KEY: "made-up-c" } })).toEqual({ tag: "err", error: ["The copy copy-c has no key COPY_TOKEN, but the copy copy-a has it."] });
    expect(mergeCopy(TWO, { copy: "copy-c", keys: { EIA_API_KEY: "made-up-c" } }, ["COPY_TOKEN"]).tag).toBe("ok");
    expect(mergeCopy(TWO, { copy: "copy-a", keys: { EIA_API_KEY: "x", COPY_TOKEN: "y" } }, ["NO_KEY"])).toEqual({ tag: "err", error: ["No copy has the key NO_KEY of --only."] });
  });

  it("gives each copy its own keys back, for each set of copies and in each order", () => {
    const keys = fc.record({ A_KEY: fc.constantFrom("1", "2"), B_KEY: fc.constantFrom("1", "2"), C_KEY: fc.constantFrom("1", "2") });
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.constantFrom("a", "b", "c"), keys), { minLength: 1, maxLength: 6 }), (parts) => {
        let merged: PrivateSource | undefined;
        for (const [copy, own] of parts) {
          const next = mergeCopy(merged, { copy, keys: own });
          if (next.tag === "err") throw new Error(next.error.join(" "));
          merged = next.value;
        }
        for (const [copy, own] of new Map(parts)) expect(keysOfCopy(merged ?? source({}), copy)).toEqual(own);
      }),
      { seed: 277, numRuns: 200 },
    );
  });
});

describe("encryptSource", () => {
  const answer = (stdout: string, calls: CommandOptions[] = []) => (_program: string, options: CommandOptions = {}): Promise<CommandResult> => {
    calls.push(options);
    return Promise.resolve({ exitCode: 0, stdout, stderr: "", success: true, duration: 1 });
  };

  it("gives the clear text only to the standard input", async () => {
    const calls: CommandOptions[] = [];
    expect(await encryptSource(TWO, ["age1aa", "age1bb"], "s.json", { run: answer(encrypted(TWO), calls) })).toEqual({ tag: "ok", value: encrypted(TWO) });
    expect(calls[0]?.args).toEqual(["encrypt", "--input-type", "json", "--output-type", "json", "--filename-override", "s.json", "--age", "age1aa,age1bb"]);
    expect(JSON.parse(String(calls[0]?.input))).toEqual(TWO);
  });

  it("refuses an output in the clear or with other names, with no value in the problem", async () => {
    const less = source({ "copy-a": TWO.copies["copy-a"] ?? {} });
    for (const text of [JSON.stringify(TWO), encrypted(less), "made-up-pass"]) {
      const sealed = await encryptSource(TWO, ["age1aa"], "s.json", { run: answer(text) });
      expect(sealed.tag).toBe("err");
      expect(JSON.stringify(sealed)).not.toContain("made-up");
    }
  });

  it("reads the recipients of the metadata", () => {
    expect(recipientsOf(JSON.stringify({ sops: { age: [{ recipient: "age1aa", enc: "x" }, { enc: "y" }] } }))).toEqual(["age1aa"]);
    for (const text of ["", "{}", '{"sops":{"age":null}}']) expect(recipientsOf(text)).toEqual([]);
  });
});

describe("parseKeysArgs", () => {
  it("reads the arguments, and refuses bad arguments", () => {
    expect(parseKeysArgs(["s.json"])).toEqual({ source: "s.json", check: false, drop: false, alone: false });
    expect(parseKeysArgs(["s.json", "--copy", "home", "--drop", "--alone"])).toEqual({ source: "s.json", copy: "home", check: false, drop: true, alone: true });
    expect(parseKeysArgs(["s.json", "--check"])?.check).toBe(true);
    expect(parseKeysArgs(["s.json", "--seal", "--recipient", "age1aa", "--recipient", "age1bb", "--only", "PING_URL"])?.seal).toEqual({ recipients: ["age1aa", "age1bb"], only: ["PING_URL"] });
    for (const bad of [["a", "--seal", "--check"], ["a", "--seal", "--drop"], ["a", "--recipient", "age1aa"], ["a", "--seal", "--recipient", "AGE-SECRET-KEY-1"], ["a", "--seal", "--only", "x"]]) expect(parseKeysArgs(bad)).toBeUndefined();
    for (const bad of [[], ["--check"], ["a", "b"], ["a", "--check", "--drop"], ["a", "--what"], ["a", "--copy"]]) expect(parseKeysArgs(bad)).toBeUndefined();
  });
});

describe("decryptSource", () => {
  it("starts sops with no shell, and gives one span for each start with no path and no value", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const context = startTelemetry({ version: "0.0.0-test", copy: "copy-a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    const calls: (readonly [string, readonly string[]])[] = [];
    const answer = (result: Partial<CommandResult>) => (program: string, options: CommandOptions = {}): Promise<CommandResult> => {
      calls.push([program, options.args ?? []]);
      return Promise.resolve({ exitCode: 0, stdout: "", stderr: "", success: true, duration: 1, ...result });
    };
    expect(await decryptSource("s.json", { run: answer({ stdout: JSON.stringify(TWO) }) })).toEqual({ tag: "ok", value: TWO });
    const bad = [
      await decryptSource("s.json", { run: answer({ exitCode: 128, success: false, stderr: "made-up-pass" }) }),
      await decryptSource("s.json", { run: answer({ exitCode: 1, success: false, error: "spawn sops ENOENT" }) }),
      await decryptSource("s.json", { run: answer({ exitCode: 1, success: false, timedOut: true }) }),
      await decryptSource("s.json", { run: answer({ stdout: "made-up-pass" }) }),
    ];
    const spans = await capture.spans();
    await context.shutdown();
    expect(calls[0]).toEqual(["sops", ["--decrypt", "--input-type", "json", "--output-type", "json", "s.json"]]);
    expect(bad.map((each) => each.tag)).toEqual(["err", "err", "err", "err"]);
    expect(spans.map((span) => [span.name, span.kind, span.attributes["process.exit.code"], span.attributes["error.type"], span.status.code])).toEqual([
      ["sops", SpanKind.CLIENT, 0, undefined, SpanStatusCode.UNSET],
      ["sops", SpanKind.CLIENT, 128, "128", SpanStatusCode.ERROR],
      ["sops", SpanKind.CLIENT, undefined, "start", SpanStatusCode.ERROR],
      ["sops", SpanKind.CLIENT, undefined, "timeout", SpanStatusCode.ERROR],
      ["sops", SpanKind.CLIENT, 0, "format", SpanStatusCode.ERROR],
    ]);
    expect(JSON.stringify([bad, spans.map((span) => [span.attributes, span.status])])).not.toMatch(/made-up-pass|s\.json/u);
  });
});

// The fake sops is a script with a first line for its program, which Windows does not start.
describe.skipIf(process.platform === "win32")("deploy.ts keys", () => {
  const DEPLOY = join(dirname(fileURLToPath(import.meta.url)), "deploy.ts");
  const setUp = (secrets: string): { readonly home: string; readonly file: string; readonly keys: (...flags: readonly string[]) => Promise<CommandResult> } => {
    const folder = mkdtempSync(join(tmpdir(), "alerts-private-source-"));
    folders.push(folder);
    const home = join(folder, "home");
    const bin = join(folder, "bin");
    mkdirSync(home);
    mkdirSync(bin);
    const file = join(folder, "source.json");
    writeFileSync(file, encrypted(TWO));
    writeFileSync(join(folder, "clear.json"), JSON.stringify(TWO));
    writeFileSync(join(bin, "sops"), `#!${process.execPath}\nprocess.stdout.write(require("node:fs").readFileSync(${JSON.stringify(join(folder, "clear.json"))}, "utf8"));\n`);
    chmodSync(join(bin, "sops"), 0o755);
    writeFileSync(join(home, "secrets.env"), secrets);
    writeFileSync(join(home, "copy.json"), `${JSON.stringify(TWO.copies["copy-a"]?.settings, null, 2)}\n`);
    const env = { ALERTS_HOME: home, PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}` };
    return { home, file, keys: (...flags) => runCommand(process.execPath, { args: [DEPLOY, "keys", file, ...flags], env, timeout: 30_000 }) };
  };

  it("passes the check for a host with each key, and fails for a host that lacks a key", async () => {
    const good = setUp("COPY_TOKEN=x\nEIA_API_KEY=x\nHEALTHCHECKS_PING_URL=x\n");
    expect(await good.keys("--check")).toMatchObject({ exitCode: 0, stdout: "The copy copy-a has 3 keys in the source. The host lacks 0 of them. The host has 0 more.\n" });
    const lacks = await setUp("COPY_TOKEN=made-up-live\nHEALTHCHECKS_PING_URL=x\n").keys("--check");
    expect(lacks.exitCode).toBe(1);
    expect(lacks.stdout).toContain("The host lacks 1 (EIA_API_KEY) of them.");
    expect(lacks.stdout + lacks.stderr).not.toContain("made-up");
  }, 60_000);

  it("changes nothing for a host with the texts of the source, and does not remove a key without --drop", async () => {
    const texts = copyTexts(TWO, "copy-a");
    if (texts.tag === "err") throw new Error(texts.error.join(" "));
    const same = await setUp(texts.value.secrets).keys("--alone");
    expect(same.stdout).toContain("The private files already have the texts of the source.");
    expect(same.exitCode).toBe(0);
    const more = setUp(`${texts.value.secrets}OLD_KEY=made-up-old\n`);
    const refused = await more.keys("--alone");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("The write removes 1 keys of the host.");
    expect(readFileSync(join(more.home, "secrets.env"), "utf8")).toContain("OLD_KEY=made-up-old");
  }, 60_000);

  // This fake of sops encrypts each value with a text that holds the value in base64. Its decrypt reads that text back.
  const FAKE = `#!${process.execPath}
const { readFileSync } = require("node:fs");
const args = process.argv.slice(2);
const each = (value, turn) => typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([name, field]) => [name, each(field, turn)])) : turn(value);
if (args[0] === "encrypt") {
  const age = args[args.indexOf("--age") + 1].split(",").map((recipient) => ({ recipient }));
  const hidden = each(JSON.parse(readFileSync(0, "utf8")), (value) => "ENC[" + Buffer.from(JSON.stringify(value)).toString("base64") + "]");
  process.stdout.write(JSON.stringify({ ...hidden, sops: { age } }));
} else {
  const { sops, ...fields } = JSON.parse(readFileSync(args.at(-1), "utf8"));
  process.stdout.write(JSON.stringify(each(fields, (value) => JSON.parse(Buffer.from(value.slice(4, -1), "base64").toString()))));
}
`;

  it("seals the private files of two hosts into one source, and the check of each host passes", async () => {
    const folder = mkdtempSync(join(tmpdir(), "alerts-private-source-"));
    folders.push(folder);
    const file = join(folder, "source.json");
    writeFileSync(join(folder, "sops"), FAKE);
    chmodSync(join(folder, "sops"), 0o755);
    const host = (copy: string, secrets: string) => {
      const home = join(folder, copy);
      mkdirSync(home);
      writeFileSync(join(home, "secrets.env"), secrets);
      writeFileSync(join(home, "copy.json"), JSON.stringify({ format: "alerts-copy/1", id: copy, rank: 0 }));
      const env = { ALERTS_HOME: home, PATH: `${folder}${delimiter}${process.env["PATH"] ?? ""}` };
      return (...flags: readonly string[]): Promise<CommandResult> => runCommand(process.execPath, { args: [DEPLOY, "keys", file, ...flags], env, timeout: 30_000 });
    };
    const a = host("copy-a", "COPY_TOKEN=made-up-token\nEIA_API_KEY=made-up-a\nPING_URL=made-up-ping\n");
    const b = host("copy-b", "COPY_TOKEN=made-up-token\n");
    const none = await a("--seal");
    expect([none.exitCode, none.stderr]).toEqual([1, "The source has no age recipient. Give the recipient of each host with --recipient.\n"]);
    const first = await a("--seal", "--recipient", "age1aa", "--recipient", "age1bb", "--only", "PING_URL");
    expect(first.stdout).toBe("The source has 0 shared keys and 1 copy, for 2 recipients. The copy copy-a has 3 keys.\n");
    const before = readFileSync(file, "utf8");
    const gap = await b("--seal");
    expect([gap.exitCode, gap.stderr]).toEqual([1, "The copy copy-b has no key EIA_API_KEY, but the copy copy-a has it.\n"]);
    expect(readFileSync(file, "utf8")).toBe(before);
    writeFileSync(join(folder, "copy-b", "secrets.env"), "COPY_TOKEN=made-up-token\nEIA_API_KEY=made-up-b\n");
    const second = await b("--seal");
    expect(second.stdout).toBe("The source has 1 shared key and 2 copies, for 2 recipients. The copy copy-b has 2 keys.\n");
    expect(recipientsOf(readFileSync(file, "utf8"))).toEqual(["age1aa", "age1bb"]);
    expect(readFileSync(file, "utf8")).not.toContain("made-up");
    for (const check of [await a("--check"), await b("--check")]) expect([check.exitCode, check.stderr]).toEqual([0, ""]);
  }, 120_000);
});
