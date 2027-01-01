/**
 * The lock of the tables. `fixtures/tables.json` has each row of them, next to the published list that it comes from. A change of one
 * row, for example the Extreme Wind Warning as a watch, makes this test red. A correct change also changes the file.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fromNwsCode, NAME_ALIASES, NWS_CODES, NWS_NOT_SENT, PHENOMENA, SAME_CODES, SIGNIFICANCE, STAGE_WORDS, type EventCode } from "./kinds.ts";
import { VTEC_OFFICES } from "./nws.ts";
import { CLOSING_ACTIONS } from "./vtec.ts";
import { WEA_EVENT_CODES, WEA_PARAMETER } from "./wea.ts";

type Row = readonly [kind: string, significance: string | null, label: string];

interface Lock {
  readonly offices: Readonly<Record<string, string>>;
  readonly publishedOffices: { readonly ids: readonly string[]; readonly noVtecOffice: readonly string[] };
  readonly phenomena: Readonly<Record<string, readonly [kind: string, label: string]>>;
  readonly significance: Readonly<Record<string, string>>;
  readonly stageWords: Readonly<Record<string, string>>;
  readonly sameCodes: Readonly<Record<string, Row>>;
  readonly nwsCodes: Readonly<Record<string, Row>>;
  readonly exactNames: Readonly<Record<string, string>>;
  readonly names: Readonly<Record<string, Row>>;
  readonly closingActions: readonly string[];
  readonly weaEventCodes: readonly string[];
  readonly notSent: readonly string[];
}

const LOCK = JSON.parse(readFileSync(new URL("../fixtures/tables.json", import.meta.url), "utf8")) as Lock;

const rows = (table: Readonly<Record<string, EventCode>>): Record<string, Row> =>
  Object.fromEntries(Object.entries(table).map(([key, row]) => [key, [row.code, row.significance ?? null, row.label]]));

describe("the lock of the tables", () => {
  it("holds each office with its VTEC id", () => {
    expect(Object.fromEntries(VTEC_OFFICES)).toEqual(LOCK.offices);
  });

  it("knows each office of the published list of the NWS API, or names it as an id with no VTEC office", () => {
    const published = LOCK.publishedOffices.ids.flatMap((line) => line.split(" "));
    expect(new Set(published).size).toBe(133);
    expect(published.filter((id) => !VTEC_OFFICES.has(id)).sort()).toEqual(LOCK.publishedOffices.noVtecOffice);
    // The other direction: an id of the table that is not in the list is the IEM id of San Juan or a national center.
    expect([...VTEC_OFFICES.keys()].filter((id) => !published.includes(id)).sort()).toEqual(["AAQ", "HEB", "JSJ", "NHC", "WNS"]);
  });

  it("holds each phenomenon, each significance letter and each stage word", () => {
    expect(Object.fromEntries(Object.entries(PHENOMENA).map(([key, row]) => [key, [row.code, row.label]]))).toEqual(LOCK.phenomena);
    expect(SIGNIFICANCE).toEqual(LOCK.significance);
    expect(STAGE_WORDS).toEqual(LOCK.stageWords);
  });

  it("holds each event code and each other name of an event", () => {
    expect(rows(SAME_CODES)).toEqual(LOCK.sameCodes);
    expect(rows(NWS_CODES)).toEqual(LOCK.nwsCodes);
    expect(rows(NAME_ALIASES)).toEqual(LOCK.names);
  });

  it("holds the name of each event that does not follow the pattern of hazard and stage", () => {
    const odd = Object.entries(PHENOMENA).flatMap(([phenomenon, hazard]) =>
      Object.entries(SIGNIFICANCE).flatMap(([letter, stage]) => {
        const label = fromNwsCode(phenomenon + letter)?.label;
        // A code with a row of its own, for example HWO, has the name of that row.
        const own = Object.hasOwn(NWS_CODES, phenomenon + letter) || Object.hasOwn(SAME_CODES, phenomenon + letter);
        return own || label === undefined || label === `${hazard.label} ${STAGE_WORDS[stage]}` ? [] : [[phenomenon + letter, label]];
      }),
    );
    expect(Object.fromEntries(odd)).toEqual(LOCK.exactNames);
  });

  it("holds the closing actions, the event codes of the WEA messages and the kinds that the NWS does not send", () => {
    expect([...CLOSING_ACTIONS]).toEqual(LOCK.closingActions);
    expect(WEA_EVENT_CODES).toEqual(LOCK.weaEventCodes);
    expect(Object.keys(NWS_NOT_SENT)).toEqual(LOCK.notSent);
    expect(WEA_PARAMETER).toBe("WEAHandling");
  });
});
