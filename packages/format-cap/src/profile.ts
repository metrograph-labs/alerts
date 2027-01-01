/**
 * The profile of the messages of one authority. CAP gives each region code and each parameter as a name and a value, and
 * each authority has its own names. A profile is data of the source: the map of a message names no authority.
 *
 * `NWS_PROFILE` is the first profile: the codes and the parameters of the US warning system. An authority with other codes,
 * for example the `NUTS3` and `EMMA_ID` codes of MeteoAlarm, gets its own profile and no change of the map.
 */
import type { Instant, ProblemSink, ReadCode } from "@mark1russell7/alerts";
import { isSameCode, isUgcCode, parseVtec, ugcRegionCodes, type Vtec } from "@mark1russell7/alerts-format-nws";

import type { CapInfo, CapPair } from "./read.ts";
import { quoted } from "./quote.ts";
import { capTime } from "./values.ts";

/** One system of region codes that the messages of an authority use. */
export interface CapGeocode {
  /** The name of the value in a `geocode` element, for example `UGC`. The map compares it with no case. */
  readonly name: string;
  /**
   * This function reads one code: its region codes, and if it has the form of its system. The phenomena are the VTEC
   * phenomena of the info block. The map splits a value at its blanks, so a value with two codes gives two calls.
   */
  readonly read: (code: string, phenomena: readonly string[]) => ReadCode;
}

/** The facts of the event of one info block that only the profile of its authority can read. */
export interface CapEventFacts {
  /** The VTEC events of the block. */
  readonly vtec?: readonly Vtec[];
  /** The NWS code of the event, for example `TOW`. */
  readonly nwsCode?: string;
  /** The SAME code of the event, for example `TOR`. */
  readonly sameCode?: string;
  /** The end of the event. It can be after the end of the message. */
  readonly ends?: Instant;
  /** The headline of the block, for a block with no `headline` element. */
  readonly headline?: string;
}

/** The names of the codes and the parameters of one authority. */
export interface CapProfile {
  readonly geocodes: readonly CapGeocode[];
  /** This function reads the facts of the event of an info block. The path is the path of the block, for each problem. */
  readonly event?: (info: CapInfo, path: string, problems: ProblemSink) => CapEventFacts;
}

/** The names of the event codes of the NWS. IPAWS gives `NationalWeatherService`, and the NWS API also gives `NWS`. */
const NWS_CODE_NAMES: readonly string[] = ["NationalWeatherService", "NWS"];

/** This function gives the values of each pair with the name, in order. The case of the name is significant. */
const valuesOf = (pairs: readonly CapPair[], name: string): string[] => pairs.filter((pair) => pair.valueName === name).map((pair) => pair.value);

/** This function reads the VTEC, the event codes, the end and the headline of an info block of the US warning system. */
function nwsEventFacts({ parameters, eventCodes }: CapInfo, path: string, problems: ProblemSink): CapEventFacts {
  const vtec = valuesOf(parameters, "VTEC").flatMap((text): Vtec[] => {
    const parsed = parseVtec(text);
    if (parsed === undefined) problems.add(`${path}.parameter.VTEC`, `the text ${quoted(text)} is not a P-VTEC string`);
    return parsed === undefined ? [] : [parsed];
  });
  const nwsCode = NWS_CODE_NAMES.map((name) => valuesOf(eventCodes, name)[0]).find((value) => value !== undefined);
  const sameCode = valuesOf(eventCodes, "SAME")[0];
  const ends = capTime(valuesOf(parameters, "eventEndingTime")[0], `${path}.parameter.eventEndingTime`, problems);
  const headline = valuesOf(parameters, "NWSheadline")[0];
  return {
    vtec,
    ...(nwsCode === undefined ? {} : { nwsCode }),
    ...(sameCode === undefined ? {} : { sameCode }),
    ...(ends === undefined ? {} : { ends }),
    ...(headline === undefined ? {} : { headline }),
  };
}

/**
 * The profile of the US warning system. It reads the UGC and SAME region codes. It also reads the VTEC, the event codes, the end
 * and the headline of the NWS. The messages of IPAWS, of the tsunami centers and of NWWS-OI have these names.
 *
 * A UGC zone code of an alert with the VTEC phenomenon `FW` is a fire zone (`ugc-fire`). A UGC value of an unknown form stays a
 * `ugc` code that is not readable.
 */
export const NWS_PROFILE: CapProfile = {
  geocodes: [
    {
      name: "UGC",
      read: (text, phenomena) => {
        const code = text.toUpperCase();
        const codes = ugcRegionCodes(code, phenomena);
        return codes.length === 0 ? { codes: [{ system: "ugc", code }], readable: false } : { codes, readable: isUgcCode(code) };
      },
    },
    { name: "SAME", read: (code) => ({ codes: [{ system: "same", code }], readable: isSameCode(code) }) },
  ],
  event: nwsEventFacts,
};
