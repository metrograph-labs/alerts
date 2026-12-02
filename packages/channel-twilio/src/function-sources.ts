/**
 * The sources of the outage Functions and the result of their build, with no esbuild (AL-112).
 *
 * `bundle.ts` makes the bundles, and `bundle-file.ts` keeps the file of them. Each reads these names from this module.
 * Thus the dynamic import of `bundle.ts` makes no import cycle (AL-265).
 */

import { fileURLToPath } from "node:url";
import { OUTAGE_PATHS } from "./outage.ts";

/**
 * The Node runtime of the Functions on the server of Twilio. Node 24 is the Active LTS runtime of
 * Twilio Functions, and Node 22 is in maintenance.
 */
export const FUNCTION_RUNTIME = "node24";

/**
 * The npm packages of the build, each with an exact version. Twilio refuses a range for the runtime
 * handler. On Node 24 the platform keeps the handler at 2.1.2 or later.
 */
export const FUNCTION_DEPENDENCIES: Readonly<Record<string, string>> = { "@twilio/runtime-handler": "2.1.2" };

/** The bundle of one Function. */
export interface FunctionBundle {
  /** The path of the Function on the domain of the service. */
  readonly path: (typeof OUTAGE_PATHS)[keyof typeof OUTAGE_PATHS];
  /** The entry is public, and it checks its own token. Twilio signs each request to a protected Function. */
  readonly visibility: "public" | "protected";
  /** The CommonJS code of the bundle. */
  readonly code: string;
}

/** The source of one Function: its path, its visibility, and its file relative to this module. */
export interface FunctionSource {
  readonly path: FunctionBundle["path"];
  readonly visibility: FunctionBundle["visibility"];
  readonly file: string;
}

/** The source file of each Function, by its path. */
export const FUNCTION_SOURCES: readonly FunctionSource[] = [
  { path: OUTAGE_PATHS.entry, visibility: "public", file: "./functions/outage.ts" },
  { path: OUTAGE_PATHS.press, visibility: "protected", file: "./functions/press.ts" },
  { path: OUTAGE_PATHS.ended, visibility: "protected", file: "./functions/ended.ts" },
  // The press of the check-in reminders (AL-273) is on the same service.
  { path: OUTAGE_PATHS.checkin, visibility: "protected", file: "./functions/checkin.ts" },
];

/**
 * The folder of this package. esbuild writes the path of each module into the bundle, relative to its working folder.
 * This folder is fixed. Thus the start folder of the process does not change the code or the version of the plan.
 */
export const PACKAGE_ROOT: string = fileURLToPath(new URL("..", import.meta.url));

/** The result of a build: the bundles and the input files, each relative to the folder of this package. */
export interface BundleBuild {
  readonly bundles: readonly FunctionBundle[];
  readonly inputs: readonly string[];
}
