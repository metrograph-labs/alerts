/**
 * The kept reports of the status pages with no history. Some pages show only the reports that are open. The runtime
 * reads such a page on an interval and keeps each report in a file. After `MIN_WINDOW_DAYS` days of reads, the file gives
 * the incident history that `measureProvider` of `placement-chances.ts` needs.
 *
 * - The private file `kept-pages.json` turns the reads on: `{"pages": ["hetzner"]}`. With no file, the runtime reads no page.
 * - One adapter for each page (`KEPT_PAGES`) reads the body and tells which reports are a down time. The rest is general.
 * - The end of a report is the end that the page told, when that time is past at the first read without the report.
 *   Else the end is the time of that read. Thus a kept report is too long by one interval at most.
 * - A report shorter than one interval can be missing. A time with no read longer than `KEPT_GAP` starts the window again.
 * - The file keeps the reports that are not a down time too. Thus a later rule can read the same reports.
 */
import { readFileSync } from "node:fs";
import type { WallClock } from "@mark1russell7/algebra/clock";
import type { Duration, Instant, ReadHealth } from "@mark1russell7/alerts";
import {
  HETZNER_FEED_PATH,
  HETZNER_STATUS_HOST,
  hetznerLocations,
  hetznerStopsHost,
  readHetznerFeed,
  type HistoryIncident,
  type OpenReport,
  type OpenReports,
} from "@mark1russell7/alerts-source-statuspage";
import { isRecord } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";
import { writeFileAtomicSync } from "@procedures/fs/files";
import { send, statusLine, type Pace, type Transport } from "polite-crawler/api";
import { z } from "zod";
import { DAY_MS, measureProvider, slugPlace, type HistorySource, type PageHistory, type ProviderMeasure } from "./placement-chances.ts";
import { readHealth, readSchedule, type ReadFailure, type ReadWatch } from "./schedule.ts";

const MINUTE = 60_000;

/** The private file of the settings: the pages to read. With no file, the runtime reads no page. */
export const KEPT_PAGES_FILE = "kept-pages.json";

/** The file of the kept reports in the private folder. */
export const KEPT_REPORTS_FILE = "kept-reports.json";

/** The format of the file of the kept reports. */
export const KEPT_REPORTS_FORMAT = "alerts-kept-reports/1";

/** The time between two reads of a page. */
export const KEPT_EVERY: Duration = 15 * MINUTE;

/** The longest time of one read of a page. */
export const KEPT_LIMIT: Duration = 30_000;

/** The longest time between two good reads that keeps the window. After a longer time, the window starts again. */
export const KEPT_GAP: Duration = DAY_MS;

/** The time for which the file keeps a report after its end, and the longest window. */
export const KEPT_FOR: Duration = 400 * DAY_MS;

/** One adapter of a page with no history. */
export interface KeptPage {
  /** The provider, as `location.provider` of an offer. */
  readonly provider: string;
  readonly host: string;
  readonly path: string;
  /** The media types that the request accepts. */
  readonly accept: string;
  /** This function reads the open reports of a body. It gives `undefined` for a body that is not the page. */
  readonly read: (body: string) => OpenReports | undefined;
  /** This function tells if a report is a down time of a running host. */
  readonly down: (report: OpenReport) => boolean;
  /** This function gives the regions of a report. A report with no region counts for the provider. */
  readonly regions: (report: OpenReport) => readonly string[];
}

/**
 * The pages with no history that the runtime can keep. Vultr is not here: its page refuses automatic reads, and its terms
 * forbid a program that mines data (`HISTORY_GAPS`).
 */
export const KEPT_PAGES: readonly KeptPage[] = [
  {
    provider: "hetzner",
    host: HETZNER_STATUS_HOST,
    path: HETZNER_FEED_PATH,
    accept: "application/atom+xml, application/xml;q=0.9, */*;q=0.5",
    read: readHetznerFeed,
    down: hetznerStopsHost,
    regions: (report) => hetznerLocations(report.title),
  },
];

/** One kept report of a page. */
export interface KeptReport extends OpenReport {
  /** The time of the first read with the report. */
  readonly seen: Instant;
  /** The end of the report. A report with no end is open. */
  readonly gone?: Instant;
}

/** The kept reports of one page. */
export interface KeptState {
  /** The start of the window: the first read with no longer gap after it. */
  readonly since: Instant;
  /** The time of the last good read. */
  readonly last: Instant;
  readonly reports: readonly KeptReport[];
}

/**
 * This function adds one good read of a page at the time `at` to its kept reports.
 *
 * - A report that is not in the read ends. A read with a skipped entry ends no report, because that entry can be the report.
 * - A report that comes back is open again.
 * - A read more than `KEPT_GAP` from the last read starts a new window with only the reports of the read.
 * - A read before the last read, after a small step of the clock back, changes nothing.
 */
export function keepReports(state: KeptState | undefined, read: OpenReports, at: Instant): KeptState {
  const kept = state === undefined || Math.abs(at - state.last) > KEPT_GAP ? undefined : state;
  if (kept !== undefined && at < kept.last) return kept;
  const before = new Map((kept?.reports ?? []).map((report) => [report.id, report] as const));
  const open = read.reports.map((report): KeptReport => ({ ...report, seen: before.get(report.id)?.seen ?? at }));
  const here = new Set(open.map((report) => report.id));
  const others = [...before.values()].flatMap((report): readonly KeptReport[] => {
    if (here.has(report.id)) return [];
    if (report.gone !== undefined) return report.gone < at - KEPT_FOR ? [] : [report];
    if (read.skipped > 0) return [report];
    const told = report.end !== undefined && report.end <= at && report.end >= (report.start ?? report.seen) ? report.end : at;
    return [{ ...report, gone: told }];
  });
  return { since: Math.max(kept?.since ?? at, at - KEPT_FOR), last: at, reports: [...others, ...open] };
}

/** This function gives the kept reports of a page as the history of a page. A down time has the impact `major`. */
export function keptHistory(page: Pick<KeptPage, "down" | "regions">, state: KeptState): PageHistory {
  const incidents = state.reports.map(
    (report): HistoryIncident => ({
      id: report.id,
      impact: page.down(report) ? "major" : "minor",
      start: report.start ?? report.seen,
      end: report.gone,
      updated: report.gone ?? state.last,
      scheduled: false,
      components: page.regions(report),
    }),
  );
  const components = [...new Set(incidents.flatMap((incident) => incident.components))].sort();
  return { read: { listed: incidents.length, incidents, skipped: 0 }, components, since: state.since };
}

/**
 * This function gives the measured inputs of a provider from its kept reports, or the reason that it has none. The
 * window ends at the last good read, not at the time of the measure. The file has no evidence of the time after that read.
 */
export function measureKept(page: KeptPage, state: KeptState | undefined, days?: number, regions: readonly string[] = []): ProviderMeasure {
  if (state === undefined) return { ok: false, reason: `The file ${KEPT_REPORTS_FILE} has no read of ${page.host}. The file ${KEPT_PAGES_FILE} turns the reads on.` };
  const source: HistorySource = { provider: page.provider, host: page.host, kind: "kept", path: page.path, placeOf: slugPlace };
  return measureProvider(source, keptHistory(page, state), state.last, days, regions);
}

const reportSchema = z.object({
  id: z.string(),
  title: z.string(),
  systems: z.array(z.string()),
  start: z.number().optional(),
  end: z.number().optional(),
  seen: z.number(),
  gone: z.number().optional(),
});
const fileSchema = z.object({
  format: z.literal(KEPT_REPORTS_FORMAT),
  pages: z.record(z.string(), z.object({ since: z.number(), last: z.number(), reports: z.array(reportSchema) })),
});

/** The kept reports of each page, in a file of the private folder. */
export interface KeptReports {
  /** This function gives the kept reports of a provider. */
  readonly state: (provider: string) => KeptState | undefined;
  /** This function adds one good read of the page of a provider and writes the file. */
  readonly add: (provider: string, read: OpenReports, at: Instant) => void;
}

function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? "an error";
}

/**
 * This function opens the kept reports of the file at `path`. A file that is not there gives no report. A file with a
 * fault gives a problem and no report, and the next good read replaces it. A failed write keeps the reports in memory.
 */
export function openKeptReports(path: string, onBad: (problem: string) => void = () => undefined): KeptReports {
  const pages = new Map<string, KeptState>();
  try {
    const file = fileSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    if (file.success) for (const [provider, state] of Object.entries(file.data.pages)) pages.set(provider, state as KeptState);
    else onBad(`the file ${KEPT_REPORTS_FILE} is not a file of kept reports`);
  } catch (error) {
    if (error instanceof SyntaxError) onBad(`the file ${KEPT_REPORTS_FILE} is not JSON`);
    else if (codeOf(error) !== "ENOENT") onBad(`the file ${KEPT_REPORTS_FILE} cannot be read: ${codeOf(error)}`);
  }
  return {
    state: (provider) => pages.get(provider),
    add(provider, read, at) {
      pages.set(provider, keepReports(pages.get(provider), read, at));
      try {
        writeFileAtomicSync(path, `${JSON.stringify({ format: KEPT_REPORTS_FORMAT, pages: Object.fromEntries(pages) })}\n`, { mode: 0o600 });
      } catch (error) {
        onBad(`the file ${KEPT_REPORTS_FILE} cannot be written: ${codeOf(error)}`);
      }
    },
  };
}

/** This function reads the settings of the kept reports: the pages to read, or a problem of the text. */
export function parseKeptPages(text: string): { readonly ok: true; readonly pages: readonly KeptPage[] } | { readonly ok: false; readonly reason: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: `The file ${KEPT_PAGES_FILE} is not JSON.` };
  }
  const names = isRecord(value) ? value["pages"] : undefined;
  if (!isRecord(value) || !Array.isArray(names) || Object.keys(value).length !== 1) return { ok: false, reason: `The file ${KEPT_PAGES_FILE} is not an object with only the list pages.` };
  const other = names.find((name) => !KEPT_PAGES.some((page) => page.provider === name));
  if (other !== undefined) return { ok: false, reason: `The file ${KEPT_PAGES_FILE} names a page that is not known. The known pages: ${KEPT_PAGES.map((page) => page.provider).join(", ")}.` };
  return { ok: true, pages: KEPT_PAGES.filter((page) => names.includes(page.provider)) };
}

/** The options of `keptReportsWatch`. */
export interface KeptReportsWatchOptions {
  readonly page: KeptPage;
  readonly reports: KeptReports;
  readonly pace: Pace;
  readonly transport: Transport;
}

/** The watch of one page with no history. */
export interface KeptReportsWatch extends ReadWatch {
  /** This method gives the message of the last read when it failed. */
  failure(): string | undefined;
  /** This method gives the health of the reads of the page. */
  health(): ReadHealth;
  /** This method gives a promise that ends when the read in flight ends. */
  settled(): Promise<void>;
}

/**
 * This function makes the watch of one page. Its check starts a due read in the background, and the pass does not wait
 * for it. A failed read, or a body that is not the page, keeps the reports as they are.
 */
export function keptReportsWatch(options: KeptReportsWatchOptions): KeptReportsWatch {
  const { page, reports, pace, transport } = options;
  const what = `kept reports of ${page.host}`;
  let passedAt: Instant | undefined;
  let running: { readonly job: Promise<void>; startedAt: Instant } | undefined;
  const schedule = readSchedule<{ readonly ok: true; readonly open: OpenReports }>({
    what,
    every: KEPT_EVERY,
    retry: KEPT_EVERY,
    limit: KEPT_LIMIT,
    async read(signal): Promise<{ readonly ok: true; readonly open: OpenReports } | ReadFailure> {
      try {
        const exchange = { method: "GET", url: `https://${page.host}${page.path}`, headers: { accept: page.accept }, body: null } as const;
        const { reply } = await send(pace, transport, { source: `the status page ${page.host}`, host: page.host, what, exchange }, signal);
        if (reply.status !== 200) return { ok: false, message: `The status page ${page.host} gave ${statusLine(reply)}.` };
        const open = page.read(reply.body);
        return open === undefined ? { ok: false, message: `The answer of ${page.host} is not its list of reports.` } : { ok: true, open };
      } catch (error) {
        return { ok: false, message: `The read of ${page.host} failed: ${errorMessage(error)}` };
      }
    },
    use(reading, at) {
      if (!reading.ok) return reading.message;
      reports.add(page.provider, reading.open, at);
      passedAt = at;
      return undefined;
    },
  });
  return {
    check(clock: WallClock, _stop, life) {
      const now = clock.now();
      if (running === undefined && (schedule.nextReadAt() ?? now) <= now) {
        const job = schedule.check(clock, life).finally(() => {
          running = undefined;
        });
        running = { job, startedAt: now };
      }
      return Promise.resolve();
    },
    nextReadAt: () => (running === undefined ? schedule.nextReadAt() : running.startedAt + KEPT_LIMIT),
    failure: () => schedule.failure(),
    health: () => readHealth(what, schedule, passedAt),
    settled: () => running?.job ?? Promise.resolve(),
    shift(size) {
      schedule.shift(size);
      if (running !== undefined) running.startedAt += size;
      if (passedAt !== undefined) passedAt += size;
    },
  };
}
