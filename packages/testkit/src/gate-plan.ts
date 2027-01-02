/**
 * The timed gates that a pull request needs. The script `scripts/gate-plan.ts` starts this module in the job `changes`
 * of `gates.yml` and `start-gate.yml`.
 *
 * The inputs of a gate are the files that its programs load, thus no hand list says what a gate reads:
 *
 * - The programs are the scripts that the job of the gate names, or the scripts of the start case of `capacity-app.json`.
 * - {@link closureOf} walks their imports, also through the packages of the workspace. A type import does not run, thus the
 *   walk leaves it out.
 * - A string that names a file of the repository makes that file an input: a fixture, or the program of a child process.
 * - The lock file is an input when it changes a package that the full walk imports.
 *
 * The runtime imports each source and each channel, and a gate fakes only some of them. The field `packages` names the
 * packages that a gate measures. The nightly run of `main` measures the others for the start gate and Measure fold.
 *
 * The plan fails closed. A path that no gate reads and that no class of {@link KNOWN} holds starts each gate. A walk that
 * fails starts its gate. This module imports only `node:` modules, because the job has no installed package.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";

/** The name of the lock file. */
export const LOCK = "pnpm-lock.yaml";

/** The workflow that holds the gates, other than the start gate. */
export const GATES_FILE = ".github/workflows/gates.yml";

const TESTKIT = "packages/testkit";

/** One timed gate. */
export interface Gate {
  /** The name of the gate in the output `gates` of the script. */
  readonly id: string;
  /** The workflow with the programs of the gate. */
  readonly workflow: string;
  /** The jobs of the workflow that start the programs. Without it, the programs are the scripts of the start case. */
  readonly jobs?: readonly string[];
  /** The start files that no job names. */
  readonly entries?: readonly string[];
  /** The files that the gate reads and that the walk does not reach. */
  readonly files?: readonly string[];
  /** The folders of the workspace packages that the gate measures. The testkit is always one. Without it, each package is. */
  readonly packages?: readonly string[];
  /** The start of each path that can start the gate. Without it, each file of the walk can. */
  readonly within?: readonly string[];
}

const FEED = ["core", "runtime", "fetch", "rates", "format-cap", "format-nws", "shapes-nws", "source-nws-api", "channel-pushover", "channel-twilio"];

/** The timed gates of a pull request. */
export const GATES: readonly Gate[] = [
  { id: "faults", workflow: GATES_FILE, jobs: ["faults-cases"], packages: [...FEED, "channel-sounder", "channel-webhook", "source-iem", "source-ipaws", "source-nwws", "source-nwr"] },
  { id: "nwr", workflow: GATES_FILE, jobs: ["nwr-decode"], within: ["packages/source-nwr/"] },
  // The seed of the home uses most of the core. The gate measures the runtime, and the two parts of the core in its long steps.
  {
    id: "blocks",
    workflow: GATES_FILE,
    jobs: ["blocks-measure"],
    within: ["packages/runtime/src/", "packages/core/src/history.ts", "packages/core/src/merge.ts", "packages/shapes-nws/src/", `${TESTKIT}/scripts/`, `${TESTKIT}/src/view-steps.ts`, `${TESTKIT}/src/seed-`],
  },
  { id: "merge", workflow: GATES_FILE, jobs: ["merge-measure"], within: ["packages/core/src/merge.ts", `${TESTKIT}/scripts/`] },
  // The child of the pair loads two trees and measures `rebuild` of `state.ts` on a log of `log.ts`, thus the walk starts there too.
  {
    id: "fold",
    workflow: ".github/workflows/measure-fold.yml",
    jobs: ["measure", "pair"],
    entries: ["packages/runtime/src/state.ts", "packages/runtime/src/log.ts"],
    files: [GATES_FILE],
    packages: ["core"],
  },
  // The fakes of the start case serve these sources and channels.
  { id: "start-gate", workflow: ".github/workflows/start-gate.yml", files: ["capacity-app.json"], packages: [...FEED, "source-gtfs-alerts", "source-gdelt"] },
];

/**
 * The gates with no check in the ruleset of `main`. The merge queue does not wait for them, thus a pull request starts them
 * also when `main` has a merge queue.
 */
export const NOT_REQUIRED: readonly string[] = ["fold"];

/**
 * This function tells if a list of the rules of a branch has a merge queue. The list is the answer of the GitHub API
 * `/rules/branches/{branch}`.
 */
export function hasMergeQueue(rules: unknown): boolean {
  return Array.isArray(rules) && rules.some((rule: unknown) => typeof rule === "object" && rule !== null && "type" in rule && rule.type === "merge_queue");
}

/** The files that decide the plan. A change of one of them starts each gate. */
export const PLAN: readonly string[] = [`${TESTKIT}/src/gate-plan.ts`, `${TESTKIT}/scripts/gate-plan.ts`];

/** The classes of the paths that the plan knows. Such a path starts only the gates that read it. Any other path starts each gate. */
export const KNOWN: readonly RegExp[] = [
  // Text, tests, the other workflows and the site. No gate loads them.
  /\.md$/,
  /\.test\.ts$/,
  /^(?:docs|notes|bridges|\.changeset|\.github|packages\/site)\//,
  // The code and the data of a package. The walk and the names in the programs give the gates that read them.
  /^packages\/[\w-]+\/(?:src|scripts|test|fixtures|data|texts)\//,
  // The settings of the tools. Node starts each program from its source, with no build. The lock file holds the packages.
  /^(?:packages\/[\w-]+\/)?(?:package\.json|LICENSE|tsconfig[\w.]*\.json|tsdown\.config\.ts|vitest\.config\.ts)$/,
  /^(?:pnpm-lock\.yaml|pnpm-workspace\.yaml|renovate\.json|ste\.config\.json|capacity-app\.json|\.dependency-cruiser\.ts|\.gitignore|\.gitattributes)$/,
];

/**
 * The count of the imports that the walk cannot read, by file. `block-watch.ts` starts a worker from its own text.
 * `fold-pair.ts` loads the runtime and the core of two trees.
 */
const KNOWN_OPAQUE: Readonly<Record<string, number>> = {
  "packages/runtime/src/block-watch.ts": 1,
  [`${TESTKIT}/scripts/fold-pair.ts`]: 3,
};

/** This function gives a source text with no comments. A comment names files that no program reads. */
const codeOf = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const STATIC_IMPORT = /^\s*(?:import|export)\s+(?!type\s)(?:[^"';]*?\sfrom\s+)?"([^"]+)"/gm;
const TYPE_IMPORT = /^\s*(?:import|export)\s+type\s+[^"';]*?\sfrom\s+"[^"]+"/gm;
const DYNAMIC_IMPORT = /(?<!typeof )\bimport\("([^"]+)"\)/g;

/** This function gives the targets of the imports of a source text at run time. */
export function importsOf(source: string): readonly string[] {
  const code = codeOf(source);
  return [...code.matchAll(STATIC_IMPORT), ...code.matchAll(DYNAMIC_IMPORT)].map((match) => match[1] ?? "");
}

/** This function counts the forms of import in a source text that {@link importsOf} does not read. */
export function opaqueImports(source: string): number {
  const rest = codeOf(source).replace(TYPE_IMPORT, "").replace(STATIC_IMPORT, "").replace(/\bimport\("[^"]+"\)/g, "");
  return [...rest.matchAll(/^\s*import\b(?!\.meta|\s*:)|\bimport\(|\brequire\(|\bnew Worker\(/gm)].length;
}

/** A record of unknown values. */
type Json = Readonly<Record<string, unknown>>;
const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** One package of the workspace: its folder in the repository and its manifest. */
interface Member {
  readonly folder: string;
  readonly manifest: Json;
}

/** This function gives each package of the workspace by its name. */
function membersOf(root: string): ReadonlyMap<string, Member> {
  const members = new Map<string, Member>();
  for (const name of readdirSync(join(root, "packages"))) {
    const file = join(root, "packages", name, "package.json");
    if (!existsSync(file)) continue;
    const manifest: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (isJson(manifest) && typeof manifest["name"] === "string") members.set(manifest["name"], { folder: `packages/${name}`, manifest });
  }
  return members;
}

/** This function gives the file of an import of a workspace package, or throws when the manifest does not name one. */
function entryOf({ folder, manifest }: Member, subpath: string): string {
  const exported = manifest["exports"];
  let target: unknown = isJson(exported) ? exported[subpath] : subpath === "." ? (exported ?? manifest["main"]) : undefined;
  if (isJson(target)) target = target["import"] ?? target["default"];
  if (typeof target !== "string") throw new Error(`The package ${folder} has no file for ${subpath}.`);
  return posix.join(folder, target);
}

/** The result of a walk. */
export interface Closure {
  /** The files that the start files reach, as repository paths in sorted order. */
  readonly files: readonly string[];
  /** The npm packages that the files import, by the folder of the package that imports them. */
  readonly npm: ReadonlyMap<string, readonly string[]>;
}

/** This function gives the data files of each package by their base name. */
function dataFilesOf(root: string): ReadonlyMap<string, readonly string[]> {
  const files = readdirSync(join(root, "packages")).flatMap((name) =>
    ["fixtures", "data", "src/data"].flatMap((folder) => {
      const at = join(root, "packages", name, folder);
      return existsSync(at) ? readdirSync(at, { recursive: true, encoding: "utf8" }).map((file) => `packages/${name}/${folder}/${file.split("\\").join("/")}`) : [];
    }),
  );
  return Map.groupBy(files, (file) => posix.basename(file));
}

/** This function gives the files that a source file names in a string. A string is a path, or the base name of a data file. */
function namedIn(root: string, file: string, source: string, data: ReturnType<typeof dataFilesOf>): readonly string[] {
  return [...codeOf(source).matchAll(/["'`]((?:\.{1,2}\/)*[\w@-][\w@./-]*\.[a-z0-9]+)["'`]/g)].flatMap((match) => {
    const name = match[1] ?? "";
    if (!name.includes("/")) return data.get(name) ?? [];
    const found = [posix.join(posix.dirname(file), name), posix.join(...file.split("/").slice(0, 2), name), name].find((path) => path.startsWith("packages/") && statSync(join(root, path), { throwIfNoEntry: false })?.isFile());
    return found === undefined || found.endsWith("package.json") ? [] : [found];
  });
}

/**
 * This function walks the imports from the start files, also into the packages of the workspace.
 *
 * With `packages`, the walk goes only into these folders of `packages/` and into the testkit. It throws an error for a file
 * that does not exist and for an unknown form of import. It also throws one for an import that a manifest does not name.
 */
export function closureOf(root: string, starts: readonly string[], packages?: readonly string[]): Closure {
  const members = membersOf(root);
  const data = dataFilesOf(root);
  const inside = (path: string): boolean => packages === undefined || [...packages, "testkit"].includes(path.split("/")[1] ?? "");
  const seen = new Set<string>();
  const npm = new Map<string, Set<string>>();
  const stack = [...starts];
  while (stack.length > 0) {
    const file = stack.pop();
    if (file === undefined || seen.has(file)) continue;
    if (!existsSync(join(root, file))) throw new Error(`The walk found no file ${file}.`);
    seen.add(file);
    if (!file.endsWith(".ts")) continue;
    const source = readFileSync(join(root, file), "utf8");
    const opaque = opaqueImports(source);
    if (opaque !== (KNOWN_OPAQUE[file] ?? 0)) throw new Error(`The file ${file} has ${String(opaque)} imports that the walk cannot read.`);
    stack.push(...namedIn(root, file, source, data).filter(inside));
    for (const target of importsOf(source)) {
      if (target.startsWith("node:")) continue;
      if (target.startsWith(".")) {
        stack.push(posix.join(posix.dirname(file), target));
        continue;
      }
      const name = target.split("/").slice(0, target.startsWith("@") ? 2 : 1).join("/");
      const member = members.get(name);
      if (member === undefined) {
        const folder = file.split("/").slice(0, 2).join("/");
        npm.set(folder, (npm.get(folder) ?? new Set()).add(name));
      } else if (inside(member.folder)) {
        stack.push(entryOf(member, `.${target.slice(name.length)}`));
      }
    }
  }
  return { files: [...seen].sort(), npm: new Map([...npm].map(([folder, names]) => [folder, [...names].sort()])) };
}

/** This function gives the scripts that some jobs of a workflow start, as repository paths. It leaves out the comments. */
export function programsOf(text: string, jobs: readonly string[]): readonly string[] {
  const lines = text.split("\n").filter((line) => !/^\s*#/.test(line));
  const programs = jobs.flatMap((job) => {
    const from = lines.indexOf(`  ${job}:`);
    if (from === -1) throw new Error(`The workflow has no job ${job}.`);
    const length = lines.slice(from + 1).findIndex((line) => /^ {0,2}\S/.test(line));
    const block = lines.slice(from, length === -1 ? undefined : from + 1 + length).join("\n");
    const folder = /working-directory: (packages\/[\w-]+)/.exec(block)?.[1] ?? "";
    return [...block.matchAll(/(?<![\w./-])(packages\/[\w-]+\/)?(scripts\/[\w-]+\.ts)\b/g)].map((match) => (match[1] === undefined ? posix.join(folder, match[2] ?? "") : match[0]));
  });
  if (programs.length === 0) throw new Error(`The jobs ${jobs.join(" ")} name no program.`);
  return [...new Set(programs)];
}

/** This function gives each script of the start case of `capacity-app.json`, as a repository path. */
export function caseScripts(value: unknown): readonly string[] {
  if (Array.isArray(value)) return value.flatMap(caseScripts);
  if (!isJson(value)) return [];
  const { argv, cwd } = value;
  const own = Array.isArray(argv) && typeof cwd === "string" ? argv.filter((arg): arg is string => typeof arg === "string" && arg.endsWith(".ts")).map((arg) => posix.join(cwd, arg)) : [];
  return [...new Set([...own, ...Object.values(value).flatMap(caseScripts)])];
}

/** The inputs of a gate. */
export interface Inputs {
  /** The paths of the files, from the root of the repository, in sorted order. */
  readonly files: readonly string[];
  /** The npm packages of the full walk, by the folder of the package that imports them. */
  readonly npm: ReadonlyMap<string, readonly string[]>;
}

/** This function gives the inputs of a gate. It throws an error when the walk fails, or when the gate has no program. */
export function inputsOf(root: string, gate: Gate): Inputs {
  const read = (file: string): string => readFileSync(join(root, file), "utf8");
  const programs = gate.jobs === undefined ? caseScripts(JSON.parse(read("capacity-app.json"))) : programsOf(read(gate.workflow), gate.jobs);
  if (programs.length === 0) throw new Error(`The gate ${gate.id} has no program.`);
  const starts = [...programs, ...(gate.entries ?? [])];
  const full = closureOf(root, starts);
  const { files } = gate.packages === undefined ? full : closureOf(root, starts, gate.packages);
  const walked = files.filter((file) => gate.within === undefined || gate.within.some((start) => file.startsWith(start)));
  // The manifest of a package gives the file of each import of it.
  const manifests = [...new Set(walked.map((file) => `${file.split("/").slice(0, 2).join("/")}/package.json`))];
  return { files: [...new Set([...walked, ...manifests, ...(gate.files ?? []), gate.workflow])].sort(), npm: full.npm };
}

/** The part of a lock file that this module reads. */
interface PnpmLock {
  readonly importers: ReadonlyMap<string, { readonly packages: readonly string[] }>;
}

/** The part of `@mark1russell7/package-id/lockfile` that this module uses. */
export interface LockReader {
  parsePnpmLock(text: string): PnpmLock;
  closureChange(before: PnpmLock, after: PnpmLock, roots: readonly string[]): { readonly settings: readonly string[]; readonly packages: readonly { readonly purl: string }[] };
}

/** This function cuts a lock file to the packages that a gate imports, thus a tool of a package is not in the closure. */
function cut(lock: PnpmLock, npm: Inputs["npm"]): PnpmLock {
  const importers = [...npm].map(([folder, names]) => {
    const importer = lock.importers.get(folder);
    if (importer === undefined) throw new Error(`The lock file has no entry for ${folder}.`);
    const packages = importer.packages.filter((key) => names.includes(key.slice(0, key.indexOf("@", 1))));
    if (packages.length !== names.length) throw new Error(`The lock file holds ${String(packages.length)} of the ${String(names.length)} packages of ${folder}.`);
    return [folder, { ...importer, packages, links: [], fingerprint: "" }] as const;
  });
  return { ...lock, importers: new Map(importers) };
}

/** This function gives the reason that a change of the lock file starts a gate, or undefined. The gate starts with no reader, and after an error of the reader. */
export function lockReason(reader: LockReader | undefined, before: string, after: string, npm: Inputs["npm"]): string | undefined {
  if (reader === undefined) return `${LOCK}, with no reader of the lock file`;
  try {
    const { settings, packages } = reader.closureChange(cut(reader.parsePnpmLock(before), npm), cut(reader.parsePnpmLock(after), npm), [...npm.keys()]);
    const first = [...settings, ...packages.map(({ purl }) => purl)][0];
    return first === undefined ? undefined : `${first} in ${LOCK}`;
  } catch (error) {
    return `${LOCK}, because the reader failed: ${String(error)}`;
  }
}

/** This function tells if a manifest changes a field that Node reads. The lock file holds the dependencies, and a release changes only the version. */
export function manifestChanges(before: string | undefined, after: string | undefined): boolean {
  const fields = (text: string | undefined): string => {
    const manifest: unknown = JSON.parse(text ?? "null");
    return JSON.stringify(isJson(manifest) ? ["name", "type", "main", "exports", "imports"].map((field) => manifest[field] ?? null) : null);
  };
  return fields(before) !== fields(after);
}

/**
 * This function tells if a diff with no context changes only the pins of the actions `changes` and `gate-summary`.
 * No gate job uses them, and each run of the workflow uses the new pins.
 */
export function onlyPlanPins(diff: string): boolean {
  const lines = diff.split("\n").filter((line) => /^[+-](?!--|\+\+)/.test(line));
  const removed = lines.filter((line) => line.startsWith("-")).length;
  return removed > 0 && removed * 2 === lines.length && lines.every((line) => /^.\s*(?:- )?uses: [\w./-]+\/actions\/(?:changes|gate-summary)@[0-9a-f]{40}(?: # .*)?$/.test(line));
}

/** This function gives the inputs of each gate, in the order of the gates. A gate whose walk fails gets the cause. */
export const inputsOfEach = (root: string, gates: readonly Gate[] = GATES): readonly (Inputs | string)[] =>
  gates.map((gate) => {
    try {
      return inputsOf(root, gate);
    } catch (error) {
      return `the walk failed: ${String(error)}`;
    }
  });

/** This function gives the reason of each gate that a change starts. Each other gate gets undefined. The inputs are the result of `inputsOfEach` for the same gates. */
export function planOf(
  inputs: readonly (Inputs | string)[],
  changed: readonly string[],
  lock: (npm: Inputs["npm"]) => string | undefined,
  gates: readonly Gate[] = GATES,
): ReadonlyMap<string, string | undefined> {
  const every = changed.find((path) => PLAN.includes(path)) ?? changed.find((path) => !KNOWN.some((known) => known.test(path)));
  return new Map(
    gates.map((gate, at) => {
      const found = inputs[at];
      if (found === undefined || typeof found === "string") return [gate.id, found ?? "the gate has no inputs"];
      if (every !== undefined) return [gate.id, `${every} (each gate)`];
      return [gate.id, changed.find((path) => found.files.includes(path)) ?? (changed.includes(LOCK) ? lock(found.npm) : undefined)];
    }),
  );
}
