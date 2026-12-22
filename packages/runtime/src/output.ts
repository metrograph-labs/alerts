/**
 * This module holds the output of the processes of the system: the runtime and the supervisor (AL-120). Each line starts
 * with the time of the wall clock. The supervisor writes the output of the runtime to the log file of the runtime, and
 * that file has no other time. Thus the order of a stop and its cause is on file.
 *
 * A line in a span of OpenTelemetry also has the `trace_id` and the `span_id` of the span (AL-82). Each pass of the runtime
 * is a span (`loop.ts`). A line with no span, as each line of the supervisor, does not change.
 *
 * The runtime also sends each line to the log export (`exportedLogger`). Only an endpoint in the settings of the export turns it on.
 */
import { wallClock, type WallClock } from "@mark1russell7/algebra/clock";
import { consoleLogger, type ConsoleTarget, type Logger, type LogLevel } from "@mark1russell7/service";
import { traceIds } from "@mark1russell7/service/otel";
import { logs, SeverityNumber, type Logger as RecordLogger } from "@opentelemetry/api";

/** The output of a process: one method for each stream, as the console has. `log` goes to the standard output. */
export interface Output {
  log(text: string): void;
  warn(text: string): void;
  error(text: string): void;
}

/** These options change the clock and the target of the output, for a test. */
export interface OutputOptions {
  readonly wall?: Pick<WallClock, "time" | "now">;
  readonly console?: ConsoleTarget;
}

/**
 * This function gives the logger of the console of `@mark1russell7/service`. Each line has the time of the wall clock and the
 * trace ids of the active span.
 */
export function timedLogger(options: OutputOptions = {}): Logger {
  return consoleLogger({ wall: options.wall ?? wallClock(), traceIds, ...(options.console === undefined ? {} : { console: options.console }) });
}

/** The name of the event of one line of the output in the log export. */
export const OUTPUT_LINE_EVENT = "alerts.output.line";

const SEVERITY: Readonly<Record<LogLevel, SeverityNumber>> = {
  debug: SeverityNumber.DEBUG,
  info: SeverityNumber.INFO,
  warn: SeverityNumber.WARN,
  error: SeverityNumber.ERROR,
};

/**
 * This function gives a logger that writes each line to `logger`, and then sends it to the log export as one log record.
 * The record has the level, the text and the trace of the active span. Its body has no time and no trace ids, because the record has fields for them.
 *
 * `records` gives the logger of the export for each line. Thus the lines before the start of the export are in the log file
 * only. With no provider, the export records nothing. A fault of the export does not stop the line or its caller.
 */
export function exportedLogger(logger: Logger, records: () => Pick<RecordLogger, "emit">): Logger {
  return {
    log(level, message, fields) {
      logger.log(level, message, fields);
      try {
        records().emit({ eventName: OUTPUT_LINE_EVENT, severityNumber: SEVERITY[level], severityText: level.toUpperCase(), body: message });
      } catch {
        // The log file already has the line. A line about this fault can start the same fault again.
      }
    },
  };
}

/** This function gives the logger of the log export with the name `name`, from the global logger provider of the time of the call. */
export const exportLogger = (name: string) => (): RecordLogger => logs.getLogger(name);

/**
 * This function gives the output that writes each line to `logger`: `log` at the level `info`, `warn` at `warn` and
 * `error` at `error`. The console logger writes `info` to the standard output, and the other levels to the error output.
 */
export function outputOf(logger: Logger): Output {
  return {
    log: (text) => logger.log("info", text, {}),
    warn: (text) => logger.log("warn", text, {}),
    error: (text) => logger.log("error", text, {}),
  };
}
