import { readFileSync } from "node:fs";

import type { Instant, Observation } from "@mark1russell7/alerts";
import { createObserver, MALFORMED_BODY } from "@mark1russell7/alerts-fetch";
import type { Reply } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";

import { closedDay, createFdicSource, FAILURES_PATH, FDIC_DESCRIPTOR, isRecent, mapObservation, readAnswer, readFailureList } from "./index.ts";

const BODY = readFileSync(new URL("../fixtures/failures.json", import.meta.url), "utf8");
const NOW: Instant = Date.parse("2026-12-22T12:00:00Z");
const URL_TEXT = `https://fdic.example${FAILURES_PATH}`;
const reply = (body: string, status = 200): Reply => ({ status, statusText: "", headers: {}, body });
const FACTS = { fetched: NOW, observation: createObserver(FDIC_DESCRIPTOR.id, NOW, { url: URL_TEXT, status: 200, latency: 1 }) };
const observationsOf = (body: string): readonly Observation[] => {
  const outcome = readAnswer(reply(body), FACTS);
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.value.observations;
};

describe("the reader of the failures", () => {
  it("reads the days of the API, also with one digit, and refuses a day that does not exist", () => {
    expect(closedDay("12/4/2026")).toBe("2026-12-04");
    expect(closedDay("2/30/2026")).toBeUndefined();
    expect(closedDay("2026-12-04")).toBeUndefined();
    expect(closedDay(undefined)).toBeUndefined();
  });

  it("does not take an empty list for a time with no failure", () => {
    expect(readFailureList('{"data":[]}')).toEqual({ ok: false, reason: "the list of failures is empty", malformed: false });
    expect(readFailureList("{}")).toMatchObject({ ok: false, malformed: false });
    expect(readFailureList(BODY.slice(0, 400))).toMatchObject({ ok: false, malformed: true });
  });
});

describe("a bad answer", () => {
  it("is a fault of the connection for a body that is cut, and of the server for a body of another form", () => {
    expect(readAnswer(reply(BODY.slice(0, 400)), FACTS)).toBe(MALFORMED_BODY);
    expect(readAnswer(reply("{}"), FACTS)).toEqual({ ok: false, kind: "server", message: "the answer has no list of failures" });
  });
});

describe("the observations of one answer", () => {
  it("hold the recent failures, and no assistance and no old failure", () => {
    expect(observationsOf(BODY).map((observation) => (JSON.parse(observation.body) as { NAME: string }).NAME)).toEqual(["SAMPLE RIVER BANK", "SAMPLE HILL SAVINGS"]);
  });

  it("keep their ids when only the index of the API changes", () => {
    const again = BODY.replace("2026-12-21T09:00:00Z", "2026-12-22T09:00:00Z").replaceAll('"score": 1', '"score": 2');
    expect(again).not.toBe(BODY);
    expect(observationsOf(again).map(({ id }) => id)).toEqual(observationsOf(BODY).map(({ id }) => id));
  });

  it("hold a record with a bad day, so the map tells of the change of the format", () => {
    expect(isRecent({ RESTYPE: "FAILURE", FAILDATE: "2026-12-18" }, NOW)).toBe(true);
    const [first] = observationsOf(BODY.replace("12/18/2026", "2026-12-18"));
    expect(mapObservation(first as Observation)).toMatchObject({ reports: [], problems: [{ path: "FAILDATE", fatal: true }] });
  });
});

describe("the completeness of one answer", () => {
  const completeOf = (body: string) => {
    const outcome = readAnswer(reply(body), FACTS);
    return outcome.ok && outcome.value.complete;
  };

  it("is given only when the map can read each recent record, so a change of the format ends no failure", () => {
    expect(completeOf(BODY)).toBe(true);
    for (const [from, to] of [["12/18/2026", "2026-12-18"], ['"SAMPLE RIVER BANK"', "null"], ["90001", "null"]] as const) {
      const changed = BODY.replace(from, to);
      expect(changed).not.toBe(BODY);
      expect(completeOf(changed), to).toBe(false);
    }
  });
});

describe("the map of a failure", () => {
  const reports = observationsOf(BODY).flatMap((observation) => mapObservation(observation).reports);

  it("gives the bank as the subject, and the closing day as the time", () => {
    expect(reports[0]).toMatchObject({
      key: "90001/2026-12-18",
      kind: { code: "market.bank.failure" },
      severity: "moderate",
      sent: Date.parse("2026-12-18T00:00:00Z"),
      areas: [],
      about: [{ system: "fdic-cert", id: "90001", label: "SAMPLE RIVER BANK" }],
      headline: "SAMPLE RIVER BANK (SPRINGFIELD, IL) failed, and EXAMPLE NATIONAL BANK takes its deposits",
      parameters: { transaction: ["PA"], assets: ["$612.3M"], deposits: ["$540.1M"] },
    });
  });

  it("is severe when no bank takes the deposits", () => {
    expect(reports[1]).toMatchObject({ severity: "severe", headline: "SAMPLE HILL SAVINGS (SALEM, OR) failed, and the FDIC names no acquiring bank" });
    expect(reports[1]?.parameters).not.toHaveProperty("acquirer");
  });

  it("does not throw for a body that is not a failure", () => {
    const [first] = observationsOf(BODY) as readonly [Observation, ...Observation[]];
    for (const body of ["", "[]", "null", "{}", '{"CERT":1}']) expect(mapObservation({ ...first, body }).problems[0]?.fatal).toBe(true);
  });
});

describe("the source", () => {
  /** This function makes a source whose transport gives one answer, and records the URL of each request. */
  function sourceWith(status: number, body: string) {
    const urls: string[] = [];
    const clock = { now: () => NOW, sleep: async () => {} };
    const source = createFdicSource({
      pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
      transport: async (request) => {
        urls.push(request.url);
        return { status, statusText: "", headers: {}, body };
      },
      userAgent: "alerts-tests",
      minIntervalMs: 0,
    });
    return { source, urls };
  }

  it("asks one time for the newest failures, and the request names no place", async () => {
    const { source, urls } = sourceWith(200, BODY);
    const outcome = await source.fetch({ watch: { places: [] } });
    expect(outcome).toMatchObject({ ok: true, complete: true });
    expect(urls).toEqual([`https://api.fdic.gov${FAILURES_PATH}`]);
    expect(source.describe()).toBe(FDIC_DESCRIPTOR);
    expect(FDIC_DESCRIPTOR).toMatchObject({ kinds: ["market.bank.failure"], auth: "none", listing: "snapshot" });
  });

  it("gives a failure for a server error, a cut answer and an answer with no list", async () => {
    for (const [status, body, kind] of [[503, "", "server"], [200, BODY.slice(0, 300), "network"], [200, '{"data":[]}', "server"]] as const) {
      expect(await sourceWith(status, body).source.fetch({ watch: { places: [] } })).toMatchObject({ ok: false, failure: { kind } });
    }
  });
});
