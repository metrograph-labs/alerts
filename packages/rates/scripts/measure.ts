/**
 * The measure of the base rates, for the workflow `rates.yml`. The script fetches the public data of
 * the whole country through polite-crawler, one request at a time for each host:
 *
 * - IEM Cow: the warnings of each month, with the verified ones.
 * - NCEI Storm Events: one file of details for each year, as a stream. The script keeps the sums of each type, and
 *   the rows with deaths or injuries for the join.
 * - The IEM archive of the VTEC alerts: the alerts of each month, as CSV text. The script counts the alerts of each
 *   kind, and it joins each alert row with the NCEI events of its county or zone. It keeps no alert row.
 *
 * The requests name no office and no state. The script examines robots.txt of each host first. It
 * writes `rates.json`, the priors of the shadow score (`priors.json`) and `summary.md` in the folder of `--out`. With `--check`, it compares each
 * value with the gate interval of the committed file. A value out of its interval gives the exit
 * code 1. A value that the gate cannot read gives a warning annotation of the workflow, and no failure.
 *
 * - The people of each county and zone: the county totals of the Census Population Estimates, the municipio totals of
 *   Puerto Rico, the town totals and the county crosswalk of Connecticut, the 2020 Census counts of the island areas,
 *   and the zone-county file of the NWS. The functions of `@procedures/geo` read them. The tally then gives the harm to
 *   one person under each alert.
 *
 * Start: `node scripts/measure.ts --out=<folder> [--check=data/rates.json] [--cow-years=2021-2025] [--ncei-years=2016-2025] [--alert-years=2021-2025] [--people-vintage=2025] [--people=off]`
 */

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SourceId } from "@mark1russell7/alerts";
import { createRequester, type Requester } from "@mark1russell7/alerts-fetch";
import { fetchTransport, send, type FetchLike, type Transport } from "polite-crawler/api";
import { HostScheduler, realClock } from "polite-crawler/politeness";
import { decide, robotsFromResponse } from "polite-crawler/robots";
import {
  countyEstimatesUrl,
  CT_CROSSWALK_URL,
  ISLAND_AREAS,
  islandAreaCountsUrl,
  oldCountyPeople,
  parseCountyChange,
  parseCountyEstimates,
  parseIslandAreaCounts,
  parsePuertoRicoEstimates,
  parseTownEstimates,
  parseZoneCounty,
  puertoRicoEstimatesUrl,
  townEstimatesUrl,
  ugcPeople,
  zoneCountyUrl,
  type CountyPeople,
} from "@procedures/geo";
import {
  ALERT_YEARS,
  AlertTally,
  alertWindows,
  checkRates,
  COW_URL,
  COW_YEARS,
  cowQuery,
  cowSettings,
  cowWindows,
  detailsFiles,
  eachYear,
  GATE_FORMATS,
  HarmJoin,
  measureYears,
  NCEI_FOLDER_URL,
  NCEI_YEARS,
  numberingDoubts,
  parseYears,
  peopleYearsOf,
  placeAll,
  priorsOf,
  RATES_FORMAT,
  ratesFile,
  ratesSummary,
  readCow,
  readWatchwarn,
  splitWindow,
  sumDetails,
  tallyCow,
  WATCHWARN_URL,
  watchwarnQuery,
  type CowWarning,
  type CowWindow,
  type DetailsFile,
  type GateResult,
  type PeopleLookup,
  type RatesFile,
  type UnderInput,
  type WatchwarnRead,
  type YearHarm,
  type Years,
} from "../src/index.ts";

/** The User-Agent of each request. It names no person and no project. */
const USER_AGENT = "alerts-measure";
/** The shortest time between two requests to one host. Cow computes each answer, so the pace is slow. */
const MIN_INTERVAL_MS = 5000;
/** The time limit of one Cow request. A request that ends at the limit goes again as two halves. */
const COW_TIMEOUT_MS = 300_000;
/** The time limit of the download of one NCEI file. */
const NCEI_TIMEOUT_MS = 600_000;
/** The time limit of one request of the alerts. A request that ends at the limit goes again as two halves. */
const WATCHWARN_TIMEOUT_MS = 300_000;
/** The first July 1 estimate of the files of a vintage. An earlier alert year takes the estimates of the vintage. */
const FIRST_ESTIMATE_YEAR = 2020;

/** The time limit of the download of one file of the people. */
const PEOPLE_TIMEOUT_MS = 120_000;
/** The count of tries of one request before the script cuts its window or stops. */
const TRIES = 3;

const option = (name: string): string | undefined => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = option("out");
if (out === undefined) throw new Error("Give the folder of the results: --out=<folder>.");
const check = option("check");
const peopleOff = option("people") === "off";
const peopleVintage = option("people-vintage");

const pace = { scheduler: new HostScheduler(realClock, 1), now: realClock.now };
const started = realClock.now();
const cowYears: Years = option("cow-years") === undefined ? measureYears(started, COW_YEARS) : parseYears(option("cow-years") as string);
const nceiYears: Years = option("ncei-years") === undefined ? measureYears(started, NCEI_YEARS) : parseYears(option("ncei-years") as string);
const alertYears: Years = option("alert-years") === undefined ? measureYears(started, ALERT_YEARS) : parseYears(option("alert-years") as string);
if (alertYears.first < nceiYears.first || alertYears.last > nceiYears.last) {
  throw new Error(`The alert years ${String(alertYears.first)} to ${String(alertYears.last)} are not in the NCEI years ${String(nceiYears.first)} to ${String(nceiYears.last)}.`);
}
const log = (text: string): void => console.log(`${new Date(realClock.now()).toISOString()} ${text}`);

/** This function makes a requester of one host, at the pace of its robots.txt. */
function requester(source: string, baseUrl: string, minIntervalMs: number, timeoutMs: number, transport: Transport): Requester {
  return createRequester({ source: source as SourceId, pace, transport, baseUrl, headers: {}, minIntervalMs, timeoutMs });
}

/**
 * This function reads robots.txt of the host of a URL. It throws an error when robots.txt does not
 * permit the path of the URL. It gives the time between two requests: the longer of the pace of the
 * script and the crawl delay of robots.txt.
 *
 * A network fault gets the same count of tries as each request of the data. The pace of the host keeps the time between two tries.
 */
async function allow(url: string): Promise<number> {
  const { origin, host, pathname } = new URL(url);
  const transport = fetchTransport({ userAgent: USER_AGENT });
  const read = () => send(pace, transport, { source: "robots", host, minIntervalMs: MIN_INTERVAL_MS, what: "robots.txt", exchange: { method: "GET", url: `${origin}/robots.txt`, headers: {}, body: null } });
  let answer: Awaited<ReturnType<typeof read>> | undefined;
  for (let attempt = 1; answer === undefined; attempt += 1) {
    try {
      answer = await read();
    } catch (error) {
      if (attempt >= TRIES) throw error;
      log(`robots.txt of ${host}: try ${String(attempt)} failed: ${(error as Error).message}`);
    }
  }
  const robots = robotsFromResponse(answer.reply.status, answer.reply.headers["content-type"], answer.reply.body);
  const decision = decide(robots, [USER_AGENT], pathname);
  if (!decision.allowed) throw new Error(`robots.txt of ${host} does not permit ${pathname}.`);
  const intervalMs = Math.max(MIN_INTERVAL_MS, (decision.crawlDelaySeconds ?? 0) * 1000);
  log(`robots.txt of ${host} permits ${pathname}, with ${String(intervalMs / 1000)} s between requests`);
  return intervalMs;
}

/** This function gives a window in the form of a message, for example `2024-05-01 to 2024-06-01`. */
const windowText = ({ start, end }: CowWindow): string => `${new Date(start).toISOString().slice(0, 10)} to ${new Date(end).toISOString().slice(0, 10)}`;

/** The Cow measure: the warnings of each window, the queries and the settings of Cow. */
async function measureCow(): Promise<{ warnings: CowWarning[]; queries: string[]; params: Record<string, unknown> }> {
  const intervalMs = await allow(COW_URL);
  const cow = requester("iem-cow", COW_URL, intervalMs, COW_TIMEOUT_MS, fetchTransport({ userAgent: USER_AGENT, timeoutMs: COW_TIMEOUT_MS }));
  const warnings: CowWarning[] = [];
  const queries: string[] = [];
  let settings: string | undefined;
  let params: Record<string, unknown> = {};
  const take = async (window: CowWindow): Promise<void> => {
    const query = cowQuery(window);
    for (let attempt = 1; attempt <= TRIES; attempt += 1) {
      const result = await cow.send({ path: query, what: `the warnings of ${windowText(window)}` });
      if (result.ok) {
        const read = readCow(result.answer.reply.body, window);
        const these = JSON.stringify(cowSettings(read.params));
        if (settings === undefined) [settings, params] = [these, cowSettings(read.params)];
        else if (these !== settings) throw new Error(`Cow used different settings for ${windowText(window)}: ${these}, not ${settings}.`);
        warnings.push(...read.warnings);
        queries.push(query);
        log(`cow ${windowText(window)}: ${String(read.total)} events, ${String(read.warnings.length)} warnings in the window, ${String(Math.round(result.latency / 1000))} s`);
        return;
      }
      log(`cow ${windowText(window)}: try ${String(attempt)} failed: ${result.failure.kind}: ${result.failure.message}`);
      if (result.failure.kind === "timeout") break;
    }
    const halves = splitWindow(window);
    if (halves === undefined) throw new Error(`Cow gave no answer for ${windowText(window)}.`);
    log(`cow ${windowText(window)}: the script asks for two halves`);
    for (const half of halves) await take(half);
  };
  for (const window of cowWindows(cowYears.first, cowYears.last)) await take(window);
  if (!Array.isArray(params["wfo"]) || params["wfo"].length > 0) throw new Error(`Cow did not use all the offices: wfo is ${JSON.stringify(params["wfo"])}.`);
  return { warnings, queries, params };
}

/**
 * This function makes the fetch of one NCEI file. The body goes as a stream through the gzip
 * decoder to the sums, so the script does not keep the file. The text of the body is the count of rows.
 */
function streamingFetch(year: number, result: { harm?: YearHarm }): FetchLike {
  return async (url, init) => {
    const response = await globalThis.fetch(url, init);
    return {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      async text(): Promise<string> {
        if (!response.ok || response.body === null) return await response.text();
        // The server sends the .gz file as data. Only a Content-Encoding makes fetch decode it.
        const gzip = /gzip/i.test(response.headers.get("content-encoding") ?? "") ? response.body : response.body.pipeThrough(new DecompressionStream("gzip"));
        const harm = await sumDetails(gzip.pipeThrough(new TextDecoderStream()), year);
        result.harm = harm;
        return String(harm.rows);
      },
    };
  };
}

/** The NCEI measure: the sums of each year, from the latest file of each year. */
async function measureNcei(): Promise<{ files: DetailsFile[]; harms: YearHarm[] }> {
  const intervalMs = await allow(NCEI_FOLDER_URL);
  const folder = requester("ncei", NCEI_FOLDER_URL, intervalMs, NCEI_TIMEOUT_MS, fetchTransport({ userAgent: USER_AGENT }));
  // The NCEI server gives a 503 at times. The list gets the same tries as each file.
  let listed = await folder.send({ path: "/", what: "the list of the Storm Events files" });
  for (let attempt = 2; attempt <= TRIES && !listed.ok; attempt += 1) {
    log(`ncei list: try ${String(attempt - 1)} failed: ${listed.failure.kind}: ${listed.failure.message}`);
    listed = await folder.send({ path: "/", what: "the list of the Storm Events files" });
  }
  if (!listed.ok) throw new Error(`NCEI did not give the list of files in ${String(TRIES)} tries: ${listed.failure.kind}: ${listed.failure.message}`);
  const all = detailsFiles(listed.answer.reply.body);
  const files: DetailsFile[] = [];
  for (let year = nceiYears.first; year <= nceiYears.last; year += 1) {
    const file = all.find((item) => item.year === year);
    if (file === undefined) throw new Error(`The NCEI folder has no file of details of ${String(year)}.`);
    files.push(file);
  }
  const harms: YearHarm[] = [];
  for (const file of files) {
    const result: { harm?: YearHarm } = {};
    const download = requester("ncei", NCEI_FOLDER_URL, intervalMs, NCEI_TIMEOUT_MS, fetchTransport({ userAgent: USER_AGENT, timeoutMs: NCEI_TIMEOUT_MS, fetch: streamingFetch(file.year, result) }));
    for (let attempt = 1; attempt <= TRIES && result.harm === undefined; attempt += 1) {
      const answer = await download.send({ path: `/${file.name}`, what: `the events of ${String(file.year)}` });
      if (!answer.ok) log(`ncei ${file.name}: try ${String(attempt)} failed: ${answer.failure.kind}: ${answer.failure.message}`);
    }
    if (result.harm === undefined) throw new Error(`NCEI did not give ${file.name}.`);
    harms.push(result.harm);
    log(`ncei ${file.name}: ${String(result.harm.rows)} rows, ${String(Object.keys(result.harm.types).length)} types, ${String(result.harm.months.length)} months`);
  }
  return { files, harms };
}

/** The fetch of a file of the Census Bureau: the files are Latin-1, so the body is not read as UTF-8. */
const latin1Fetch: FetchLike = async (url, init) => {
  const response = await globalThis.fetch(url, init);
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    async text(): Promise<string> {
      return new TextDecoder("latin1").decode(await response.arrayBuffer());
    },
  };
};

/** This function gives the text of one public file, with the tries of each request. A refusal (for example a 404) gives undefined. */
async function fileText(source: string, url: string, what: string): Promise<string | undefined> {
  const { origin, pathname } = new URL(url);
  const intervalMs = await allow(url);
  const service = requester(source, origin, intervalMs, PEOPLE_TIMEOUT_MS, fetchTransport({ userAgent: USER_AGENT, timeoutMs: PEOPLE_TIMEOUT_MS, fetch: latin1Fetch }));
  for (let attempt = 1; attempt <= TRIES; attempt += 1) {
    const result = await service.send({ path: pathname, what });
    if (result.ok) {
      log(`people ${what}: ${String(Math.round(result.answer.reply.body.length / 1000))} kB`);
      return result.answer.reply.body;
    }
    log(`people ${what}: try ${String(attempt)} failed: ${result.failure.kind}: ${result.failure.message}`);
    if (result.failure.kind === "refused") return undefined;
  }
  throw new Error(`The server did not give ${what} in ${String(TRIES)} tries.`);
}

/**
 * The measure of the people of each county and zone, by UGC code. The vintage is the year before the start, or the
 * year before that when the Census Bureau has no file yet. A zone gets the people of its counties, split equally.
 * The files of a vintage have a column for each July 1 from 2020. Each alert year in that range gets its own column.
 */
async function measurePeople(): Promise<PeopleLookup> {
  const first = peopleVintage === undefined ? new Date(started).getUTCFullYear() - 1 : Number(peopleVintage);
  let vintage = first;
  let counties = await fileText("census", countyEstimatesUrl(vintage), `the county totals of ${String(vintage)}`);
  if (counties === undefined && peopleVintage === undefined) {
    vintage -= 1;
    counties = await fileText("census", countyEstimatesUrl(vintage), `the county totals of ${String(vintage)}`);
  }
  if (counties === undefined) throw new Error(`The Census Bureau has no county totals of ${String(vintage)}.`);
  const need = async (source: string, url: string, what: string): Promise<string> => {
    const text = await fileText(source, url, what);
    if (text === undefined) throw new Error(`The server refused ${what}: ${url}`);
    return text;
  };
  const puertoRico = await need("census", puertoRicoEstimatesUrl(vintage), `the municipio totals of ${String(vintage)}`);
  const towns = await need("census", townEstimatesUrl(vintage, "09"), `the town totals of Connecticut of ${String(vintage)}`);
  const crosswalk = await need("census", CT_CROSSWALK_URL, "the county crosswalk of Connecticut");
  const zones = await need("nws", zoneCountyUrl(), "the zone-county file");
  // The island areas have no Population Estimates. Their 2020 Census count stands for each year, and the source
  // census.island-areas-2020 of each row tells that basis. The zone tables need the rows of one year.
  // The files are ASCII in the rows that the reader reads, so the Latin-1 decode of the requester keeps them. One file at a time.
  const islands: CountyPeople[] = [];
  for (const area of ISLAND_AREAS) islands.push(...parseIslandAreaCounts(await need("census", islandAreaCountsUrl(area), `the 2020 Census counts of ${area}`), area));
  const zoneCounty = parseZoneCounty(zones);
  const changes = parseCountyChange(crosswalk);
  const rowsOf = (year: number) => [
    ...parseCountyEstimates(counties, year),
    ...parsePuertoRicoEstimates(puertoRico, year),
    ...oldCountyPeople(changes, parseTownEstimates(towns, year)),
    ...islands.map((row) => ({ ...row, year })),
  ];
  const years = eachYear(alertYears).filter((year) => year >= FIRST_ESTIMATE_YEAR && year < vintage);
  const byYear = new Map([...years, vintage].map((year) => [year, ugcPeople(zoneCounty, rowsOf(year)).values()] as const));
  const { lookup, unread } = peopleYearsOf(byYear, vintage);
  log(`people: ${String(Object.keys(lookup.people).length)} codes with a read, ${String(unread.length)} with no read, year ${String(lookup.year)}, own estimates for ${Object.keys(lookup.years ?? {}).join(", ")}`);
  return lookup;
}

/**
 * The measure of the harm under an alert: the alerts of each month, counted, and each alert row joined with the NCEI
 * events of its county or zone. A window that fails goes again, then as two halves. A text that the reader cannot read
 * counts as a failed try.
 */
async function measureUnder(harms: readonly YearHarm[], people: PeopleLookup | undefined): Promise<UnderInput> {
  const placed = placeAll(harms, alertYears);
  const join = new HarmJoin(placed.events);
  const intervalMs = await allow(WATCHWARN_URL);
  const service = requester("iem-watchwarn", WATCHWARN_URL, intervalMs, WATCHWARN_TIMEOUT_MS, fetchTransport({ userAgent: USER_AGENT, timeoutMs: WATCHWARN_TIMEOUT_MS }));
  const tally = new AlertTally(alertYears, people);
  const windows: CowWindow[] = [];
  log(`the join has ${String(placed.events.length)} events with harm in ${String(join.ugcs.size)} areas, and ${String(placed.unplaced.length)} events that it cannot place`);
  const take = async (window: CowWindow): Promise<void> => {
    for (let attempt = 1; attempt <= TRIES; attempt += 1) {
      const result = await service.send({ path: watchwarnQuery(window), what: `the alerts of ${windowText(window)}` });
      if (result.ok) {
        let read: WatchwarnRead;
        try {
          read = readWatchwarn(result.answer.reply.body);
        } catch (error) {
          log(`alerts ${windowText(window)}: try ${String(attempt)}: the text is not the CSV of the alerts: ${(error as Error).message}`);
          continue;
        }
        tally.add(read);
        for (const row of read.rows) {
          if (row.ugc === "" || row.issue === undefined || row.expire === undefined) continue;
          join.add({ ugc: row.ugc, issue: row.issue, expire: row.expire, phenomenon: row.phenomenon, significance: row.significance });
        }
        windows.push(window);
        log(`alerts ${windowText(window)}: ${String(read.rows.length)} rows, ${String(Math.round(result.answer.reply.body.length / 1000))} kB, ${String(Math.round(result.latency / 1000))} s`);
        return;
      }
      log(`alerts ${windowText(window)}: try ${String(attempt)} failed: ${result.failure.kind}: ${result.failure.message}`);
      if (result.failure.kind === "timeout") break;
    }
    const halves = splitWindow(window);
    if (halves === undefined) throw new Error(`The archive of the alerts gave no answer for ${windowText(window)}.`);
    log(`alerts ${windowText(window)}: the script asks for two halves`);
    for (const half of halves) await take(half);
  };
  for (const window of alertWindows(alertYears)) await take(window);
  const input = { years: alertYears, windows, counts: tally.counts(), matches: join.matches(), unplaced: placed.unplaced };
  return people === undefined ? input : { ...input, people };
}

/** This function reads the committed file. It gives undefined when there is no file. The gate reads each format of `GATE_FORMATS`. */
async function committedFile(path: string): Promise<RatesFile | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const file = JSON.parse(text) as RatesFile;
  if (!GATE_FORMATS.includes(file.format)) throw new Error(`The committed file has the format ${JSON.stringify(file.format)}, not one of ${GATE_FORMATS.join(", ")}. The new format is ${RATES_FORMAT}.`);
  return file;
}

log(
  `the measure starts: Cow ${String(cowYears.first)} to ${String(cowYears.last)}, NCEI ${String(nceiYears.first)} to ${String(nceiYears.last)}, alerts ${String(alertYears.first)} to ${String(alertYears.last)}`,
);
// NCEI comes first. Thus an outage of NCEI stops the run in a minute, not after the long read of the Cow warnings.
const ncei = await measureNcei();
// The people come before the long reads too. A file that is not there stops the run early.
const people = peopleOff ? undefined : await measurePeople();
const cow = await measureCow();
const under = await measureUnder(ncei.harms, people);
const file = ratesFile({
  fetched: started,
  cow: { years: cowYears, params: cow.params, queries: cow.queries, tally: tallyCow(cow.warnings) },
  ncei: { years: nceiYears, files: ncei.files, harms: ncei.harms },
  under,
});
const committed = check === undefined ? undefined : await committedFile(check);
const gate: GateResult = committed === undefined ? { committed: false } : { committed: true, ...checkRates(committed, file) };
const summary = ratesSummary(file, gate);
await mkdir(out, { recursive: true });
await writeFile(join(out, "rates.json"), `${JSON.stringify(file, null, 2)}\n`);
await writeFile(join(out, "priors.json"), `${JSON.stringify(priorsOf(file), null, 2)}\n`);
await writeFile(join(out, "summary.md"), summary);
const stepSummary = process.env["GITHUB_STEP_SUMMARY"];
if (stepSummary !== undefined && stepSummary !== "") await appendFile(stepSummary, summary);
console.log(summary);
/** This function escapes the text of a workflow command, as the runner of GitHub reads it. */
const command = (text: string): string => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
// A no read is a warning on the check line of the run, not only a line of the log. A no read is not a pass.
if (gate.committed) for (const item of gate.noReads) console.log(`::warning title=No read of the gate::${command(`${item.path}: ${item.reason}`)}`);
// A doubt of the national numbers is a warning: a person examines the list of the national numbers.
for (const doubt of numberingDoubts(file.under.numbering)) console.log(`::warning title=Doubt of the national numbers::${command(doubt)}`);
if (gate.committed && gate.breaks.length > 0) {
  for (const item of gate.breaks) console.error(`The value ${String(item.value)} of ${item.path} is out of its gate interval ${String(item.gate[0])} to ${String(item.gate[1])}.`);
  process.exitCode = 1;
}
