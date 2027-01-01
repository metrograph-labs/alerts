import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SpanKind } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import type { MeteredObservation } from "@mark1russell7/market";
import { AZURE_SOURCE, PLAN_PROVIDERS } from "@mark1russell7/market-sources";
import { canonicalUnit } from "@mark1russell7/quantity";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { embeddedProcess, service } from "@mark1russell7/service";
import { ms, seconds } from "@procedures/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAckIntake } from "./ack-intake.ts";
import { ACCOUNT_FACTS, LIMIT_MARK, type AccountFacts } from "./placement-accounts.ts";
import { createPlacementAsk, PLACEMENT_ASK_HOLDS_ATTRIBUTE, PLACEMENT_ASK_KEY, PLACEMENT_ASK_OUTCOME_ATTRIBUTE, placementAskCall } from "./placement-ask-call.ts";
import { ASK_FRONT_AGE_MS, askLines, placementAsk, readPlacementAsk, type AskAnswer, type FrontFields } from "./placement-ask.ts";
import { FRONT_FILE, FRONT_FORMAT } from "./placement-front.ts";
import { assumedInputs, distinctRows, frontLevels, measuredBuild, placementLayer, planCopies, type ChanceInput, type FixedCopy, type PlacementChances } from "./placement.ts";
import { CALL_DURATION_METRIC } from "./procedure-signals.ts";
import { runtimeHost } from "./procedures-host.ts";
import { startTelemetry } from "./telemetry.ts";

// Each provider, region, price and chance of this file is made up. The names are neutral.

const NOW = Date.parse("2026-12-10T12:00:00Z");
const AT = "2026-12-10T06:00:00.000Z";

const measured = (works: number): ChanceInput => ({ works, kind: "measured", source: "a test measure" });
const assumed = (works: number): ChanceInput => ({ works, kind: "assumed", source: "a test input" });

function offer(provider: string, region: string, hourly: number, country: string): MeteredObservation {
  const id = `${provider}:p1/${region}`;
  return {
    offer: { id, source: provider, sourceId: `p1/${region}`, title: id, location: { provider, region, country }, term: { kind: "on-demand" }, specs: [{ name: "memory", value: "2048 MiB" }] },
    reading: {
      offerId: id,
      at: AT,
      period: { value: 1, unit: "mo" },
      meters: [{ name: "compute", tiers: [{ from: { value: 0, unit: "h" }, unitPrice: { value: hourly, unit: canonicalUnit("USD/h") } }] }],
    },
  };
}

const FIXED: readonly FixedCopy[] = [
  { kind: "site", site: "home", country: "NL" },
  { kind: "cloud", provider: "provider-a", region: "a1", country: "NL" },
];

// The cheapest offer is at the provider of a live copy. Provider B has two equal regions, and provider D has assumed inputs.
const OFFERS = [offer("provider-a", "a2", 0.005, "DE"), offer("provider-b", "b1", 0.01, "NL"), offer("provider-b", "b2", 0.01, "FR"), offer("provider-c", "c1", 0.02, "US"), offer("provider-d", "d1", 0.006, "US")];

const MEASURED_IDS = ["site:home", "provider:provider-a", "region:provider-a/a1", "region:provider-a/a2", "provider:provider-b", "region:provider-b/b1", "region:provider-b/b2", "provider:provider-c", "region:provider-c/c1"];

const CHANCES: PlacementChances = {
  provider: assumed(0.999),
  region: assumed(0.998),
  host: measured(0.97),
  site: assumed(0.99),
  overrides: MEASURED_IDS.map((id) => ({ id, ...measured(0.999) })),
  joint: { works: [measured(0.97), measured(0.97)], anyWorks: measured(0.998) },
};

const FACTS: readonly AccountFacts[] = ["provider-b", "provider-c"].map((provider) => ({
  provider,
  name: `The ${provider}`,
  steps: ["Open the account.", `Set ${LIMIT_MARK} USD.`],
  limit: { hard: false, text: "An alert only." },
  key: { narrow: true, rights: ["hosts:read_write"] },
  sources: [{ url: "https://docs.provider.test/keys", read: "2026-12-01" }],
}));

/** This function gives a front as `placement-plan.ts` writes it, from the real layer, search and levels. */
function front(chances: PlacementChances = CHANCES, offers: readonly MeteredObservation[] = OFFERS, costLimit = 15): FrontFields {
  const build = placementLayer({ offers, needs: { minMemoryMiB: 1024, currency: "USD" }, chances, copies: 2, fixed: FIXED, costLimit });
  const only = measuredBuild(build, chances);
  const levels =
    only === undefined
      ? undefined
      : frontLevels(distinctRows(planCopies(only, "2026-12-10").front)).map((level) => ({
          cost: level.cost,
          chance: level.chance,
          choices: level.rows.map((row) => ({ choice: row.choice, sources: row.sources, assumedInputs: [...assumedInputs(only.layer, chances, row)] })),
        }));
  return {
    format: FRONT_FORMAT,
    at: AT,
    inputs: {
      fixed: [...FIXED],
      base: { assumed: [], layered: [], missing: [] },
      chances: chances.joint === undefined ? {} : { joint: { works: [...chances.joint.works], anyWorks: chances.joint.anyWorks } },
      costLimit,
      spend: null,
    },
    reads: [{ source: "the plans of provider B", problems: [] }],
    gaps: [],
    host: chances.host.kind,
    countries: Object.fromEntries(offers.map(({ offer: each }) => [`${each.location.provider}/${each.location.region!}`, each.location.country!])),
    measured: levels === undefined ? null : { levels },
  };
}

const GOOD = front();

/** This function gives the front with other inputs. */
const withInputs = (extra: Partial<FrontFields["inputs"]>): FrontFields => ({ ...GOOD, inputs: { ...GOOD.inputs, ...extra } });

const codes = (answer: AskAnswer): readonly string[] => (answer.ok ? [] : answer.holds.map((hold) => hold.code));

describe("the ask for the next copy", () => {
  it("names the cheapest measured copy at a provider and in a country of no live copy, with the steps, the limit and the key", () => {
    const ask = placementAsk(GOOD, NOW, FACTS);
    expect(ask).toMatchObject({
      ok: true,
      provider: "provider-b",
      region: "b2",
      country: "FR",
      offer: "provider-b:p1/b2",
      limit: { usdMonth: 15, hard: false },
      steps: ["Open the account.", "Set 15 USD."],
      key: { narrow: true, rights: ["hosts:read_write"] },
      open: ["The provider-b does not stop the cost at the limit."],
    });
    if (!ask.ok) throw new Error("The ask is held.");
    expect(ask.cost).toBeCloseTo(7.3, 6);
    expect(ask.chance.next).toBeGreaterThan(ask.chance.now);
    const text = askLines(ask).join("\n");
    for (const part of ["The provider-b", "b2 (FR)", "7.30 USD a month", "1. Open the account.", "2. Set 15 USD.", "The limit is 15 USD a month.", "hosts:read_write", "No account and no cost exists before the answer"]) expect(text).toContain(part);
  });

  it.each([
    ["b1", "FR", "NL"],
    ["b2", "NL", "FR"],
  ])("takes the region %s, the one in a country of no live copy, from two equal regions", (region, first, second) => {
    const countries = { ...GOOD.countries, "provider-b/b1": first, "provider-b/b2": second };
    expect(placementAsk({ ...GOOD, countries }, NOW, FACTS)).toMatchObject({ ok: true, provider: "provider-b", region });
  });

  it("passes over a cheaper copy that adds nothing to the chance", () => {
    const levels = GOOD.measured!.levels;
    const idle = { cost: 0.01, chance: levels[0]!.chance, choices: [{ choice: { "copy-1": "provider-c/c1" }, sources: { "copy-1": "provider-c:p1/c1" }, assumedInputs: [] }] };
    expect(placementAsk({ ...GOOD, measured: { levels: [...levels, idle] } }, NOW, FACTS)).toMatchObject({ ok: true, provider: "provider-b" });
  });

  it("compares no countries when the country of a live copy is not known, and tells it", () => {
    const value = withInputs({ fixed: [{ kind: "site" }, FIXED[1]!] });
    const regions = [["NL", "FR"], ["FR", "NL"]].map(([first, second]) => placementAsk({ ...value, countries: { ...GOOD.countries, "provider-b/b1": first, "provider-b/b2": second } }, NOW, FACTS));
    expect(new Set(regions.map((ask) => (ask.ok ? ask.region : undefined))).size).toBe(1);
    expect(regions[0]).toMatchObject({ ok: true, open: [expect.any(String), "The country of a live copy is not known. The ask does not compare the countries."] });
  });

  it.each<readonly [string, FrontFields, string]>([
    ["an assumed chance of the new host", front({ ...CHANCES, host: assumed(0.99) }), "The chance of the new host is assumed."],
    ["a provider with no measured chance", { ...GOOD, gaps: [{ provider: "provider-d" }] }, "These providers have no measured chance, and the ask does not compare them: provider-d."],
  ])("tells %s as an open point", (_, value, point) => {
    const ask = placementAsk(value, NOW, FACTS);
    expect(ask).toMatchObject({ ok: true, open: expect.arrayContaining([point]) as unknown });
    expect(askLines(ask)).toContain(`Open: ${point}`);
  });

  it("has no open point for a hard limit of the provider", () => {
    expect(placementAsk(GOOD, NOW, FACTS.map((facts) => ({ ...facts, limit: { ...facts.limit, hard: true } })))).toMatchObject({ ok: true, open: [] });
  });

  it("names the limit when each copy costs more", () => {
    expect(askLines(placementAsk(front(CHANCES, OFFERS, 5), NOW, FACTS))[1]).toContain("a cost of 5 USD a month or less");
  });

  it.each<readonly [string, unknown, readonly string[]]>([
    ["no file", undefined, ["no-front"]],
    ["another format", { ...GOOD, format: "placement-front/0" }, ["no-front"]],
    ["an old front", { ...GOOD, at: new Date(NOW - ASK_FRONT_AGE_MS - 1).toISOString() }, ["old-front"]],
    ["a front after the clock", { ...GOOD, at: new Date(NOW + 1).toISOString() }, ["old-front"]],
    ["no live copy", withInputs({ fixed: [] }), ["no-copies", "no-facts"]],
    ["no shared needs", withInputs({ base: null }), ["no-base"]],
    ["an assumed shared need", withInputs({ base: { assumed: ["push"], layered: [], missing: [] } }), ["assumed-need"]],
    ["a shared need with a chance of the layer only", withInputs({ base: { assumed: [], layered: ["push"], missing: [] } }), ["assumed-need"]],
    ["a shared need with no chance", withInputs({ base: { assumed: [], layered: [], missing: ["push"] } }), ["assumed-need"]],
    ["no joint measure", withInputs({ chances: {} }), ["no-joint"]],
    ["an assumed joint measure", withInputs({ chances: { joint: { works: [{ kind: "measured" }], anyWorks: { kind: "assumed" } } } }), ["assumed-joint"]],
    ["no limit of cost", withInputs({ costLimit: null }), ["no-limit"]],
    ["a limit of another provider", withInputs({ spend: "provider:texts" }), ["no-limit"]],
    ["a limit below each cost", front(CHANCES, OFFERS, 5), ["no-choice"]],
    ["a failed price read", { ...GOOD, reads: [...GOOD.reads, { source: "the plans of provider C", problems: ["HTTP 503"] }] }, ["failed-read"]],
    ["no front of measured inputs", { ...GOOD, measured: null }, ["no-measured-front"]],
    ["each measured provider has a live copy", front(CHANCES, [OFFERS[0]!]), ["no-choice"]],
    ["an assumed chance of the home site", front({ ...CHANCES, overrides: CHANCES.overrides!.filter((item) => item.id !== "site:home") }), ["assumed-part"]],
  ])("holds the ask for %s", (_, value, expected) => {
    const answer = placementAsk(value, NOW, FACTS);
    expect(codes(answer)).toEqual(expected);
    expect(askLines(answer)).toHaveLength(1 + expected.length);
  });

  it("holds the ask for a provider with no facts, and takes a front of exactly 7 days", () => {
    expect(codes(placementAsk(GOOD, NOW, FACTS.slice(1)))).toEqual(["no-facts"]);
    expect(placementAsk({ ...GOOD, at: new Date(NOW - ASK_FRONT_AGE_MS).toISOString() }, NOW, FACTS).ok).toBe(true);
  });

  it("gives each cause at one time", () => {
    expect(codes(placementAsk(withInputs({ base: null, costLimit: null, chances: {} }), NOW, FACTS))).toEqual(["no-base", "no-joint", "no-limit"]);
  });
});

describe("the facts of the accounts", () => {
  it("has the steps, the limit, the key and the sources of each provider of the offers", () => {
    expect(ACCOUNT_FACTS.map((facts) => facts.provider).sort()).toEqual([...PLAN_PROVIDERS.map((provider) => provider.provider), AZURE_SOURCE].sort());
    for (const facts of ACCOUNT_FACTS) {
      expect(facts.steps.filter((step) => step.includes(LIMIT_MARK))).toHaveLength(1);
      expect(facts.key.rights.length).toBeGreaterThan(0);
      expect(facts.sources.length).toBeGreaterThan(0);
      for (const source of facts.sources) expect([new URL(source.url).protocol, Number.isFinite(Date.parse(source.read))]).toEqual(["https:", true]);
    }
  });
});

describe("the procedure of the ask", () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "placement-ask-"));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("holds the ask for a missing file and for a file that is not JSON, and rejects for a folder", async () => {
    expect(codes(await readPlacementAsk(join(folder, FRONT_FILE), NOW))).toEqual(["no-front"]);
    await writeFile(join(folder, FRONT_FILE), "{");
    expect(codes(await readPlacementAsk(join(folder, FRONT_FILE), NOW))).toEqual(["no-front"]);
    await expect(readPlacementAsk(folder, NOW)).rejects.toThrow();
  });

  it("gives the ask with the token of the operator only, and each call has its signals with no provider", async () => {
    const TOKENS = { tell: "made-up-token-of-the-operator-of-this-test-0123456789", ack: "made-up-token-of-the-links-of-this-test-0123456789-ab" };
    const capture = captureTelemetry({ sdk: "external" });
    const records = new InMemoryLogRecordExporter();
    const context = startTelemetry({
      version: "0.0.0-test",
      copy: "copy-a",
      spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
      loggerProvider: (resource) => new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: records })] }),
      env: {},
    });
    let value: unknown = GOOD;
    let fault: Error | undefined;
    const metrics = new PullMetricReader();
    const reader = createPlacementAsk({
      meter: new MeterProvider({ readers: [metrics] }).getMeter("test"),
      read: async () => {
        if (fault !== undefined) throw fault;
        return placementAsk(value, NOW, FACTS);
      },
    });
    const host = runtimeHost({ tell: { intake: { take: () => ({ persons: 0, link: "none" }), drain: () => [] }, token: TOKENS.tell, port: 0, ack: createAckIntake({ acknowledge: () => "unknown" }), ackToken: TOKENS.ack, placementAsk: reader } });
    const builder = service("placement-ask-test")
      .readiness({ type: "debounce", interval: seconds(5), failAfter: 3, recoverAfter: 1 })
      .liveness({ type: "window", failAfter: seconds(45) })
      .startup(seconds(10))
      .phase("fail readiness", ms(10))
      .phase("stop intake", ms(500))
      .phase("drain", ms(1000))
      .phase("close transports", ms(500))
      .phase("stop the poller", ms(100))
      .phase("tear down dependencies", ms(500))
      .phase("close the health server", ms(100))
      .cooperativeWindow(ms(500))
      .onRepeatSignal("ignore");
    const life = await host.declare(builder).run({ process: embeddedProcess() });
    try {
      const port = Number(new URL(host.info.endpoints().find((endpoint) => endpoint.type === "http")!.address).port);
      const ask = placementAskCall({ port, token: TOKENS.tell });
      expect(await ask()).toEqual(placementAsk(GOOD, NOW, FACTS));
      value = withInputs({ base: null, costLimit: null });
      expect(codes(await ask())).toEqual(["no-base", "no-limit"]);
      fault = new TypeError("a fault with provider-b in its text");
      await expect(ask()).rejects.toThrow();
      await expect(placementAskCall({ port, token: TOKENS.ack })()).rejects.toThrow();

      const spans = (await capture.spans()).filter((span) => span.name === PLACEMENT_ASK_KEY && span.kind === SpanKind.SERVER);
      expect(spans.map((span) => span.attributes)).toEqual([
        { "rpc.method": PLACEMENT_ASK_KEY, [PLACEMENT_ASK_OUTCOME_ATTRIBUTE]: "ready" },
        { "rpc.method": PLACEMENT_ASK_KEY, [PLACEMENT_ASK_OUTCOME_ATTRIBUTE]: "held", [PLACEMENT_ASK_HOLDS_ATTRIBUTE]: ["no-base", "no-limit"] },
        { "rpc.method": PLACEMENT_ASK_KEY, "error.type": "TypeError" },
      ]);
      const logged = records.getFinishedLogRecords().filter((record) => record.eventName === PLACEMENT_ASK_KEY);
      expect(logged.map((record) => [record.severityText, record.spanContext?.spanId])).toEqual(spans.map((span, index) => [["INFO", "WARN", "ERROR"][index], span.spanContext().spanId]));
      const { readings } = await collectReadings(metrics, NOW);
      const counts = readings.filter((reading) => reading.series.startsWith(`${CALL_DURATION_METRIC}.count{`));
      expect(counts.map((reading) => [reading.series.slice(reading.series.indexOf("{")), reading.value]).sort()).toEqual([
        [`{${PLACEMENT_ASK_OUTCOME_ATTRIBUTE}="held",rpc.method="${PLACEMENT_ASK_KEY}"}`, 1],
        [`{${PLACEMENT_ASK_OUTCOME_ATTRIBUTE}="ready",rpc.method="${PLACEMENT_ASK_KEY}"}`, 1],
        [`{error.type="TypeError",rpc.method="${PLACEMENT_ASK_KEY}"}`, 1],
      ]);
      expect(JSON.stringify([spans.map((span) => span.attributes), logged.map((record) => [record.body, record.attributes]), readings])).not.toContain("provider-b");
    } finally {
      await life.shutdown("the test ended");
      await context.shutdown();
    }
  });
});
