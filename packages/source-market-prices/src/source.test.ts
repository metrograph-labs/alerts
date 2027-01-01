import { readFileSync } from "node:fs";

import { sourceDescriptorSchema, type FetchOutcome, type Observation, type SourceProcedures } from "@mark1russell7/alerts";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";

import { createFuelSource, createFxSource, createVixSource, DAY_MS, FUEL_PROVIDER, FX_PROVIDER, mapPrices, readEia, readRates, readVix, RETAIL_SERIES, VIX_PROVIDER, type PriceProvider } from "./index.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const KEY = "a key/of a test";
const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
const [RATES, VIX, RETAIL, SPOT] = [fixture("rates.json"), fixture("vix.csv"), fixture("retail.json"), fixture("spot.json")];

type Reply = { readonly status: number; readonly headers?: Record<string, string>; readonly body?: string };

/** This function makes the options of a source whose transport gives the replies in order, and records each request. */
function optionsWith(...replies: Reply[]) {
  const sent: { readonly url: string; readonly headers: Readonly<Record<string, string>> }[] = [];
  const clock = { now: () => NOW, sleep: async () => {} };
  const options = {
    pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
    transport: async (request: { readonly url: string; readonly headers?: Readonly<Record<string, string>> }) => {
      sent.push({ url: request.url, headers: { ...request.headers } });
      const reply = replies.shift();
      if (reply === undefined) throw new Error("no more replies");
      return { status: reply.status, statusText: "", headers: reply.headers ?? {}, body: reply.body ?? "" };
    },
    userAgent: "alerts-tests",
    minIntervalMs: 0,
  };
  return { options, sent };
}

const read = (source: SourceProcedures): Promise<FetchOutcome> => source.fetch({ watch: { places: [] } });
const observations = (outcome: FetchOutcome): readonly Observation[] => (outcome.ok ? outcome.observations : []);
const maps = (source: SourceProcedures, outcome: FetchOutcome) => observations(outcome).map((observation) => source.map({ observation }));

describe("the descriptors", () => {
  it.each([FX_PROVIDER, VIX_PROVIDER, FUEL_PROVIDER])("of $descriptor.id are valid, and declare each measure of the series", (provider: PriceProvider) => {
    expect(sourceDescriptorSchema.safeParse(provider.descriptor).error).toBeUndefined();
    const series = provider.requests(NOW).flatMap((request) => request.series);
    const measures = new Map((provider.descriptor.measures ?? []).map((measure) => [measure.id, measure]));
    for (const one of series) expect(measures.get(one.measure)?.area).toBe(one.area.type);
    expect(new Set(series.map(({ kind }) => kind))).toEqual(new Set(provider.descriptor.kinds));
  });

  it("puts each state of the United States in one petroleum district", () => {
    const states = RETAIL_SERIES.filter(({ area }) => area.type === "zone").flatMap(({ areas }) => areas.map((area) => (area.type === "code" ? area.code : "")));
    expect(states).toHaveLength(51);
    expect(new Set(states).size).toBe(51);
  });
});

describe("the exchange rates", () => {
  it("ask for the rates of 90 days, and give one series for each currency", async () => {
    const { options, sent } = optionsWith({ status: 200, body: RATES });
    const source = createFxSource(options);
    const outcome = await read(source);
    expect(sent[0]?.url).toBe("https://api.frankfurter.dev/v2/rates?base=USD&quotes=EUR,GBP,JPY,CNY,CAD,MXN,CHF,AUD,INR,KRW&providers=ECB&from=2026-09-23");
    // The fixture has two of the ten currencies.
    expect(outcome).toMatchObject({ ok: true, complete: false });
    const [euro, yen] = maps(source, outcome);
    expect(yen).toMatchObject({ reports: [], problems: [] });
    expect(yen?.readings).toHaveLength(12);
    expect(euro?.reports).toHaveLength(1);
    expect(euro?.reports[0]).toMatchObject({
      key: "fx-eur/2026-12-18",
      kind: { code: "market.price.fx" },
      severity: "minor",
      headline: "One US dollar in euros: 0.8650 EUR, -3.9% in 5 working days",
      about: [{ system: "currency", id: "EUR" }, { system: "price-series", id: "fx-eur" }],
      sent: Date.parse("2026-12-22T00:00:00Z"),
      expires: Date.parse("2026-12-26T00:00:00Z"),
    });
    expect(euro?.readings?.at(-1)).toMatchObject({ measure: "exchange-rate", series: "fx-eur", at: Date.parse("2026-12-21T00:00:00Z"), value: 0.865, area: { type: "world" } });
    const DAY = 86_400_000;
    const age = NOW - Date.parse("2026-12-21T00:00:00Z");
    const all = observations(outcome);
    expect(source.check?.({ observations: all })).toMatchObject({ pass: true, reason: `the oldest of the newest prices is of 2026-12-21, ${(age / DAY).toFixed(1)} days before the fetch`, age });
    // One series with an old price fails the check, also when the other series are new.
    expect(source.check?.({ observations: [{ ...all[0]!, fetched: NOW + 30 * DAY }, ...all.slice(1)] })).toMatchObject({ pass: false, late: true, age: age + 30 * DAY });
  });

  it("keep the key of the event when a new day comes, with a new version", async () => {
    const rows = JSON.parse(RATES) as { date: string; quote: string }[];
    const before = JSON.stringify(rows.filter(({ date }) => date < "2026-12-21"));
    const { options } = optionsWith({ status: 200, body: before }, { status: 200, body: RATES });
    const source = createFxSource(options);
    const [first] = maps(source, await read(source));
    const [second] = maps(source, await read(source));
    expect(second?.reports[0]?.key).toBe(first?.reports[0]?.key);
    expect(second?.reports[0]?.id).not.toBe(first?.reports[0]?.id);
  });
});

describe("the volatility index", () => {
  it("gives a moderate report for a close above 45", async () => {
    const { options } = optionsWith({ status: 200, body: VIX });
    const source = createVixSource(options);
    const outcome = await read(source);
    expect(outcome).toMatchObject({ ok: true, complete: true });
    expect(maps(source, outcome)[0]?.reports[0]).toMatchObject({ key: "vix/2026-12-17", severity: "moderate", headline: "Cboe volatility index (VIX): 46.00, +172.2% in 5 trading days" });
  });

  it("gives the series again after a 304 answer, with the same id", async () => {
    const { options, sent } = optionsWith({ status: 200, headers: { etag: '"a"' }, body: VIX }, { status: 304 });
    const source = createVixSource(options);
    const [first] = observations(await read(source));
    const [second] = observations(await read(source));
    expect(sent[1]?.headers["if-none-match"]).toBe('"a"');
    expect(second?.id).toBe(first?.id);
  });

  it("fails for a cut file and for a page that is not the file", async () => {
    expect(await read(createVixSource(optionsWith({ status: 200, body: VIX.slice(0, -5) }).options))).toMatchObject({ ok: false, failure: { kind: "network" } });
    expect(await read(createVixSource(optionsWith({ status: 200, body: "<html></html>" }).options))).toMatchObject({ ok: false, failure: { kind: "server" } });
  });
});

describe("the fuel prices", () => {
  it("give the district with the rise and the crude oil with the fall", async () => {
    const { options, sent } = optionsWith({ status: 200, body: RETAIL }, { status: 200, body: SPOT });
    const source = createFuelSource({ ...options, apiKey: KEY });
    const outcome = await read(source);
    expect(outcome).toMatchObject({ ok: true, complete: true });
    expect(sent.map(({ url }) => new URL(url).pathname)).toEqual(["/v2/petroleum/pri/gnd/data/", "/v2/petroleum/pri/spt/data/"]);
    expect(sent.every(({ url }) => new URL(url).searchParams.get("api_key") === KEY)).toBe(true);
    expect(JSON.stringify(outcome)).not.toContain(encodeURIComponent(KEY));
    const reports = maps(source, outcome).flatMap((result) => result.reports);
    expect(reports.map(({ headline }) => headline)).toEqual(["Regular gasoline on the Gulf Coast: 3.02 USD a gallon, +13.5% in 4 weeks", "WTI crude oil: 58.00 USD a barrel, -19.4% in 5 trading days"]);
    expect(reports[0]).toMatchObject({ kind: { code: "market.price.fuel" }, areas: expect.arrayContaining([{ type: "code", system: "iso3166", code: "US-TX" }]) as unknown });
    expect(reports[1]).toMatchObject({ kind: { code: "market.price.commodity" }, areas: [] });
  });

  it("keep the crude oil when the retail prices fail, and tell of a bad key with no key in the message", async () => {
    const partial = await read(createFuelSource({ ...optionsWith({ status: 503 }, { status: 200, body: SPOT }).options, apiKey: KEY }));
    expect(partial).toMatchObject({ ok: true, complete: false });
    expect(observations(partial)).toHaveLength(2);
    const bad = { status: 403, body: '{"error":{"code":"API_KEY_INVALID"}}' };
    const refused = await read(createFuelSource({ ...optionsWith(bad, bad).options, apiKey: KEY }));
    expect(refused).toMatchObject({ ok: false, failure: { kind: "auth" } });
    expect(JSON.stringify(refused)).not.toContain(encodeURIComponent(KEY));
  });
});

describe("the readers", () => {
  it("count each row that is not valid, and tell a cut body from a different format", () => {
    expect(readRates('[{"date":"2026-12-21","base":"EUR","quote":"USD","rate":1.1}]')).toMatchObject({ invalid: 1 });
    expect([readRates("[{"), readRates("{}"), readEia("{"), readEia('{"response":{}}'), readVix("DATE,CLOSE\n")]).toEqual(["cut", "other", "cut", "other", "other"]);
    expect(readVix("DATE,OPEN,HIGH,LOW,CLOSE\n12/21/2026,1,1,1,n/a\n")).toMatchObject({ invalid: 1 });
  });

  it("give a fatal problem for a body that is not a series, and no result of the check", () => {
    const observation = { id: "a", source: "cboe-vix", fetched: NOW, contentType: "application/json", body: "" } as unknown as Observation;
    for (const body of ["", "null", "{}", '{"series":"vix","points":[]}', '{"series":"vix","points":[["x",1]]}', '{"series":"fx-eur","points":[["2026-12-21",1]]}']) expect(mapPrices(VIX_PROVIDER, { ...observation, body }).problems[0]?.fatal).toBe(true);
    const source = createVixSource(optionsWith().options);
    expect(source.check?.({ observations: [] })).toBeUndefined();
    const old = { ...observation, body: JSON.stringify({ series: "vix", points: [["2026-12-01", 16]] }), fetched: Date.parse("2026-12-01T00:00:00Z") + 8 * DAY_MS };
    expect(source.check?.({ observations: [old] })?.pass).toBe(false);
  });
});
