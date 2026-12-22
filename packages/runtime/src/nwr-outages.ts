/**
 * The daily read of the outage list of the NOAA Weather Radio (NWR). The National Weather Service gives the state of each
 * transmitter in one file. A receiver of a transmitter that is out of service gets no warning by radio. Thus the share of
 * the good reads is the measured chance of the part `source:nwr` of the joined stack.
 *
 * - The field `nwr` of the private file `chances.json` names the call sign of one transmitter. With no field, the runtime
 *   does no read.
 * - Each read is one trial. A read that does not give the state `OUT OF SERVICE` is a success. A transmitter in the state
 *   `DEGRADED` still sends, thus it is a success too.
 * - A read that fails is not a trial, because it tells nothing of the transmitter. A list with no row, with no row of the
 *   call sign, or with a state that this module does not know also fails. Thus a change of the format gives no good read.
 * - Each read has a span `nwr list read` with the type of its error. The request has its own client span, which
 *   `polite-crawler` makes as a child. No span holds the call sign.
 * - The private file `<home>/nwr-outages.json` keeps the reads. The weekly read of the chances takes them from it.
 *
 * The start of the runtime loads this module, thus it imports no code of the placement.
 */

import { isRecord } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";
import { SpanStatusCode, trace, type Span, type Tracer } from "@opentelemetry/api";
import { send, statusLine, type Pace, type Transport } from "polite-crawler/api";
import type { TimeWindow } from "./placement-chances.ts";
import { SERVICE_NAME } from "./telemetry.ts";

const DAY_MS = 86_400_000;

/** The name of the span of one read of the list. */
export const NWR_SPAN = "nwr list read";

/** The private file of the reads of the outage list. */
export const NWR_READS_FILE = "nwr-outages.json";

/** The host and the path of the outage list. */
export const NWR_HOST = "www.weather.gov";
export const NWR_PATH = "/source/nwr/JS/ccl-data.js";

/** The time from a good read to the next read. */
export const NWR_PERIOD: number = DAY_MS;

/** The time from a failed read to the next try. */
export const NWR_RETRY: number = 6 * 3_600_000;

/** The age at which the file drops a read: 400 days. */
export const NWR_KEEP: number = 400 * DAY_MS;

/** The fewest reads that give a record. */
export const MIN_NWR_READS = 7;

/** The most bytes of the outage list that the read takes. */
export const NWR_MAX_BYTES = 16_000_000;

/** The form of a call sign, for example `KEC49` or `WXJ76`. */
export const CALL_SIGN: RegExp = /^[KW][A-Z]{2}\d{2,3}$/u;

/** The states of a transmitter in the outage list. */
export type TransmitterState = "NORMAL" | "DEGRADED" | "OUT OF SERVICE";
const STATES: ReadonlySet<string> = new Set<TransmitterState>(["NORMAL", "DEGRADED", "OUT OF SERVICE"]);

/** The state of a transmitter, or the problem of the list. */
export type TransmitterRead = { readonly ok: true; readonly state: TransmitterState } | { readonly ok: false; readonly problem: string };

/**
 * This function gives the state of one transmitter from the text of the outage list. The list is a script with one
 * assignment for each field of a row, for example `CALLSIGN[7] = "WXJ76";` and `STATUS[7] = "NORMAL";`. A transmitter has one
 * row for each county, and its worst state wins. The function reads the text as data, and it does not start it.
 */
export function transmitterState(text: string, callSign: string): TransmitterRead {
  const rows = new Set<string>();
  let count = 0;
  for (const match of text.matchAll(/\bCALLSIGN\[(\d{1,6})\]\s*=\s*(["'])([^"'\n]*)\2/gu)) {
    count += 1;
    if (match[3]?.trim().toUpperCase() === callSign) rows.add(match[1] ?? "");
  }
  if (count === 0) return { ok: false, problem: "The outage list has no row." };
  if (rows.size === 0) return { ok: false, problem: "The outage list has no row of the call sign." };
  let state: TransmitterState | undefined;
  let found = 0;
  for (const match of text.matchAll(/\bSTATUS\[(\d{1,6})\]\s*=\s*(["'])([^"'\n]*)\2/gu)) {
    if (!rows.has(match[1] ?? "")) continue;
    const value = match[3]?.trim().toUpperCase() ?? "";
    if (!STATES.has(value)) return { ok: false, problem: "The outage list gives an unknown state of the transmitter." };
    found += 1;
    if (state === undefined || value === "OUT OF SERVICE" || (value === "DEGRADED" && state === "NORMAL")) state = value as TransmitterState;
  }
  if (state === undefined || found < rows.size) return { ok: false, problem: "The outage list has a row of the transmitter with no state." };
  return { ok: true, state };
}

/** One good read of the outage list. */
export interface NwrRead {
  readonly at: number;
  /** True when the transmitter was out of service. */
  readonly out: boolean;
}

/** The reads of one transmitter in the private file. */
export interface NwrReads {
  readonly callSign: string;
  /** The time of the last try, good or failed. */
  readonly tried: number;
  readonly reads: readonly NwrRead[];
}

/** This function gives the text of the private file. */
export function nwrReadsText(reads: NwrReads): string {
  return `${JSON.stringify(reads)}\n`;
}

/** This function reads the private file. A text that is not good gives `undefined`. */
export function parseNwrReads(text: string): NwrReads | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { callSign, tried, reads } = value;
  if (typeof callSign !== "string" || typeof tried !== "number" || !Number.isFinite(tried) || !Array.isArray(reads)) return undefined;
  const good: NwrRead[] = [];
  for (const read of reads as readonly unknown[]) {
    if (!isRecord(read) || typeof read["at"] !== "number" || !Number.isFinite(read["at"]) || typeof read["out"] !== "boolean") return undefined;
    good.push({ at: read["at"], out: read["out"] });
  }
  return { callSign, tried, reads: good };
}

/** This function tells if a read is due: one `NWR_PERIOD` after a good read, and one `NWR_RETRY` after a failed try. */
export function nwrDue(kept: NwrReads | undefined, callSign: string, now: number): boolean {
  if (kept === undefined || kept.callSign !== callSign || now < kept.tried) return true;
  return now - kept.tried >= (kept.reads.at(-1)?.at === kept.tried ? NWR_PERIOD : NWR_RETRY);
}

/** This function gives the count of the good reads in a window, or `undefined` for fewer than `MIN_NWR_READS` reads. */
export function nwrCount(kept: NwrReads, window: TimeWindow): { readonly successes: number; readonly trials: number } | undefined {
  const reads = kept.reads.filter((read) => read.at >= window.from && read.at <= window.to);
  if (reads.length < MIN_NWR_READS) return undefined;
  return { successes: reads.filter((read) => !read.out).length, trials: reads.length };
}

/** This function fetches the outage list one time and gives the state of the transmitter. An abort of the signal rejects. */
export async function fetchTransmitterState(callSign: string, pace: Pace, transport: Transport, signal?: AbortSignal, tracer: Tracer = trace.getTracer(SERVICE_NAME)): Promise<TransmitterRead> {
  return tracer.startActiveSpan(NWR_SPAN, (span) => readList(callSign, pace, transport, signal, span));
}

/** This function makes the read in its span: the client span of the request is a child of it. */
async function readList(callSign: string, pace: Pace, transport: Transport, signal: AbortSignal | undefined, span: Span): Promise<TransmitterRead> {
  const failed = (type: string, problem: string): TransmitterRead => {
    span.setAttribute("error.type", type);
    span.setStatus({ code: SpanStatusCode.ERROR, message: problem });
    return { ok: false, problem };
  };
  const what = "The read of the NWR outage list";
  try {
    const { reply } = await send(
      pace,
      transport,
      {
        source: "the NWR outage list",
        host: NWR_HOST,
        minIntervalMs: 1_000,
        what,
        exchange: { method: "GET", url: `https://${NWR_HOST}${NWR_PATH}`, headers: { accept: "*/*" }, body: null },
      },
      signal,
    );
    if (reply.status !== 200) return failed(String(reply.status), `${what} gave ${statusLine(reply)}.`);
    const read = transmitterState(reply.body, callSign);
    return read.ok ? read : failed("bad-list", read.problem);
  } catch (error) {
    const read = failed(error instanceof Error ? error.name : "unknown", `${what} failed: ${errorMessage(error)}`);
    if (signal?.aborted === true) throw error;
    return read;
  } finally {
    span.end();
  }
}

/** The ports of the daily read. A test gives fakes. */
export interface NwrJobPorts {
  readonly now: () => number;
  /** This function gives the call sign of the settings, or `undefined` when the read is off. */
  readonly callSign: () => Promise<string | undefined>;
  /** This function reads the private file. A file that is not there gives `undefined`. */
  readonly read: () => Promise<string | undefined>;
  /** This function writes the private file in one step. */
  readonly write: (text: string) => Promise<void>;
  readonly fetch: (callSign: string, signal: AbortSignal) => Promise<TransmitterRead>;
  /** This function gets the text of a failed read. It holds no call sign. */
  readonly onError: (message: string) => void;
}

/** The result of one step of the daily read. */
export type NwrStep = "off" | "busy" | "not-due" | "passed" | "failed" | "aborted";

/**
 * This function makes the daily read. The runtime starts a step at each pass after the good start, and most steps do
 * nothing. The promise of a step does not reject. A change of the settings has an effect at the next start.
 */
export function nwrJob(ports: NwrJobPorts, options: { readonly signal: AbortSignal }): { step(): Promise<NwrStep> } {
  let sign: string | null | undefined;
  let kept: NwrReads | undefined;
  let running = false;

  const run = async (): Promise<NwrStep> => {
    if (sign === undefined) {
      // A failed read of a file turns the job off until the next start, thus a write does not replace the reads.
      sign = null;
      const named = await ports.callSign();
      if (named !== undefined) {
        const text = await ports.read();
        kept = text === undefined ? undefined : parseNwrReads(text);
        if (text !== undefined && kept === undefined) throw new Error(`The file ${NWR_READS_FILE} is not good. Move it away, then start the runtime again.`);
        sign = named;
      }
    }
    if (sign === null) return "off";
    const at = ports.now();
    if (!nwrDue(kept, sign, at)) return "not-due";
    if (options.signal.aborted) return "aborted";
    const before = kept?.callSign === sign ? kept.reads.filter((read) => read.at < at && read.at >= at - NWR_KEEP) : [];
    // The memory keeps the try before the fetch. Thus a write that fails does not start a fetch at each pass.
    kept = { callSign: sign, tried: at, reads: before };
    const result = await ports.fetch(sign, options.signal);
    if (options.signal.aborted) return "aborted";
    if (result.ok) kept = { ...kept, reads: [...before, { at, out: result.state === "OUT OF SERVICE" }] };
    else ports.onError(result.problem);
    await ports.write(nwrReadsText(kept));
    return result.ok ? "passed" : "failed";
  };

  return {
    async step() {
      if (running) return "busy";
      running = true;
      try {
        return await run();
      } catch (error) {
        if (options.signal.aborted) return "aborted";
        ports.onError(`The daily read of the NWR outage list failed: ${errorMessage(error)}`);
        return "failed";
      } finally {
        running = false;
      }
    },
  };
}
