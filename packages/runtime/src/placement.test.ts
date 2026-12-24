import type { MeteredObservation } from "@mark1russell7/market";
import { canonicalUnit } from "@mark1russell7/quantity";
import { checkPlacement } from "@mark1russell7/stack-placement";
import { describe, expect, it } from "vitest";
import {
  baseAssumed,
  baseInputLines,
  causeFragment,
  fixedName,
  readCauses,
  unnamedInputs,
  withCauses,
  COMMON_FRAGMENT,
  jointFit,
  readBase,
  readJoint,
  assumedInputs,
  azureSizesFor,
  choiceCount,
  computeMeter,
  countryFragment,
  DEFAULT_METRO_KM,
  metroFragment,
  readPoints,
  distinctRows,
  fixedSlotId,
  fragmentInput,
  frontLevels,
  measuredBuild,
  memoryMiB,
  monthCost,
  placementLayer,
  planCopies,
  providerFragment,
  regionFragment,
  siteFragment,
  slotId,
  spendLimitOf,
  type FixedCopy,
  type PlacementBase,
  type PlacementChances,
  type PlacementInput,
  type SharedCause,
  windowsOffer,
} from "./placement.ts";

// Each provider, region, price and chance of this file is made up. The names are neutral.

const TODAY = "2026-11-23";

interface OfferSpec {
  readonly provider: string;
  readonly region: string;
  readonly plan: string;
  readonly hourly: number;
  readonly memory?: string;
  readonly term?: "on-demand" | "spot";
  readonly currency?: string;
  readonly country?: string;
  readonly point?: { readonly lat: number; readonly lon: number };
}

function offer(spec: OfferSpec): MeteredObservation {
  const term = spec.term ?? "on-demand";
  const id = `${spec.provider}:${spec.plan}/${spec.region}/${term}`;
  const currency = spec.currency ?? "USD";
  return {
    offer: {
      id,
      source: spec.provider,
      sourceId: `${spec.plan}/${spec.region}/${term}`,
      title: `${spec.provider} ${spec.plan}`,
      location: { provider: spec.provider, region: spec.region, ...(spec.country === undefined ? {} : { country: spec.country }), ...(spec.point === undefined ? {} : { point: spec.point }) },
      term: { kind: term },
      specs: [{ name: "memory", value: spec.memory ?? "2048 MiB" }],
    },
    reading: {
      offerId: id,
      at: "2026-11-23T00:00:00Z",
      period: { value: 1, unit: "mo" },
      meters: [{ name: "compute", tiers: [{ from: { value: 0, unit: "h" }, unitPrice: { value: spec.hourly, unit: canonicalUnit(`${currency}/h`) } }] }],
    },
  };
}

const CHANCES: PlacementChances = {
  provider: { works: 0.999, kind: "assumed", source: "a test input" },
  region: { works: 0.998, kind: "assumed", source: "a test input" },
  host: { works: 0.99, kind: "assumed", source: "a test input" },
};

function input(offers: readonly MeteredObservation[], extra: Partial<PlacementInput> = {}): PlacementInput {
  return { offers, needs: { minMemoryMiB: 1024, currency: "USD" }, chances: CHANCES, copies: 2, ...extra };
}

describe("the offers of a placement", () => {
  it("reads the memory of an offer in MiB", () => {
    expect(memoryMiB(offer({ provider: "provider-a", region: "europe-west1", plan: "p1", hourly: 0.01, memory: "2 GiB" }))).toBe(2048);
    expect(memoryMiB(offer({ provider: "provider-a", region: "europe-west1", plan: "p1", hourly: 0.01, memory: "a lot" }))).toBeUndefined();
  });

  it("gives the cost of a month of 730 hours", () => {
    const cost = monthCost(offer({ provider: "provider-a", region: "europe-west1", plan: "p1", hourly: 0.01 }));
    expect(cost?.currency).toBe("USD");
    expect(cost?.value).toBeCloseTo(7.3, 9);
  });

  it("keeps the cheapest offer of each provider and region, and counts each skip", () => {
    const build = placementLayer(
      input([
        offer({ provider: "provider-a", region: "europe-west1", plan: "small", hourly: 0.01 }),
        offer({ provider: "provider-a", region: "europe-west1", plan: "large", hourly: 0.03 }),
        offer({ provider: "provider-a", region: "europe-west1", plan: "tiny", hourly: 0.001, memory: "512 MiB" }),
        offer({ provider: "provider-a", region: "europe-west1", plan: "spot", hourly: 0.002, term: "spot" }),
        offer({ provider: "provider-a", region: "europe-west1", plan: "euro", hourly: 0.002, currency: "EUR" }),
        offer({ provider: "provider-b", region: "europe-west1", plan: "small", hourly: 0.02 }),
      ]),
    );
    expect(build.skipped).toEqual({ term: 1, currency: 1, memory: 1, meter: 0, dearer: 1 });
    const [first, second] = build.layer.slots;
    expect(first?.candidates.map((candidate) => [candidate.key, candidate.source])).toEqual([
      ["provider-a/europe-west1", "provider-a:small/europe-west1/on-demand"],
      ["provider-b/europe-west1", "provider-b:small/europe-west1/on-demand"],
    ]);
    expect(first?.optional).toBeUndefined();
    expect(second?.optional).toBe(true);
    expect(build.layer.shared?.map((item) => item.id)).toEqual([
      providerFragment("provider-a"),
      regionFragment("provider-a", "europe-west1"),
      providerFragment("provider-b"),
      regionFragment("provider-b", "europe-west1"),
    ]);
    expect(build.layer.limits).toBeUndefined();
    expect(choiceCount(build.layer)).toBe(6);
    expect(checkPlacement(build.layer, build.base).filter((fault) => fault.level === "error")).toEqual([]);
  });

  it("refuses a chance input with no source or out of range", () => {
    const bad = { ...CHANCES, host: { works: 1.2, kind: "assumed" as const, source: "a test input" } };
    expect(() => placementLayer(input([], { chances: bad }))).toThrow(RangeError);
    const blank = { ...CHANCES, region: { works: 0.9, kind: "assumed" as const, source: " " } };
    expect(() => placementLayer(input([], { chances: blank }))).toThrow(RangeError);
  });
});

// An offer in the form of the Azure parser: its one meter of hours has the name of its size, and the specs name the product.
function sized(product: string, size: string, hourly: number, meters: readonly string[] = [size]): MeteredObservation {
  const base = offer({ provider: "provider-c", region: "region-c", plan: size, hourly, memory: "1 GiB" });
  return {
    offer: { ...base.offer, specs: [...base.offer.specs, { name: "productName", value: product }, { name: "os", value: /\bWindows\b/u.test(product) ? "windows" : "linux" }] },
    reading: { ...base.reading, meters: meters.map((name) => ({ name, tiers: [{ from: { value: 0, unit: "h" }, unitPrice: { value: hourly, unit: canonicalUnit("USD/h") } }] })) },
  };
}

describe("the offers of virtual machines (AL-146)", () => {
  it("uses the one meter of hours of an offer with no compute meter", () => {
    const machine = sized("Machines Series X", "X1", 0.02);
    expect(computeMeter(machine)).toBe("X1");
    expect(monthCost(machine)?.value).toBeCloseTo(14.6, 9);
    expect(computeMeter(offer({ provider: "provider-a", region: "europe-west1", plan: "p1", hourly: 0.01 }))).toBe("compute");
  });

  it("gives no compute meter to an offer with two meters of hours", () => {
    const two = sized("Machines Series X", "X1", 0.02, ["X1", "X1 extra"]);
    expect(computeMeter(two)).toBeUndefined();
    expect(monthCost(two)).toBeUndefined();
  });

  it("puts an offer with one meter of hours into the layer", () => {
    const build = placementLayer(input([sized("Machines Series X", "X1", 0.02)]));
    expect(build.skipped.meter).toBe(0);
    expect(build.layer.slots[0]?.candidates.map((candidate) => candidate.key)).toEqual(["provider-c/region-c"]);
  });

  it("tells a Windows offer by its spec os (AL-199)", () => {
    expect(windowsOffer(sized("Machines Series X Windows", "X1", 0.03))).toBe(true);
    expect(windowsOffer(sized("Machines Series X", "X1", 0.02))).toBe(false);
    expect(windowsOffer(offer({ provider: "provider-a", region: "europe-west1", plan: "p1", hourly: 0.01 }))).toBe(false);
    // The product name alone does not tell it: the source of the offer sets the spec.
    const named = sized("Machines Series X Windows", "X1", 0.03);
    expect(windowsOffer({ ...named, offer: { ...named.offer, specs: named.offer.specs.filter((item) => item.name !== "os") } })).toBe(false);
  });

  it("gives the smallest sizes with enough memory, by vCPUs, then memory, then name", () => {
    const table = { Big: [4, 16], Small: [1, 1], Half: [1, 0.5], Wide: [2, 1], Tall: [1, 4], Also: [1, 4] } as const;
    expect(azureSizesFor(table, 1024, 3)).toEqual(["Small", "Also", "Tall"]);
    expect(azureSizesFor(table, 4096, 10)).toEqual(["Also", "Tall", "Big"]);
    expect(azureSizesFor(table, 1024, 0)).toEqual([]);
    expect(() => azureSizesFor(table, 1024, 1.5)).toThrow(RangeError);
  });
});

describe("the front of a placement", () => {
  // Three offers of one cost: two regions of provider-a and one region of provider-b.
  const offers = [
    offer({ provider: "provider-a", region: "europe-west1", plan: "small", hourly: 0.01 }),
    offer({ provider: "provider-a", region: "europe-west2", plan: "small", hourly: 0.01 }),
    offer({ provider: "provider-b", region: "europe-west1", plan: "small", hourly: 0.01 }),
  ];

  it("gives two copies on two providers a larger chance than two copies on one provider at the same cost", () => {
    const build = placementLayer(input(offers));
    const plan = planCopies(build, TODAY);
    const rows = distinctRows(plan.front);
    const pair = (row: (typeof rows)[number]): string =>
      Object.values(row.choice)
        .filter((value) => value !== null)
        .map((value) => value?.split("/")[0])
        .sort()
        .join("+");
    const two = rows.filter((row) => Object.values(row.choice).every((value) => value !== null));
    expect(two.length).toBeGreaterThan(0);
    // Each front row with two copies uses two providers. Two copies on provider-a cost the same and give less.
    expect(two.every((row) => pair(row) === "provider-a+provider-b")).toBe(true);
    const one = rows.find((row) => Object.values(row.choice).some((value) => value === null));
    expect(one).toBeDefined();
    expect(two[0]?.chance).toBeGreaterThan(one?.chance ?? 1);
    expect(two[0]?.cost).toBeCloseTo(14.6, 9);
  });

  it("keeps the shared provider in the chance: one provider gives less than two", () => {
    const sameProvider = planCopies(placementLayer(input(offers.slice(0, 2))), TODAY).front.find((row) => Object.values(row.choice).every((value) => value !== null));
    const twoProviders = planCopies(placementLayer(input([offers[0], offers[2]].filter((item) => item !== undefined))), TODAY).front.find((row) =>
      Object.values(row.choice).every((value) => value !== null),
    );
    expect(sameProvider?.cost).toBeCloseTo(twoProviders?.cost ?? 0, 9);
    expect(twoProviders?.chance).toBeGreaterThan(sameProvider?.chance ?? 1);
  });

  it("puts the ties of a front into one level", () => {
    // Two regions of provider-a have one price and one chance. Thus one copy in each of them ties.
    const levels = frontLevels(distinctRows(planCopies(placementLayer(input(offers)), TODAY).front));
    expect(levels.length).toBe(2);
    expect(levels[0]?.rows.length).toBe(3);
    expect(levels[1]?.rows.length).toBe(2);
    expect((levels[0]?.cost ?? 0) < (levels[1]?.cost ?? 0)).toBe(true);
    expect((levels[0]?.chance ?? 1) < (levels[1]?.chance ?? 0)).toBe(true);
  });

  it("drops each choice above the limit of cost", () => {
    const plan = planCopies(placementLayer(input(offers, { costLimit: 10 })), TODAY);
    expect(plan.front.length).toBeGreaterThan(0);
    expect(plan.front.every((row) => row.cost <= 10)).toBe(true);
    expect(plan.breaks.cost ?? 0).toBeGreaterThan(0);
  });
});

describe("the kinds of the inputs of a front", () => {
  // provider-b has a measured history for its provider and its region. provider-a has none.
  const offers = [
    offer({ provider: "provider-a", region: "europe-west1", plan: "small", hourly: 0.005 }),
    offer({ provider: "provider-b", region: "europe-west1", plan: "small", hourly: 0.01 }),
  ];
  const measured = { kind: "measured" as const, source: "a made-up history" };
  const chances: PlacementChances = {
    ...CHANCES,
    overrides: [
      { id: providerFragment("provider-b"), works: 0.9995, ...measured },
      { id: regionFragment("provider-b", "europe-west1"), works: 0.9993, ...measured },
    ],
  };

  it("gives the override of a fragment, else the input of its kind", () => {
    expect(fragmentInput(chances, providerFragment("provider-b")).kind).toBe("measured");
    expect(fragmentInput(chances, providerFragment("provider-a"))).toBe(CHANCES.provider);
    expect(fragmentInput(chances, regionFragment("provider-a", "europe-west1"))).toBe(CHANCES.region);
  });

  it("names the assumed fragments of each row", () => {
    const build = placementLayer(input(offers, { chances }));
    const rows = distinctRows(planCopies(build, TODAY).front);
    const keys = (row: (typeof rows)[number]): string => Object.values(row.choice).filter((value) => value !== null).sort().join("+");
    const onlyA = rows.find((row) => keys(row) === "provider-a/europe-west1");
    const both = rows.find((row) => keys(row) === "provider-a/europe-west1+provider-b/europe-west1");
    expect(onlyA).toBeDefined();
    expect(both).toBeDefined();
    if (onlyA === undefined || both === undefined) return;
    expect(assumedInputs(build.layer, chances, onlyA)).toEqual([providerFragment("provider-a"), regionFragment("provider-a", "europe-west1")]);
    expect(assumedInputs(build.layer, chances, both)).toEqual([providerFragment("provider-a"), regionFragment("provider-a", "europe-west1")]);
    // The mark of stack-risk is empty for each row: each fragment has a chance. Thus it does not tell the kind.
    expect(both.assumed ?? []).toEqual([]);
  });

  it("keeps only the candidates of measured inputs, with their shared fragments", () => {
    const build = placementLayer(input(offers, { chances }));
    const only = measuredBuild(build, chances);
    expect(only).toBeDefined();
    if (only === undefined) return;
    expect(only.layer.slots.every((slot) => slot.candidates.map((candidate) => candidate.key).join() === "provider-b/europe-west1")).toBe(true);
    expect((only.layer.shared ?? []).map((each) => each.id).sort()).toEqual([providerFragment("provider-b"), regionFragment("provider-b", "europe-west1")]);
    expect(checkPlacement(only.layer, only.base).filter((fault) => fault.level === "error")).toEqual([]);
    const rows = distinctRows(planCopies(only, TODAY).front);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => assumedInputs(only.layer, chances, row).length === 0)).toBe(true);
    // One copy on provider-b is on this front. Two copies on provider-a cost the same and beat it on the full front.
    const full = distinctRows(planCopies(build, TODAY).front);
    const one = (row: (typeof rows)[number]): boolean => Object.values(row.choice).filter((value) => value !== null).join() === "provider-b/europe-west1";
    expect(rows.some(one)).toBe(true);
    expect(full.some(one)).toBe(false);
  });

  it("gives no build when no candidate has measured inputs only", () => {
    expect(measuredBuild(placementLayer(input(offers)), CHANCES)).toBeUndefined();
  });
});

describe("the live copies", () => {
  // Two copies run: one at a site (a computer at a home) and one at provider-c, which has no offer in the plan lists.
  const offers = [
    offer({ provider: "provider-a", region: "europe-west1", plan: "small", hourly: 0.005 }),
    offer({ provider: "provider-b", region: "europe-west1", plan: "small", hourly: 0.01 }),
  ];
  const fixed: readonly FixedCopy[] = [
    { kind: "site", site: "home" },
    { kind: "cloud", provider: "provider-c", region: "europe-west1" },
  ];
  const measured = { kind: "measured" as const, source: "a made-up history" };
  const chances: PlacementChances = {
    ...CHANCES,
    site: { works: 0.99, kind: "assumed", source: "a test input" },
    overrides: [
      { id: providerFragment("provider-b"), works: 0.9995, ...measured },
      { id: regionFragment("provider-b", "europe-west1"), works: 0.9993, ...measured },
      { id: providerFragment("provider-c"), works: 0.9996, ...measured },
      { id: regionFragment("provider-c", "europe-west1"), works: 0.9994, ...measured },
    ],
  };

  it("puts each live copy in a fixed slot with one candidate and no cost", () => {
    const build = placementLayer(input(offers, { chances, fixed, copies: 1 }));
    expect(build.fixed).toEqual([fixedSlotId(0), fixedSlotId(1)]);
    expect(build.layer.slots.map((slot) => [slot.id, slot.optional === true, slot.candidates.length])).toEqual([
      [fixedSlotId(0), false, 1],
      [fixedSlotId(1), false, 1],
      [slotId(0), true, 2],
    ]);
    expect(build.layer.slots[1]?.candidates[0]).toMatchObject({ key: "provider-c/europe-west1", cost: 0 });
    expect((build.layer.shared ?? []).map((each) => each.id)).toContain(siteFragment("home"));
    expect(checkPlacement(build.layer, build.base).filter((fault) => fault.level === "error")).toEqual([]);
  });

  it("gives the chance of no new copy at no cost, and the gain of each next copy", () => {
    const build = placementLayer(input(offers, { chances, fixed, copies: 1 }));
    const levels = frontLevels(distinctRows(planCopies(build, TODAY).front));
    const none = levels[0];
    expect(none?.cost).toBe(0);
    // Either copy works: 1 less the chance that both fail. Each copy needs its host and each of its fragments.
    const home = 0.99 * CHANCES.host.works;
    const cloud = 0.9996 * 0.9994 * CHANCES.host.works;
    expect(none?.chance).toBeCloseTo(1 - (1 - home) * (1 - cloud), 9);
    expect(none?.rows.every((row) => row.choice[slotId(0)] === null)).toBe(true);
    // A third copy costs more and gives a higher chance.
    expect(levels.length).toBeGreaterThan(1);
    expect(levels.slice(1).every((level) => level.cost > 0 && level.chance > (none?.chance ?? 1))).toBe(true);
  });

  it("keeps the fixed slots in the build of measured inputs, and names their assumed fragments", () => {
    const build = placementLayer(input(offers, { chances, fixed, copies: 1 }));
    const only = measuredBuild(build, chances);
    expect(only?.layer.slots.map((slot) => slot.candidates.map((candidate) => candidate.key).join())).toEqual(["site/home", "provider-c/europe-west1", "provider-b/europe-west1"]);
    if (only === undefined) return;
    const rows = distinctRows(planCopies(only, TODAY).front);
    expect(rows.every((row) => assumedInputs(only.layer, chances, row).join() === siteFragment("home"))).toBe(true);
  });

  it("refuses a copy at a site with no site input, and two copies with one key", () => {
    expect(() => placementLayer(input(offers, { fixed }))).toThrow(RangeError);
    expect(() => placementLayer(input(offers, { chances, fixed: [fixed[1]!, fixed[1]!] }))).toThrow(RangeError);
    expect(() => fragmentInput(CHANCES, siteFragment("home"))).toThrow(RangeError);
  });
});

describe("the country of each copy (AL-146)", () => {
  // Three offers of one cost: provider-a and provider-b in one country, provider-c in a second country.
  const offers = [
    offer({ provider: "provider-a", region: "region-1", plan: "small", hourly: 0.01, country: "NL" }),
    offer({ provider: "provider-b", region: "region-1", plan: "small", hourly: 0.01, country: "NL" }),
    offer({ provider: "provider-c", region: "region-1", plan: "small", hourly: 0.01, country: "DE" }),
  ];
  const chances: PlacementChances = { ...CHANCES, country: { works: 0.995, kind: "assumed", source: "a test input" } };
  const sharedIds = (build: ReturnType<typeof placementLayer>): readonly string[] => (build.layer.shared ?? []).map((each) => each.id);

  it("adds no country fragment without a country input", () => {
    const build = placementLayer(input(offers));
    expect(sharedIds(build).some((id) => id.startsWith("country:"))).toBe(false);
    expect(build.unplaced).toEqual([]);
  });

  it("puts the fragment of its country in each candidate, with the country input", () => {
    const build = placementLayer(input(offers, { chances }));
    expect(sharedIds(build)).toEqual(expect.arrayContaining([countryFragment("NL"), countryFragment("DE")]));
    const uses = build.layer.slots[0]?.candidates.find((candidate) => candidate.key === "provider-c/region-1")?.uses;
    expect(uses).toContain(countryFragment("DE"));
    expect(fragmentInput(chances, countryFragment("DE"))).toBe(chances.country);
    expect(checkPlacement(build.layer, build.base).filter((fault) => fault.level === "error")).toEqual([]);
  });

  it("gives two copies in two countries a larger chance than two copies in one country at the same cost", () => {
    const rows = distinctRows(planCopies(placementLayer(input(offers, { chances })), TODAY).front);
    const two = rows.filter((row) => Object.values(row.choice).every((value) => value !== null));
    expect(two.length).toBeGreaterThan(0);
    expect(two.every((row) => Object.values(row.choice).some((value) => value?.startsWith("provider-c/") === true))).toBe(true);
  });

  it("gives a live copy at a provider the country of the offers of its region, and a site the country of its name", () => {
    const fixed: readonly FixedCopy[] = [
      { kind: "site", site: "home", country: "DE" },
      { kind: "cloud", provider: "provider-a", region: "region-1" },
    ];
    const build = placementLayer(input(offers, { chances: { ...chances, site: { works: 0.99, kind: "assumed", source: "a test input" } }, fixed, copies: 1 }));
    expect(build.layer.slots[0]?.candidates[0]?.uses).toContain(countryFragment("DE"));
    expect(build.layer.slots[1]?.candidates[0]?.uses).toContain(countryFragment("NL"));
    expect(build.unplaced).toEqual([]);
  });

  it("lists each copy and candidate with no known country", () => {
    const more = [...offers, offer({ provider: "provider-d", region: "region-2", plan: "small", hourly: 0.01 })];
    const fixed: readonly FixedCopy[] = [{ kind: "cloud", provider: "provider-e", region: "region-3" }];
    const build = placementLayer(input(more, { chances, fixed, copies: 1 }));
    expect(build.unplaced).toEqual(["provider-d/region-2", "provider-e/region-3"]);
    const uses = build.layer.slots[1]?.candidates.find((candidate) => candidate.key === "provider-d/region-2")?.uses ?? [];
    expect(uses.some((id) => id.startsWith("country:"))).toBe(false);
  });

  it("refuses a country that is not two capital letters, and a country fragment with no input", () => {
    const bad: readonly FixedCopy[] = [{ kind: "cloud", provider: "provider-a", region: "region-1", country: "nl" }];
    expect(() => placementLayer(input(offers, { chances, fixed: bad }))).toThrow(RangeError);
    expect(() => fragmentInput(CHANCES, countryFragment("NL"))).toThrow(RangeError);
  });
});

describe("the metro of each copy (AL-201)", () => {
  // Made-up points. provider-a and provider-b are about 15 km apart, provider-c is far from both.
  const near = { lat: 10, lon: 10 };
  const offers = [
    offer({ provider: "provider-a", region: "region-1", plan: "small", hourly: 0.01, point: near }),
    offer({ provider: "provider-b", region: "region-1", plan: "small", hourly: 0.01, point: { lat: 10.1, lon: 10.1 } }),
    offer({ provider: "provider-c", region: "region-1", plan: "small", hourly: 0.01, point: { lat: 30, lon: 40 } }),
  ];
  const chances: PlacementChances = { ...CHANCES, metro: { works: 0.995, kind: "assumed", source: "a test input" } };
  const sharedIds = (build: ReturnType<typeof placementLayer>): readonly string[] => (build.layer.shared ?? []).map((each) => each.id);
  const usesOf = (build: ReturnType<typeof placementLayer>, slot: number, key: string): readonly string[] =>
    build.layer.slots[slot]?.candidates.find((candidate) => candidate.key === key)?.uses ?? [];

  it("adds no metro fragment without a metro input", () => {
    const build = placementLayer(input(offers));
    expect(sharedIds(build).some((id) => id.startsWith("metro:"))).toBe(false);
    expect(build.unpointed).toEqual([]);
  });

  it("puts two near regions in one metro, and a far region in its own metro", () => {
    const build = placementLayer(input(offers, { chances }));
    const one = metroFragment("provider-a/region-1");
    expect(sharedIds(build).filter((id) => id.startsWith("metro:")).sort()).toEqual([one, metroFragment("provider-c/region-1")]);
    expect(usesOf(build, 0, "provider-a/region-1")).toContain(one);
    expect(usesOf(build, 0, "provider-b/region-1")).toContain(one);
    expect(usesOf(build, 0, "provider-c/region-1")).toContain(metroFragment("provider-c/region-1"));
    expect(fragmentInput(chances, one)).toBe(chances.metro);
    expect(checkPlacement(build.layer, build.base).filter((fault) => fault.level === "error")).toEqual([]);
  });

  it("splits the two near regions with a step shorter than their distance", () => {
    const build = placementLayer(input(offers, { chances, metroKm: 5 }));
    expect(sharedIds(build).filter((id) => id.startsWith("metro:"))).toHaveLength(3);
    expect(DEFAULT_METRO_KM).toBe(100);
  });

  it("gives two copies in two metros a larger chance than two copies in one metro at the same cost", () => {
    const rows = distinctRows(planCopies(placementLayer(input(offers, { chances })), TODAY).front);
    const two = rows.filter((row) => Object.values(row.choice).every((value) => value !== null));
    expect(two.length).toBeGreaterThan(0);
    expect(two.every((row) => Object.values(row.choice).some((value) => value?.startsWith("provider-c/") === true))).toBe(true);
  });

  it("gives a site its point from the points input, and the metro of a near region", () => {
    const fixed: readonly FixedCopy[] = [{ kind: "site", site: "home" }];
    const site = { works: 0.99, kind: "assumed" as const, source: "a test input" };
    const build = placementLayer(input(offers, { chances: { ...chances, site }, fixed, copies: 1, points: { "site/home": { lat: 10.05, lon: 10.05 } } }));
    // The site is near provider-a and provider-b, so the three share one metro. Its id is the first sorted key.
    const metro = metroFragment("provider-a/region-1");
    expect(build.layer.slots[0]?.candidates[0]?.uses).toContain(metro);
    expect(usesOf(build, 1, "provider-a/region-1")).toContain(metro);
    expect(usesOf(build, 1, "provider-b/region-1")).toContain(metro);
    expect(build.unpointed).toEqual([]);
  });

  it("puts a next copy in the metro of a live copy behind the same copy in another metro", () => {
    const fixed: readonly FixedCopy[] = [{ kind: "site", site: "home" }];
    const site = { works: 0.99, kind: "assumed" as const, source: "a test input" };
    const chanceOf = (metro: boolean, provider: string): number => {
      const place = provider === "provider-b" ? { lat: 10.1, lon: 10.1 } : { lat: 30, lon: 40 };
      const only = [offer({ provider, region: "region-1", plan: "small", hourly: 0.01, point: place })];
      const plan = placementLayer(input(only, { chances: { ...(metro ? chances : CHANCES), site }, fixed, copies: 1, points: { "site/home": near } }));
      const row = planCopies(plan, TODAY).front.find((each) => Object.values(each.choice).some((value) => value?.startsWith(`${provider}/`) === true));
      if (row === undefined) throw new Error(`The front has no row of ${provider}.`);
      return row.chance;
    };
    expect(chanceOf(true, "provider-c")).toBeGreaterThan(chanceOf(true, "provider-b"));
    // With no metro input, the two places are equal. Thus the metro is the cause of the order.
    expect(chanceOf(false, "provider-c")).toBeCloseTo(chanceOf(false, "provider-b"), 12);
  });

  it("lets a point of the points input replace the point of the offers", () => {
    const build = placementLayer(input(offers, { chances, points: { "provider-c/region-1": near } }));
    expect(usesOf(build, 0, "provider-c/region-1")).toContain(metroFragment("provider-a/region-1"));
  });

  it("lists each copy and candidate with no point, and gives them no metro fragment", () => {
    const more = [...offers, offer({ provider: "provider-d", region: "region-2", plan: "small", hourly: 0.01 })];
    const fixed: readonly FixedCopy[] = [{ kind: "site", site: "home" }];
    const site = { works: 0.99, kind: "assumed" as const, source: "a test input" };
    const build = placementLayer(input(more, { chances: { ...chances, site }, fixed, copies: 1 }));
    expect(build.unpointed).toEqual(["provider-d/region-2", "site/home"]);
    expect(usesOf(build, 1, "provider-d/region-2").some((id) => id.startsWith("metro:"))).toBe(false);
    expect((build.layer.slots[0]?.candidates[0]?.uses ?? []).some((id) => id.startsWith("metro:"))).toBe(false);
  });

  it("refuses a bad step, and a metro fragment with no input", () => {
    expect(() => placementLayer(input(offers, { chances, metroKm: -1 }))).toThrow(RangeError);
    expect(() => placementLayer(input(offers, { chances, metroKm: Number.NaN }))).toThrow(RangeError);
    expect(() => fragmentInput(CHANCES, metroFragment("provider-a/region-1"))).toThrow(RangeError);
  });

  it("reads a points file, and refuses a bad point", () => {
    expect(readPoints({ home: { lat: 1.5, lon: -2.5 } })).toEqual({ home: { lat: 1.5, lon: -2.5 } });
    expect(readPoints({})).toEqual({});
    for (const bad of [[], { home: { lat: 91, lon: 0 } }, { home: { lat: 0, lon: 181 } }, { home: { lat: 0 } }, { home: { lat: 0, lon: 0, name: "x" } }, { home: { lat: "0", lon: 0 } }]) {
      expect(typeof readPoints(bad)).toBe("string");
    }
  });
});

describe("the common cause of the live copies (AL-147)", () => {
  const offers = [
    offer({ provider: "provider-a", region: "europe-west1", plan: "small", hourly: 0.005 }),
    offer({ provider: "provider-b", region: "europe-west1", plan: "small", hourly: 0.01 }),
  ];
  const fixed: readonly FixedCopy[] = [
    { kind: "site", site: "home" },
    { kind: "cloud", provider: "provider-c", region: "europe-west1" },
  ];
  const measured = { kind: "measured" as const, source: "made-up heartbeat flips" };
  // Two independent copies of 0.95 and 0.97 give 0.9985. The measure gives 0.985: the copies fail together more often.
  const chances: PlacementChances = {
    ...CHANCES,
    site: { works: 0.99, kind: "assumed", source: "a test input" },
    overrides: [
      { id: providerFragment("provider-c"), works: 0.9996, ...measured },
      { id: regionFragment("provider-c", "europe-west1"), works: 0.9994, ...measured },
    ],
    joint: { works: [{ works: 0.95, ...measured }, { works: 0.97, ...measured }], anyWorks: { works: 0.985, ...measured } },
  };

  it("gives the measured chance of the live copies to the front of no new copy", () => {
    const build = placementLayer(input(offers, { chances, fixed, copies: 1 }));
    const none = frontLevels(distinctRows(planCopies(build, TODAY).front))[0];
    expect(none?.cost).toBe(0);
    expect(none?.chance).toBeCloseTo(0.985, 9);
    expect(checkPlacement(build.layer, build.base).filter((fault) => fault.level === "error")).toEqual([]);
  });

  it("limits the gain of each new copy by the common cause", () => {
    const build = placementLayer(input(offers, { chances, fixed, copies: 2 }));
    const common = jointFit(chances)?.common.works ?? 0;
    expect(common).toBeCloseTo(0.9855615, 6);
    const levels = frontLevels(distinctRows(planCopies(build, TODAY).front));
    expect(levels.length).toBeGreaterThan(1);
    expect(levels.every((level) => level.chance < common)).toBe(true);
    // With no joint measure, the copies are independent, and a new copy gives more than the common cause allows.
    const free = frontLevels(distinctRows(planCopies(placementLayer(input(offers, { chances: { ...chances, joint: undefined }, fixed, copies: 2 })), TODAY).front));
    expect(Math.max(...free.map((level) => level.chance))).toBeGreaterThan(common);
  });

  it("puts the common fragment in each candidate, with a measured input", () => {
    const build = placementLayer(input(offers, { chances, fixed, copies: 1 }));
    expect(build.layer.slots.every((slot) => slot.candidates.every((candidate) => candidate.uses?.includes(COMMON_FRAGMENT) === true))).toBe(true);
    expect(fragmentInput(chances, COMMON_FRAGMENT).kind).toBe("measured");
    expect(() => fragmentInput(CHANCES, COMMON_FRAGMENT)).toThrow(RangeError);
  });

  it("reads a joint measure, and refuses a measure with no input for each fixed copy", () => {
    const value = { works: [{ works: 0.95, ...measured }, { works: 0.97, ...measured }], anyWorks: { works: 0.985, ...measured } };
    expect(readJoint(value)).toEqual(chances.joint);
    expect(readJoint({ works: [] })).toMatch(/no list works/u);
    expect(readJoint({ ...value, anyWorks: { works: 2, ...measured } })).toMatch(/anyWorks/u);
    expect(readJoint({ ...value, works: [{ works: 0.9, kind: "guess", source: "x" }] })).toMatch(/Each input/u);
    expect(() => placementLayer(input(offers, { chances, fixed: [fixed[0]!], copies: 1 }))).toThrow(RangeError);
  });
});

describe("the shared causes of the copies (AL-198)", () => {
  // Two live copies at two providers with no offer, and one offer for a new copy. Each name is made up.
  const offers = [offer({ provider: "provider-a", region: "region-1", plan: "small", hourly: 0.01 })];
  const registrar = (id: string): SharedCause => ({ kind: "registrar", id });
  const live = (first: string, second: string): readonly FixedCopy[] => [
    { kind: "cloud", provider: "provider-c", region: "region-1", causes: [registrar(first)] },
    { kind: "cloud", provider: "provider-d", region: "region-1", causes: [registrar(second)] },
  ];
  const chances: PlacementChances = { ...CHANCES, causes: { registrar: { works: 0.99, kind: "assumed", source: "a test input" } } };
  const copy = CHANCES.provider.works * CHANCES.region.works * CHANCES.host.works;
  const noNewCopy = (build: ReturnType<typeof placementLayer>): number => frontLevels(distinctRows(planCopies(build, TODAY).front))[0]?.chance ?? Number.NaN;

  it("puts the fragment of each cause in the copies that name it, with the input of its kind", () => {
    const build = placementLayer(input(offers, { chances, fixed: live("registrar-a", "registrar-a"), copies: 1, causes: [registrar("registrar-a")] }));
    const fragment = causeFragment(registrar("registrar-a"));
    expect(fragment).toBe("cause:registrar/registrar-a");
    expect((build.layer.shared ?? []).filter((each) => each.id === fragment)).toHaveLength(1);
    expect(build.layer.slots.every((slot) => slot.candidates.every((candidate) => candidate.uses?.includes(fragment) === true))).toBe(true);
    expect(fragmentInput(chances, fragment)).toBe(chances.causes?.["registrar"]);
    expect(checkPlacement(build.layer, build.base).filter((fault) => fault.level === "error")).toEqual([]);
  });

  it("shows a shared registrar in the chance: one registrar gives less than two", () => {
    const one = noNewCopy(placementLayer(input(offers, { chances, fixed: live("registrar-a", "registrar-a"), copies: 1 })));
    const two = noNewCopy(placementLayer(input(offers, { chances, fixed: live("registrar-a", "registrar-b"), copies: 1 })));
    expect(one).toBeCloseTo(0.99 * (1 - (1 - copy) ** 2), 9);
    expect(two).toBeCloseTo(1 - (1 - 0.99 * copy) ** 2, 9);
    expect(one).toBeLessThan(two);
  });

  it("limits the gain of each new copy by a cause that all copies share", () => {
    const build = placementLayer(input(offers, { chances, fixed: live("registrar-a", "registrar-a"), copies: 1, causes: [registrar("registrar-a")] }));
    const levels = frontLevels(distinctRows(planCopies(build, TODAY).front));
    expect(levels.length).toBeGreaterThan(1);
    expect(levels.every((level) => level.chance <= 0.99 + 1e-12)).toBe(true);
  });

  it("gives the override of one cause, and names an assumed cause of a row", () => {
    const fragment = causeFragment(registrar("registrar-b"));
    const measured: PlacementChances = { ...chances, overrides: [{ id: fragment, works: 0.9999, kind: "measured", source: "a made-up history" }] };
    expect(fragmentInput(measured, fragment).works).toBe(0.9999);
    const build = placementLayer(input(offers, { chances, fixed: live("registrar-a", "registrar-a"), copies: 1 }));
    const row = distinctRows(planCopies(build, TODAY).front)[0];
    expect(row === undefined ? [] : assumedInputs(build.layer, chances, row)).toContain(causeFragment(registrar("registrar-a")));
  });

  it("refuses a cause with no input, a bad kind and a cause two times in one copy", () => {
    expect(() => placementLayer(input(offers, { fixed: live("registrar-a", "registrar-b"), copies: 1 }))).toThrow(RangeError);
    expect(() => placementLayer(input(offers, { chances, causes: [{ kind: "Registrar", id: "registrar-a" }] }))).toThrow(RangeError);
    expect(() => placementLayer(input(offers, { chances, causes: [registrar("registrar-a"), registrar("registrar-a")] }))).toThrow(RangeError);
    expect(() => fragmentInput(chances, "cause:constructor/registrar-a")).toThrow(RangeError);
    expect(() => fragmentInput(chances, "cause:registrar")).toThrow(RangeError);
  });

  it("reads a causes file, and gives a problem for a bad field", () => {
    const file = {
      fixed: { "provider-c/region-1": [{ kind: "dns", id: "dns-a" }], home: [{ kind: "power", id: "feed-a" }] },
      new: [{ kind: "registrar", id: "registrar-a" }],
      chances: { dns: { works: 0.999, kind: "assumed", source: "a test input" } },
      overrides: [{ id: "cause:dns/dns-a", works: 0.9995, kind: "measured", source: "a made-up history" }],
    };
    const read = readCauses(file);
    expect(typeof read).toBe("object");
    if (typeof read === "string") return;
    expect(read.fresh).toEqual([registrar("registrar-a")]);
    expect(read.fixed["home"]).toEqual([{ kind: "power", id: "feed-a" }]);
    expect(read.overrides[0]?.id).toBe("cause:dns/dns-a");
    expect(readCauses({})).toEqual({ fixed: {}, fresh: [], chances: {}, overrides: [] });
    expect(typeof readCauses([])).toBe("string");
    expect(typeof readCauses({ new: [{ kind: "dns" }] })).toBe("string");
    expect(typeof readCauses({ chances: { dns: { works: 2, kind: "assumed", source: "x" } } })).toBe("string");
    expect(typeof readCauses({ overrides: [{ id: "provider:provider-a", works: 0.9, kind: "assumed", source: "x" }] })).toBe("string");
  });

  it("gives the causes of a file to the live copies by name, and refuses a name that is not live", () => {
    const fixed: readonly FixedCopy[] = [
      { kind: "site", site: "home" },
      { kind: "cloud", provider: "provider-c", region: "region-1" },
    ];
    expect(fixed.map(fixedName)).toEqual(["home", "provider-c/region-1"]);
    const file = { fixed: { home: [{ kind: "power", id: "feed-a" }] }, fresh: [], chances: {}, overrides: [] };
    const placed = withCauses(fixed, file);
    expect(typeof placed).toBe("object");
    if (typeof placed !== "string") expect(placed.map((each) => each.causes ?? [])).toEqual([[{ kind: "power", id: "feed-a" }], []]);
    expect(typeof withCauses(fixed, { ...file, fixed: { other: [] } })).toBe("string");
  });
});

describe("the needs that all copies share", () => {
  // A made-up chain: the function needs a push path or a call path, and some copy. Each path needs one service.
  const base: PlacementBase = {
    stack: {
      schema: "stack/1",
      parts: [
        { id: "notify", kind: "function", needs: [{ any: ["push-path", "call-path"] }, { any: ["copy-x", "copy-y"] }] },
        { id: "push-path", kind: "path", needs: ["push-api"] },
        { id: "call-path", kind: "path", needs: ["call-api", "carrier"] },
        { id: "push-api", kind: "provider" },
        { id: "call-api", kind: "provider" },
        { id: "carrier", kind: "provider" },
        { id: "copy-x", kind: "copy", needs: ["power-x"] },
        { id: "power-x", kind: "power" },
        { id: "copy-y", kind: "copy" },
      ],
      layers: { "risk/1": { schema: "risk/1", goals: [{ part: "notify", survives: 1 }] } },
    },
    part: "notify",
    copies: ["copy-x", "copy-y"],
    chances: [
      { part: "push-api", works: 0.999, kind: "measured", source: "a made-up history" },
      { part: "call-api", works: 0.99, kind: "assumed", source: "a test input" },
    ],
  };
  const offers = [offer({ provider: "provider-a", region: "europe-west1", plan: "small", hourly: 0.005 })];
  const fixed: readonly FixedCopy[] = [{ kind: "cloud", provider: "provider-c", region: "europe-west1" }];
  const chances: PlacementChances = { ...CHANCES, overrides: [{ id: providerFragment("provider-c"), works: 0.9996, kind: "measured", source: "a made-up history" }] };

  it("replaces the copies of the function with some slot, and keeps the goals of the stack", () => {
    const build = placementLayer(input(offers, { chances, fixed, copies: 1, base }));
    expect(build.layer.part).toBe("notify");
    const notify = build.base.parts.find((part) => part.id === "notify");
    expect(notify?.needs).toEqual([{ any: ["push-path", "call-path"] }, { any: [fixedSlotId(0), slotId(0)] }]);
    expect(checkPlacement(build.layer, build.base).filter((fault) => fault.level === "error")).toEqual([]);
  });

  it("multiplies the chance of each row by the chance of the shared needs", () => {
    const build = placementLayer(input(offers, { chances, fixed, copies: 1, base }));
    const levels = frontLevels(distinctRows(planCopies(build, TODAY).front));
    const plain = frontLevels(distinctRows(planCopies(placementLayer(input(offers, { chances, fixed, copies: 1 })), TODAY).front));
    // The carrier has no input: it works at each time. The paths: 1 less the chance that both fail.
    const shared = 1 - (1 - 0.999) * (1 - 0.99);
    expect(levels.map((level) => level.cost)).toEqual(plain.map((level) => level.cost));
    levels.forEach((level, index) => expect(level.chance).toBeCloseTo((plain[index]?.chance ?? 0) * shared, 12));
    // No count of copies gets past the chance of the shared needs.
    expect(levels.every((level) => level.chance < shared)).toBe(true);
  });

  it("names the assumed and the missing inputs past the copies", () => {
    expect(baseAssumed(base)).toEqual({ assumed: ["call-api"], layered: [], derived: ["call-path", "push-path"], missing: ["carrier"] });
  });

  it("does not call a part missing when the risk layer of the stack gives its chance", () => {
    const layers = { "risk/1": { schema: "risk/1", goals: [], chances: [{ part: "carrier", works: 0.95, source: "a made-up record" }] } };
    const layered: PlacementBase = { ...base, stack: { ...base.stack, layers } };
    expect(baseAssumed(layered)).toEqual({ assumed: ["call-api"], layered: ["carrier"], derived: ["call-path", "push-path"], missing: [] });
  });

  it("names each shared part with no measured input in the output, and finds a part that a line leaves out (AL-147)", () => {
    const lines = baseInputLines(base);
    expect(lines).toEqual([
      "Shared needs with an assumed input: call-api.",
      "Shared needs with the chance of the risk layer of the stack: none.",
      "Shared needs with no input, thus the chance of their own needs: call-path, push-path.",
      "Shared needs with no input, thus a chance of 1: carrier.",
    ]);
    expect(unnamedInputs(base, lines)).toEqual([]);
    // A part with a value needs no name. A part with no value does.
    expect(unnamedInputs(base, lines.slice(1))).toEqual([]);
    expect(unnamedInputs(base, lines.slice(0, 3))).toEqual(["carrier"]);
    expect(unnamedInputs(base, [])).toEqual(["call-path", "carrier", "push-path"]);
    // A name inside a longer name is not the name.
    expect(unnamedInputs(base, [...lines.slice(0, 3), "Shared needs with no input, thus a chance of 1: carrier-two."])).toEqual(["carrier"]);
  });

  it("reads a base from JSON, and gives a problem for a bad field", () => {
    const json: unknown = JSON.parse(JSON.stringify(base));
    expect(readBase(json)).toEqual(base);
    expect(readBase({ ...base, part: 1 })).toBe("The base has no text part.");
    expect(readBase({ ...base, copies: [1] })).toBe("The copies of the base are not a list of texts.");
    expect(readBase({ ...base, chances: [{ part: "push-api", works: 0.9, kind: "guess", source: "x" }] })).toContain("Each chance of the base");
    expect(readBase({ ...base, stack: { parts: [] } })).toContain("The stack of the base has faults");
    expect(readBase([])).toBe("The base is not an object.");
  });

  it("reads the status page of a chance, with the read api as the default, and gives a problem for a bad status", () => {
    const chance = { part: "push-api", works: 0.999, kind: "assumed", source: "a test input" };
    const read = (status: unknown) => readBase({ ...base, chances: [{ ...chance, status }] });
    const plain = read({ host: "status.service-a.test" });
    expect(typeof plain !== "string" && plain.chances?.[0]?.status).toEqual({ host: "status.service-a.test", read: "api", components: [] });
    const file = read({ host: "status.service-a.test", read: "history", components: ["Component one"] });
    expect(typeof file !== "string" && file.chances?.[0]?.status).toEqual({ host: "status.service-a.test", read: "history", components: ["Component one"] });
    expect(read({ host: "https://status.service-a.test/" })).toContain("The status of the chance of push-api");
    expect(read({ host: "status.service-a.test", read: "rss" })).toContain("The status of the chance of push-api");
    expect(read({ host: "status.service-a.test", components: "Component one" })).toContain("The status of the chance of push-api");
    expect(read("status.service-a.test")).toContain("The status of the chance of push-api");
  });

  it("reads the channel id of a chance, and gives a problem for a channel that is not a text (AL-147)", () => {
    const chance = { part: "push-api", works: 0.999, kind: "assumed", source: "a test input" };
    const read = (channel: unknown) => readBase({ ...base, chances: [{ ...chance, channel }] });
    const named = read("push");
    expect(typeof named !== "string" && named.chances?.[0]?.channel).toBe("push");
    expect(read(7)).toBe("The channel of the chance of push-api is not a text.");
    expect(read("")).toBe("The channel of the chance of push-api is not a text.");
  });

  it("refuses an unknown part, two inputs of one part, and an id of a slot in the stack", () => {
    expect(() => placementLayer(input(offers, { base: { ...base, part: "other" } }))).toThrow(RangeError);
    expect(() => placementLayer(input(offers, { base: { ...base, copies: ["copy-z"] } }))).toThrow(RangeError);
    const twice = [...(base.chances ?? []), { part: "push-api", works: 0.9, kind: "assumed" as const, source: "a test input" }];
    expect(() => placementLayer(input(offers, { base: { ...base, chances: twice } }))).toThrow(RangeError);
    const clash: PlacementBase = { ...base, stack: { ...base.stack, parts: [...base.stack.parts, { id: slotId(0), kind: "host" }] } };
    expect(() => placementLayer(input(offers, { base: clash }))).toThrow(RangeError);
  });
});

describe("the limit of cost from the configuration", () => {
  const config = { spend: [{ provider: "provider:example", monthlyUsd: 12, floor: 1, timeZone: "UTC" }] };

  it("reads the monthly cap of the named spend entry", () => {
    expect(spendLimitOf(config, "provider:example")).toBe(12);
  });

  it("gives no limit for a missing entry or a bad value", () => {
    expect(spendLimitOf(config, "provider:other")).toBeUndefined();
    expect(spendLimitOf({ spend: [{ provider: "provider:example", monthlyUsd: -1 }] }, "provider:example")).toBeUndefined();
    expect(spendLimitOf({}, "provider:example")).toBeUndefined();
  });
});
