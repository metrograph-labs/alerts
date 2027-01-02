/**
 * This module holds the API of the runtime on the loopback address: seven read-only routes and the built local page (AL-212).
 *
 * - Each route is a procedure of the one procedures host (`runtimeHost`). The path of the route is the key of its procedure.
 * - The URLs did not change. Thus `deploy.ts`, the page and each reader of an older build need no change.
 * - Each procedure changes nothing (`effects.writes` is empty), and the face of the API serves only these procedures.
 */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { packMap, type CopyWatch, type FeedPayload, type FetchFailure, type HealthPayload, type HistoryPayload, type Instant, type InterestsPayload, type MapPayload, type SourceId } from "@mark1russell7/alerts";
import { findFilesAsync } from "@mark1russell7/files";
import { createProcedure, type AnyProcedure } from "@procedures/client";
import { ServerError } from "@procedures/client/server";
import { FOLDER_CONTENT_SECURITY_POLICY } from "@mark1russell7/service/http-folder";
import * as z from "zod";
import type { RuntimeLoop } from "./loop.ts";
import type { ModeStatus } from "./observe.ts";
import type { OutageDeployState } from "./outage.ts";

/** The address of each server of the service. Only this computer reaches the API and the probes. */
export const LOOPBACK = "127.0.0.1";

/** These are the options of the API of the service. */
export interface ApiOptions {
  /** This number is the port of the API. */
  readonly port: number;
  /** The loop of the runtime. The route `GET /status` reads it. */
  readonly loop: RuntimeLoop;
  /**
   * This function gives the payload of the route `GET /map`. The payload holds the labels and the positions of the places,
   * thus only the loopback address serves it. Without the function, the API has no map route.
   */
  readonly map?: (() => MapPayload) | undefined;
  /**
   * This function gives the payload of the route `GET /health`: the health of each part of the system. Its coverage holds
   * the ids of the places, thus only the loopback address serves it. Without the function, the API has no health route.
   */
  readonly health?: (() => HealthPayload) | undefined;
  /**
   * This function gives the payload of the route `GET /history` for a value of the query `since`. The levels come from the
   * watches of the people, thus only the loopback address serves it. Without the function, the API has no history route.
   */
  readonly history?: ((since: Instant | null) => HistoryPayload | Promise<HistoryPayload>) | undefined;
  /**
   * This function gives the payload of the route `GET /feed` for a value of the query `since` (AL-293). The feed has no
   * person, no place and no level of a person, thus other products can read it. Without the function, the API has no feed route.
   */
  readonly feed?: ((since: Instant | null) => FeedPayload | Promise<FeedPayload>) | undefined;
  /**
   * This function gives the payload of the route `GET /interests`: the rows of the interest graph of each person. It
   * holds the labels of the places, thus only the loopback address serves it. Without the function, the API has no such route.
   */
  readonly interests?: (() => InterestsPayload) | undefined;
  /**
   * This function gives the hosts of the sources that rest after a failure, for the route `GET /hosts`. Without the function, the API
   * has no such route.
   */
  readonly hosts?: (() => HostsPayload) | undefined;
  /**
   * The folder of the built local page (`pageFolder`). The path `/` gives its file `PAGE_INDEX`. The page and the route
   * `GET /map` have one origin. Thus the policy of the page (`PAGE_HEADERS`) lets the page read the map. Without the folder,
   * the API serves no page.
   */
  readonly page?: string | undefined;
  /** The worker of the deploy of the outage call. The route `GET /status` reads its state. */
  readonly outage?: { state(): OutageDeployState };
  /** The files of the start of the runtime. The route `GET /status` gives them. */
  readonly start?: StartStatus;
  /** The watches of the other copies. The route `GET /status` gives the time of the last read of each copy (AL-186). */
  readonly copies?: { watches(): readonly CopyWatch[] } | undefined;
}

/** The last read of another copy (AL-186). A deploy stops the runtime only when each other copy had a recent read. */
export interface CopyReadLine {
  /** The id of the other copy, from `copy.json`. */
  readonly copy: string;
  /** The time of the last read that passed, or `null` before the first read. */
  readonly readAt: Instant | null;
  /**
   * The first read that told that the copy is not steady, or `null` (AL-204). A copy that started a short time ago is not
   * steady. A copy of an older build tells nothing, thus it has `null`.
   */
  readonly unsteadySince: Instant | null;
  /**
   * The end of the deploy mark of the copy, or `null` (AL-208). A deploy of this host does not stop the runtime before that
   * time. A copy of an older build tells nothing, thus it has `null`.
   */
  readonly deployUntil: Instant | null;
}

/** The answer of `GET /hosts`: the hosts of the sources that rest after a failure. No request goes to such a host before its end. */
export interface HostsPayload {
  /** The time of the answer. */
  readonly at: Instant;
  /** The hosts that rest, in the sequence of their names. A short backoff of a direct request, which is not one of a source, is not in the list. */
  readonly hosts: readonly HostLine[];
}

/** One host that rests. */
export interface HostLine {
  readonly host: string;
  /** The end of the rest. */
  readonly until: Instant;
  /** The kind of the failure that started the rest, for example `rate-limited`. */
  readonly kind: FetchFailure["kind"];
  /** The message of that failure. It has no key of a source. */
  readonly reason: string;
}

/**
 * The files of the start: the private files, or the last good set (`reload.ts`). A runtime on the last good set has the count
 * of the reasons. The reasons are in the output of the runtime, and the status holds no reason.
 */
export interface StartStatus {
  readonly use: "files" | "good";
  readonly reasons: number;
}

/**
 * The answer of `GET /status`. It has the times and the counts of the last pass, and no incident,
 * place or person. Thus a log or a watcher that reads it gets no private value.
 */
export interface Status {
  /** The time of the last pass that ended, or `null` before the first pass. */
  readonly at: Instant | null;
  /** The wake time of the last pass, or `null` when it has none. */
  readonly wakeAt: Instant | null;
  /** The sources that the last pass fetched. */
  readonly fetched: readonly SourceId[];
  /** The count of the sends of the last pass. */
  readonly sent: number;
  /** The count of the conflicts of the last pass. */
  readonly conflicts: number;
  /** The reason that the loop is stuck, or `null`. */
  readonly stuck: string | null;
  /** The state of the deploy of the outage call. An instance with no outage call has no field. */
  readonly outage?: OutageDeployState;
  /** The files of the start. A runtime with no start files, for example a test, has no field. */
  readonly start?: StartStatus;
  /** The mode of each source of the last pass (AL-73): observe or live, with the rate and the share of each source that observes. */
  readonly modes?: readonly ModeStatus[];
  /** The last read of each other copy (AL-186). A runtime with no other copy has no field. */
  readonly copies?: readonly CopyReadLine[];
}

/** The problem of a request with a bad query. The route gives its text in an error answer with the status 400. */
export interface QueryProblem {
  readonly problem: string;
}

// The digits of a time in milliseconds since the epoch: no sign, no fraction and no zero before another digit.
const WHOLE = /^(0|[1-9][0-9]*)$/;

/**
 * This function reads the query `since` of the history route: the query of the metadata of the call. No value gives `null`.
 * A value that is not a whole number of milliseconds, or two values, give a problem.
 */
export function sinceOf(query: unknown): Instant | null | QueryProblem {
  const value = typeof query === "object" && query !== null ? (query as Record<string, unknown>)["since"] : undefined;
  if (value === undefined) return null;
  if (typeof value !== "string" || !WHOLE.test(value) || !Number.isSafeInteger(Number(value))) {
    return { problem: "The query since is one time in milliseconds since the epoch: a whole number with no sign." };
  }
  return Number(value);
}

/**
 * The headers of each file of the local page. The page loads only its own scripts, styles, images and fonts, and it connects
 * only to its own origin. No page shows it in a frame.
 */
export const PAGE_HEADERS: Readonly<Record<string, string>> = Object.freeze({ "Content-Security-Policy": FOLDER_CONTENT_SECURITY_POLICY, "X-Frame-Options": "DENY" });

/** The file of the built local page that the path `/` gives. */
export const PAGE_INDEX = "local.html";

/** This function gives the folder of the built local page in a checkout, from the folder of the package `runtime`. */
export const pageFolder = (root: string): string => join(root, "..", "site", "dist");

/** The state of the built local page of a checkout: current, older than its source files, or not built. */
export type PageState = "current" | "stale" | "missing";

/**
 * The source files of the local page, as globs in the folder `packages`. The page bundles the core and a source package.
 * Thus the globs hold the source folder of each package. A change of another package gives a build that has no effect.
 */
export const PAGE_SOURCES: readonly string[] = ["*/src/**", "site/*.html", "site/vite.config.ts"];

/**
 * This function gives the state of the page from the time of its index file and the times of its source files. The
 * page is stale when a source file is newer than the index file. The times are in milliseconds.
 */
export function pageStateOf(indexTime: number | undefined, sourceTimes: readonly number[]): PageState {
  if (indexTime === undefined) return "missing";
  return sourceTimes.some((time) => time > indexTime) ? "stale" : "current";
}

/**
 * This function reads the state of the built local page of a checkout, from the folder of the package `runtime`. A move
 * of the checkout to a new commit writes the changed source files. Thus the page is stale until the next build.
 */
export async function readPageState(root: string): Promise<PageState> {
  const indexTime = await stat(join(pageFolder(root), PAGE_INDEX)).then(
    (stats) => stats.mtimeMs,
    () => undefined,
  );
  if (indexTime === undefined) return "missing";
  const sources = await findFilesAsync({ root: join(root, ".."), include: PAGE_SOURCES });
  const times = await Promise.all(
    sources.map((path) =>
      stat(path).then(
        (stats) => stats.mtimeMs,
        () => 0,
      ),
    ),
  );
  return pageStateOf(indexTime, times);
}

/** The command that builds the local page, from the root of the checkout. */
export const PAGE_BUILD = "pnpm --filter ./packages/site build";

/** This function gives the warning of a page state, or `undefined` for a current page. The warning holds no path. */
export function pageWarning(state: PageState): string | undefined {
  switch (state) {
    case "missing":
      return `The local page is not built, thus the path / gives 404. Build it: ${PAGE_BUILD}`;
    case "stale":
      return `The local page is older than the source files of this checkout. Build it again: ${PAGE_BUILD}`;
    case "current":
      return undefined;
  }
}

/** This function gives the status of the loop, the outage deploy, the start and the reads of the other copies. */
export function statusOf(loop: RuntimeLoop, outage?: { state(): OutageDeployState }, start?: StartStatus, copies?: { watches(): readonly CopyWatch[] }): Status {
  const last = loop.last();
  return {
    at: last?.at ?? null,
    wakeAt: last?.wakeAt ?? null,
    fetched: last?.fetched ?? [],
    sent: last?.delivery?.sent.length ?? 0,
    conflicts: last?.conflicts.length ?? 0,
    stuck: loop.stuck() ?? null,
    ...(outage === undefined ? {} : { outage: outage.state() }),
    ...(start === undefined ? {} : { start }),
    ...(last?.modes === undefined ? {} : { modes: last.modes }),
    ...(copies === undefined ? {} : { copies: copies.watches().map((watch) => ({ copy: watch.copy, readAt: watch.read?.at ?? null, unsteadySince: watch.unsteadySince ?? null, deployUntil: watch.deployUntil ?? null })) }),
  };
}

/** The paths of the routes of the API. Each path is also the key of its procedure. The face of the API takes only these paths. */
export const API_PATHS = ["/status", "/map", "/health", "/history", "/interests", "/feed", "/hosts"] as const;

/** The path of a route of the API. */
export type ApiPath = (typeof API_PATHS)[number];

/** This function gives the key of the procedure of a route: its path with no slash. */
export const apiKeyOf = (path: ApiPath): string => path.slice(1);

/** This function tells if a request is a call of a route of the API: a `GET` on one of `API_PATHS`, with any query. */
export function isApiRequest(req: { readonly method?: string | undefined; readonly url?: string | undefined }): boolean {
  if (req.method !== "GET") return false;
  const url = req.url ?? "";
  const end = url.indexOf("?");
  const path = end === -1 ? url : url.slice(0, end);
  return API_PATHS.some((each) => each === path);
}

// One read-only procedure of a route: no input, and the payload of the route.
const route = (path: ApiPath, description: string, reads: string, work: (query: unknown) => unknown): AnyProcedure =>
  createProcedure()
    .path([apiKeyOf(path)])
    .input(z.strictObject({}))
    .output(z.unknown())
    .meta({ description, effects: { reads: [reads], writes: [] } })
    .handler(async (_input, context): Promise<unknown> => work(context.metadata["query"]))
    .build();

/**
 * This function gives the procedures of the routes of the API. The route `GET /status` is always there. Each other route is
 * there only with its function. A bad query of `GET /history` or `GET /feed` gives the code `VALIDATION_ERROR`, thus the status 400.
 */
export function apiProcedures(options: ApiOptions): AnyProcedure[] {
  const { map, health, history, interests, feed, hosts } = options;
  // The routes with the query since: a bad value gives the code VALIDATION_ERROR, and the route reads nothing.
  const sinceRoute = (path: ApiPath, description: string, reads: string, read: (since: Instant | null) => unknown): AnyProcedure =>
    route(path, description, reads, (query) => {
      const since = sinceOf(query);
      if (since !== null && typeof since === "object") throw new ServerError(since.problem, "VALIDATION_ERROR");
      return read(since);
    });
  return [
    route("/status", "The times and the counts of the last pass, with no incident, place or person.", "alerts.status", () => statusOf(options.loop, options.outage, options.start, options.copies)),
    // The answer has one table of the distinct shapes (AL-214). The page unpacks it.
    ...(map === undefined ? [] : [route("/map", "The labels and the positions of the places, and the shapes of the live incidents.", "alerts.map", () => packMap(map()))]),
    ...(health === undefined ? [] : [route("/health", "The health of each part of the system.", "alerts.health", () => health())]),
    ...(history === undefined ? [] : [sinceRoute("/history", "The incidents of the history, or the changes at the time of the query since or later.", "alerts.history", history)]),
    ...(interests === undefined ? [] : [route("/interests", "The rows of the interest graph of each person.", "alerts.interests", () => interests())]),
    ...(feed === undefined ? [] : [sinceRoute("/feed", "The public incidents and reports, with no person and no place, or the changes at the time of the query since or later.", "alerts.feed", feed)]),
    ...(hosts === undefined ? [] : [route("/hosts", "The hosts of the sources that rest after a failure, with the end and the reason of each rest.", "alerts.hosts", () => hosts())]),
  ];
}
