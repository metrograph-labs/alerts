/**
 * The one encrypted source of the keys (`secrets.env`) and the settings (`copy.json`) of each copy. The sync of the
 * configuration does not serve these files. The source is JSON that SOPS encrypts for the age key of each host. SOPS keeps
 * the names of the fields in the clear and encrypts each value. Thus the check of the names needs no age key.
 *
 * - `format` is `PRIVATE_SOURCE_FORMAT`.
 * - `shared` has the keys with one value for all copies.
 * - `copies.<id>.keys` has the keys that each copy has with its own value. A copy with no such value is a gap, and the check fails.
 * - `copies.<id>.only` has the keys that only this copy needs. The check looks for them in no other copy.
 * - `copies.<id>.settings` is the content of `copy.json`. It can be absent. Then the command leaves the file as it is.
 *
 * A problem names a copy, a field or a key. It holds no value. It also holds no output of SOPS, because that output can quote a value.
 */
import { isDeepStrictEqual, parseArgs } from "node:util";
import { SpanKind, SpanStatusCode, trace, type Tracer } from "@opentelemetry/api";
import { err, ok, type Result } from "@mark1russell7/optional";
import { isRecord } from "@mark1russell7/optional/read";
import { parseEnvFile } from "@mark1russell7/service/host";
import { compareCodeUnits } from "@mark1russell7/text/order";
import { runCommand } from "@procedures/shell/command";
import { z } from "zod";
import { parseSecrets, SECRETS_FILE } from "./config.ts";
import { COPY_FILE, copySettings } from "./copy.ts";
import { SERVICE_NAME } from "./telemetry.ts";

/** The value of the field `format` of the source. */
export const PRIVATE_SOURCE_FORMAT = "private-source/1";

/** The time limit of one start of SOPS. The work on a small file with an age key needs no network. */
export const SOPS_LIMIT_MS = 30_000;

// The form of the name of a key, as each key of the instance has it.
const KEY_NAME = /^[A-Z][A-Z0-9_]*$/u;
// The form of a value that SOPS encrypted.
const ENCRYPTED = /^ENC\[[^\]]+\]$/u;
// The form of the public key of age.
const RECIPIENT = /^age1[0-9a-z]+$/u;

const keysSchema = z.record(z.string().regex(KEY_NAME), z.string().min(1));
const sourceSchema = z.strictObject({
  format: z.string(),
  shared: keysSchema,
  copies: z.record(z.string().min(1), z.strictObject({ keys: keysSchema.exactOptional(), only: keysSchema.exactOptional(), settings: z.record(z.string(), z.unknown()).exactOptional() })),
});

type Keys = Readonly<Record<string, string>>;

/** The part of one copy in the source: its keys and the content of its `copy.json`. */
export interface CopySource {
  readonly keys?: Keys;
  readonly only?: Keys;
  readonly settings?: Readonly<Record<string, unknown>>;
}

/** The source of the private files. In the encrypted form, each value is a text of SOPS. */
export interface PrivateSource {
  readonly format: string;
  readonly shared: Keys;
  readonly copies: Readonly<Record<string, CopySource>>;
}

// The source of a parsed JSON value, or its problems. A problem names the field only, because the message of the schema can quote a value.
function sourceOf(value: unknown): Result<PrivateSource, readonly string[]> {
  const parsed = sourceSchema.safeParse(value);
  if (parsed.success) return ok(parsed.data);
  return err([...new Set(parsed.error.issues.map((issue) => `The source of the private files: the field ${issue.path.map(String).join(".") || "(root)"} is not valid (${issue.code}).`))]);
}

function parseJson(text: string): Result<unknown, readonly string[]> {
  try {
    return ok(JSON.parse(text));
  } catch {
    // The message of the parser quotes the text, thus it does not go into the problem.
    return err(["The source of the private files is not JSON."]);
  }
}

// The paths of the values with no encryption. SOPS leaves an empty text in the clear, and the schema refuses an empty key.
function clearValues(value: unknown, path: readonly string[]): readonly string[] {
  if (Array.isArray(value)) return value.flatMap((each, index) => clearValues(each, [...path, String(index)]));
  if (isRecord(value)) return Object.entries(value).flatMap(([name, each]) => clearValues(each, [...path, name]));
  return value === null || value === "" || (typeof value === "string" && ENCRYPTED.test(value)) ? [] : [path.join(".")];
}

/**
 * This function reads the encrypted text of the source with no decrypt. A text with no metadata of SOPS is a problem, and
 * each value in the clear is a problem too. Thus a source that nobody encrypted does not pass.
 */
export function parseEncryptedSource(text: string): Result<PrivateSource, readonly string[]> {
  const json = parseJson(text);
  if (json.tag === "err") return json;
  if (!isRecord(json.value) || !isRecord(json.value["sops"])) return err(["The source of the private files has no metadata of SOPS, thus it is not encrypted."]);
  const { sops: _metadata, ...fields } = json.value;
  const clear = clearValues(fields, []);
  if (clear.length > 0) return err(clear.map((path) => `The source of the private files: the value of ${path} is not encrypted.`));
  return sourceOf(fields);
}

/** This function reads the text that SOPS decrypted. */
export function parseDecryptedSource(text: string): Result<PrivateSource, readonly string[]> {
  const json = parseJson(text);
  const source = json.tag === "err" ? json : sourceOf(json.value);
  if (source.tag === "ok" && source.value.format !== PRIVATE_SOURCE_FORMAT) return err([`The format of the source of the private files is not ${PRIVATE_SOURCE_FORMAT}.`]);
  return source;
}

/**
 * This function gives the problems of the names of the source. It is the gate between the copies: a key of `keys` that one
 * copy has and another copy lacks is a problem. A key that a copy gets from two places is a problem too.
 */
export function sourceGaps(source: PrivateSource): readonly string[] {
  const copies = Object.entries(source.copies).sort(([a], [b]) => compareCodeUnits(a, b));
  if (copies.length === 0) return ["The source of the private files has no copy."];
  const twice = copies.flatMap(([id, { keys = {}, only = {} }]) => {
    const names = [...Object.keys(keys), ...Object.keys(only)];
    const double = new Set(names.filter((name, index) => Object.hasOwn(source.shared, name) || names.indexOf(name) !== index));
    return [...double].sort(compareCodeUnits).map((name) => `The copy ${id} gets the key ${name} from two places.`);
  });
  const lacks = copies.flatMap(([id, copy]) => {
    const has = new Set([...Object.keys(source.shared), ...Object.keys(copy.keys ?? {}), ...Object.keys(copy.only ?? {})]);
    const others = copies.filter(([other]) => other !== id);
    const names = [...new Set(others.flatMap(([, other]) => Object.keys(other.keys ?? {})))].filter((name) => !has.has(name)).sort(compareCodeUnits);
    return names.map((name) => `The copy ${id} has no key ${name}, but the copy ${others.find(([, other]) => Object.hasOwn(other.keys ?? {}, name))?.[0] ?? ""} has it.`);
  });
  return [...twice, ...lacks];
}

/** This function gives the keys of one copy, or undefined when the source does not have the copy. */
export function keysOfCopy(source: PrivateSource, copy: string): Keys | undefined {
  if (!Object.hasOwn(source.copies, copy)) return undefined;
  const own = source.copies[copy];
  return { ...source.shared, ...own?.keys, ...own?.only };
}

/** The difference of the names of the keys on a host and the names of its copy in the source. */
export interface KeyDifference {
  /** The count of the keys of the copy in the source. */
  readonly count: number;
  /** The keys of the source that the host does not have, in the order of their names. */
  readonly absent: readonly string[];
  /** The keys of the host that the source does not have, in the order of their names. */
  readonly extra: readonly string[];
}

/** This function compares the names of the keys of `secrets.env` with the keys of the copy in the source. An empty value counts as no key. */
export function keyDifference(live: Keys, source: Keys): KeyDifference {
  const has = (keys: Keys, name: string): boolean => Object.hasOwn(keys, name) && keys[name] !== "";
  const names = Object.keys(source);
  return {
    count: names.length,
    absent: names.filter((name) => !has(live, name)).sort(compareCodeUnits),
    extra: Object.keys(live).filter((name) => has(live, name) && !Object.hasOwn(source, name)).sort(compareCodeUnits),
  };
}

/**
 * This function gives the text of `secrets.env` for the keys, in the order of their names. Each line reads back as its value.
 * A value that no line can hold, for example with two kinds of quotes and a line end, gives a problem with its key.
 */
export function secretsText(keys: Keys): Result<string, readonly string[]> {
  const lines: string[] = [];
  const problems: string[] = [];
  for (const name of Object.keys(keys).sort(compareCodeUnits)) {
    const value = keys[name] ?? "";
    const line = [value, `'${value}'`, JSON.stringify(value)].map((form) => `${name}=${form}`).find((each) => {
      const read = parseEnvFile(each);
      return read.problems.length === 0 && Object.keys(read.env).length === 1 && read.env[name] === value;
    });
    if (line === undefined) problems.push(`The value of ${name} does not fit on a line of the file ${SECRETS_FILE}.`);
    else lines.push(line);
  }
  if (problems.length > 0) return err(problems);
  const text = `${lines.join("\n")}\n`;
  // The start of the runtime refuses a joined line. The check here refuses the file before its write.
  const read = parseSecrets({ text });
  return read.tag === "err" ? read : ok(text);
}

/** The new texts of the private files of one copy. A source with no settings gives no text of `copy.json`. */
export interface CopyTexts {
  readonly secrets: string;
  readonly settings?: string;
}

/** This function gives the texts of the private files of one copy from the decrypted source. The gaps of the source stop it. */
export function copyTexts(source: PrivateSource, copy: string): Result<CopyTexts, readonly string[]> {
  const gaps = sourceGaps(source);
  if (gaps.length > 0) return err(gaps);
  const keys = keysOfCopy(source, copy);
  if (keys === undefined) return err([`The source of the private files has no copy ${copy}.`]);
  const secrets = secretsText(keys);
  if (secrets.tag === "err") return secrets;
  const settings = source.copies[copy]?.settings;
  if (settings === undefined) return ok({ secrets: secrets.value });
  const text = `${JSON.stringify(settings, null, 2)}\n`;
  const read = copySettings({ text });
  if (read.tag === "err") return read;
  if (read.value.id !== copy) return err([`The settings of the copy ${copy} in the source name another copy in ${COPY_FILE}.`]);
  return ok({ secrets: secrets.value, settings: text });
}

/** The private files of one copy, as its host has them. */
export interface CopyPart {
  readonly copy: string;
  /** The keys of `secrets.env`. A key with an empty value counts as no key. */
  readonly keys: Keys;
  /** The content of `copy.json`. With no value, the source keeps the settings that it has. */
  readonly settings?: Readonly<Record<string, unknown>>;
}

/**
 * This function puts the private files of one copy into the source. It makes the source when there is none. It replaces the
 * keys of the copy and keeps the values of each other copy.
 *
 * - A key with the same value in each of two or more copies goes to `shared`.
 * - A name of `only` goes to the part `only` of each copy that has it. A key that the source has in `only` stays there.
 * - Each other key goes to `keys`. Then a copy that lacks it is a gap, and the gaps stop this function.
 */
export function mergeCopy(source: PrivateSource | undefined, part: CopyPart, only: readonly string[] = []): Result<PrivateSource, readonly string[]> {
  const old = source?.copies ?? {};
  const live = Object.fromEntries(Object.entries(part.keys).filter(([, value]) => value !== ""));
  const all = new Map<string, Keys>(source === undefined ? [] : Object.keys(old).map((id) => [id, keysOfCopy(source, id) ?? {}]));
  all.set(part.copy, live);
  const ids = [...all.keys()].sort(compareCodeUnits);
  const names = [...new Set(ids.flatMap((id) => Object.keys(all.get(id) ?? {})))].sort(compareCodeUnits);
  const unknown = only.filter((name) => !names.includes(name));
  if (unknown.length > 0) return err(unknown.map((name) => `No copy has the key ${name} of --only.`));
  const single = (id: string, name: string): boolean => only.includes(name) || Object.hasOwn(old[id]?.only ?? {}, name);
  const shared = names.filter((name) => ids.length > 1 && ids.every((id) => !single(id, name) && Object.hasOwn(all.get(id) ?? {}, name) && all.get(id)?.[name] === all.get(part.copy)?.[name]));
  const pick = (keys: Keys, want: (name: string) => boolean): Keys => Object.fromEntries(names.filter((name) => Object.hasOwn(keys, name) && want(name)).map((name) => [name, keys[name] ?? ""]));
  const copies = ids.map((id): readonly [string, CopySource] => {
    const own = all.get(id) ?? {};
    const settings = id === part.copy && part.settings !== undefined ? part.settings : old[id]?.settings;
    const alone = pick(own, (name) => single(id, name));
    return [id, { keys: pick(own, (name) => !shared.includes(name) && !single(id, name)), ...(Object.keys(alone).length === 0 ? {} : { only: alone }), ...(settings === undefined ? {} : { settings }) }];
  });
  const merged: PrivateSource = { format: PRIVATE_SOURCE_FORMAT, shared: pick(live, (name) => shared.includes(name)), copies: Object.fromEntries(copies) };
  const gaps = sourceGaps(merged);
  return gaps.length > 0 ? err(gaps) : ok(merged);
}

/** This function gives the age recipients in the metadata of the encrypted source. SOPS keeps these public keys in the clear. */
export function recipientsOf(text: string): readonly string[] {
  const json = parseJson(text);
  const metadata = json.tag === "ok" && isRecord(json.value) ? json.value["sops"] : undefined;
  const age = isRecord(metadata) ? metadata["age"] : undefined;
  return Array.isArray(age) ? age.flatMap((each: unknown) => (isRecord(each) && typeof each["recipient"] === "string" ? [each["recipient"]] : [])) : [];
}

/** The parts of `decryptSource` and `encryptSource` that a test replaces. */
export interface SopsPorts {
  readonly run?: typeof runCommand;
  readonly tracer?: Tracer;
}

// One start of SOPS with its span. A problem gives the exit code or the time-out, and it gives no output of SOPS.
async function runSops<T>(call: { readonly args: readonly string[]; readonly input?: string; readonly advice: string }, read: (text: string) => Result<T, readonly string[]>, { run = runCommand, tracer = trace.getTracer(SERVICE_NAME) }: SopsPorts): Promise<Result<T, readonly string[]>> {
  const span = tracer.startSpan("sops", { kind: SpanKind.CLIENT, attributes: { "process.executable.name": "sops" } });
  const fail = (type: string, problem: string): Result<T, readonly string[]> => {
    span.setAttribute("error.type", type);
    span.setStatus({ code: SpanStatusCode.ERROR, message: problem });
    return err([problem]);
  };
  try {
    const result = await run("sops", { args: [...call.args], timeout: SOPS_LIMIT_MS, ...(call.input === undefined ? {} : { input: call.input }) });
    if (result.error !== undefined) return fail("start", "The program sops did not start. Install it on the host.");
    if (result.timedOut === true) return fail("timeout", `The program sops gave no answer in ${String(SOPS_LIMIT_MS / 1000)} s.`);
    span.setAttribute("process.exit.code", result.exitCode);
    if (!result.success) return fail(String(result.exitCode), `The program sops failed with the code ${String(result.exitCode)}. ${call.advice}`);
    const value = read(result.stdout);
    return value.tag === "ok" ? value : (fail("format", value.error.join(" ")), value);
  } finally {
    span.end();
  }
}

/**
 * This function decrypts the source with the program `sops` and no shell. SOPS finds the age key of the host by its own rules,
 * for example with the variable `SOPS_AGE_KEY_FILE`. The decrypted text stays in the memory of this process.
 *
 * - A failure gives the exit code or the time-out. It gives no output of SOPS.
 * - The span has the name of the program and its exit code. It has no path and no argument.
 */
export function decryptSource(path: string, ports: SopsPorts = {}): Promise<Result<PrivateSource, readonly string[]>> {
  return runSops({ args: ["--decrypt", "--input-type", "json", "--output-type", "json", path], advice: "Look at the age key of this host." }, parseDecryptedSource, ports);
}

/**
 * This function encrypts the source for the age recipients and gives the encrypted text. The clear text goes to the standard
 * input of `sops`. It goes to no file and to no argument. SOPS reads that input from version 3.10 on.
 *
 * The name of the file only selects the rules of SOPS. The function refuses an output with a value in the clear or with other names.
 */
export function encryptSource(source: PrivateSource, recipients: readonly string[], file: string, ports: SopsPorts = {}): Promise<Result<string, readonly string[]>> {
  const args = ["encrypt", "--input-type", "json", "--output-type", "json", "--filename-override", file, "--age", recipients.join(",")];
  const read = (text: string): Result<string, readonly string[]> => {
    const parsed = parseEncryptedSource(text);
    if (parsed.tag === "err") return parsed;
    const same = isDeepStrictEqual(namesOf(parsed.value), namesOf(source));
    return same ? ok(text) : err(["The program sops gave a source with other names. The command writes nothing."]);
  };
  return runSops({ args, input: JSON.stringify(source, null, 2), advice: "Look at the recipients. The version of sops must be 3.10 or later." }, read, ports);
}

// The names of the keys of each part, with no value.
function namesOf({ shared, copies }: PrivateSource): unknown {
  return [Object.keys(shared), Object.entries(copies).map(([id, { keys = {}, only = {}, settings }]) => [id, Object.keys(keys), Object.keys(only), settings === undefined])];
}

/** The arguments of `deploy.ts keys`. */
export interface KeysArgs {
  /** The path of the encrypted source. */
  readonly source: string;
  /** The id of the copy for a new host with no `copy.json`. A host with the file uses the id of the file. */
  readonly copy?: string;
  /** With this value, the command only compares the names. It decrypts nothing and writes nothing. */
  readonly check: boolean;
  /** With this value, the write can remove a key that the source does not have. */
  readonly drop: boolean;
  readonly alone: boolean;
  /** With this value, the command puts the private files of this host into the source, and it writes no file of the home folder. */
  readonly seal?: {
    /** The new age recipients. The recipients of the source stay. */
    readonly recipients: readonly string[];
    /** The names of the keys that not each copy needs. */
    readonly only: readonly string[];
  };
}

/**
 * This function reads the arguments of `deploy.ts keys`, or gives undefined for bad arguments. They are
 * `<source> [--copy <id>] [--check | --seal [--recipient <age>]... [--only <name>]... | [--drop] [--alone]]`.
 */
export function parseKeysArgs(args: readonly string[]): KeysArgs | undefined {
  const flag = { type: "boolean", default: false } as const;
  const many = { type: "string", multiple: true, default: [] as string[] } as const;
  try {
    const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, options: { copy: { type: "string" }, check: flag, drop: flag, alone: flag, seal: flag, recipient: many, only: many } });
    const [source, ...rest] = positionals;
    if (source === undefined || source === "" || rest.length > 0 || values.copy === "") return undefined;
    const { check, drop, alone, seal, recipient: recipients, only } = values;
    if ((check || seal) && (drop || alone)) return undefined;
    if (seal ? check : recipients.length + only.length > 0) return undefined;
    if (!recipients.every((each) => RECIPIENT.test(each)) || !only.every((each) => KEY_NAME.test(each))) return undefined;
    return { source, ...(values.copy === undefined ? {} : { copy: values.copy }), check, drop, alone, ...(seal ? { seal: { recipients, only } } : {}) };
  } catch {
    // The parser throws for an unknown flag or for a flag with no value.
    return undefined;
  }
}

/** This function gives the line of a difference for the output: counts and names, and no value. */
export function differenceText(copy: string, { count, absent, extra }: KeyDifference): string {
  const list = (names: readonly string[]): string => (names.length === 0 ? "0" : `${String(names.length)} (${names.join(", ")})`);
  return `The copy ${copy} has ${String(count)} keys in the source. The host lacks ${list(absent)} of them. The host has ${list(extra)} more.`;
}
