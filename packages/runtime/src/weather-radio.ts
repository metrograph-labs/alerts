/**
 * The weather radio of a copy: the source `nwr` with the receiver of its host. The field `weatherRadio` of `copy.json` gives
 * the channel of the transmitter and its counties. A copy with no field makes no source.
 *
 * The first fetch starts the receiver, as the first fetch of NWWS-OI opens its session. Thus the key mode of the start
 * builds the same source and starts no program. The end of the source stops the two programs.
 */
import type { CopySettings, CopyWeatherRadio, FetchOutcome, SourceProcedures } from "@mark1russell7/alerts";
import { createLineFeed, createNwrSource, tunerArgs } from "@mark1russell7/alerts-source-nwr";
import type { Receiver, StartProgram } from "@mark1russell7/alerts-source-nwr/receiver";
import type { WallClock } from "@mark1russell7/algebra/clock";
import { errorMessage } from "@mark1russell7/text";
import { COPY_FILE } from "./copy.ts";

/**
 * The count of the lines that the feed keeps. A header gives at most 8 lines, and a fetch reads the feed each 15 seconds.
 * Thus the feed holds many more lines than one fetch reads.
 */
export const RADIO_FEED_LINES = 1000;

/** The options of the source of the weather radio of a copy. */
export interface WeatherRadioOptions {
  readonly clock: WallClock;
  /** The function that starts each program of the receiver. The default starts the real program. A test gives a fake process. */
  readonly start?: StartProgram;
}

/** This function gives the settings of the tuner from the field of the copy. */
const tunerOf = ({ frequency, ppm, gain, device }: CopyWeatherRadio) => ({
  frequency,
  ...(ppm === undefined ? {} : { ppm }),
  ...(gain === undefined ? {} : { gain }),
  ...(device === undefined ? {} : { device }),
});

/**
 * This function gives the problems of the field `weatherRadio` of a copy. A problem is a frequency that is not a channel of
 * the weather radio, or a setting that the tuner refuses. A problem holds no code of a county.
 */
export function weatherRadioProblems(copy: CopySettings): string[] {
  if (copy.weatherRadio === undefined) return [];
  try {
    tunerArgs(tunerOf(copy.weatherRadio));
    return [];
  } catch (error) {
    return [`The file ${COPY_FILE}: the field weatherRadio: ${errorMessage(error)}`];
  }
}

/**
 * This function makes the source of the weather radio of a copy, or `undefined` when the copy has no field `weatherRadio`.
 * It starts no program: the first fetch loads and starts the receiver. A fetch with no receiver fails. Its message tells the
 * reason of the last stop, for example a program that the host does not have.
 *
 * @throws RangeError at the first fetch when the tuner refuses a setting (`weatherRadioProblems` tells it first)
 */
export function weatherRadioSource(copy: CopySettings, options: WeatherRadioOptions): SourceProcedures | undefined {
  const radio = copy.weatherRadio;
  if (radio === undefined) return undefined;
  const feed = createLineFeed(RADIO_FEED_LINES);
  const source = createNwrSource({ feed, clock: options.clock, coverage: radio.coverage.map((code) => ({ system: "same", code })) });
  let receiver: Promise<Receiver> | undefined;
  let closed = false;
  // The receiver needs the start of processes. A copy with no radio does not load it.
  const open = async (): Promise<Receiver> => {
    const { createReceiver } = await import("@mark1russell7/alerts-source-nwr/receiver");
    const made = createReceiver({ feed, tuner: tunerOf(radio), clock: options.clock, ...(options.start === undefined ? {} : { start: options.start }) });
    if (!closed) made.start();
    return made;
  };
  return {
    ...source,
    fetch: async (input): Promise<FetchOutcome> => {
      if (closed) return { ok: false, failure: { kind: "network", message: "the receiver of the radio is closed" } };
      receiver ??= open();
      const { ended } = (await receiver).state();
      const outcome = await source.fetch(input);
      if (outcome.ok || ended === undefined) return outcome;
      return { ok: false, failure: { ...outcome.failure, message: `${outcome.failure.message ?? "the fetch failed"}: ${ended.reason}` } };
    },
    close: async () => {
      closed = true;
      await (await receiver)?.close();
    },
  };
}
