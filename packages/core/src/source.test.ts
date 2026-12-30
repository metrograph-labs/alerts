import { describe, expect, expectTypeOf, it, vi } from "vitest";
import type { CanaryResult, FetchOutcome, MapResult, Observation, ObservationId, SourceDescriptor, SourceId, SourceProcedures } from "./contracts.ts";
import { createSource, guardMap, mapOfProvider, type ObservationMap, withValues } from "./source.ts";

const SOURCE = "demo" as SourceId;
const observation: Observation = { id: "o" as ObservationId, source: SOURCE, fetched: 0, contentType: "text/plain", body: "body", transport: { latency: 0 } };
const descriptor = { id: SOURCE } as SourceDescriptor;
const mapped: MapResult = { reports: [], problems: [{ path: "a", message: "b", fatal: false }] };
const outcome: FetchOutcome = { ok: true, observations: [observation], complete: true };
const required = { descriptor, fetch: () => Promise.resolve(outcome), map: () => mapped };

describe("createSource", () => {
  it("gives describe, fetch and map from the parts, and no optional procedure", () => {
    const source = createSource(required);
    expect(Object.keys(source)).toEqual(["describe", "fetch", "map"]);
    expect(source.describe()).toBe(descriptor);
    expect(source.map({ observation })).toBe(mapped);
  });

  it("gives the input and the signal of the caller to the fetch, and its outcome to the caller", async () => {
    const fetch = vi.fn<SourceProcedures["fetch"]>(() => Promise.resolve(outcome));
    const input = { watch: { places: [] }, cursor: { value: "c" } } as unknown as Parameters<SourceProcedures["fetch"]>[0];
    const { signal } = new AbortController();
    expect(await createSource({ ...required, fetch }).fetch(input, signal)).toBe(outcome);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(input, signal);
  });

  it("gives each optional procedure whose part is present", async () => {
    const canary: CanaryResult = { pass: true, reason: "one alert" };
    const check = vi.fn(() => canary);
    const close = vi.fn(() => Promise.resolve());
    const locate = vi.fn<NonNullable<SourceProcedures["locate"]>>(() => Promise.resolve({ ok: true, codes: [] }));
    const source = createSource({ ...required, check, locate, close });
    expect(Object.keys(source)).toEqual(["describe", "fetch", "map", "check", "locate", "close"]);
    expect(source.check?.({ observations: [observation] })).toBe(canary);
    expect(check).toHaveBeenCalledExactlyOnceWith([observation]);
    const at = [2, 1] as const;
    expect(await source.locate?.({ at })).toEqual({ ok: true, codes: [] });
    expect(locate).toHaveBeenCalledExactlyOnceWith({ at });
    await source.close?.();
    expect(close).toHaveBeenCalledOnce();
  });

  it("puts the guard on the map: a map function that throws gives a fatal problem", () => {
    const source = createSource({
      ...required,
      map: () => {
        throw new TypeError("no field");
      },
    });
    expect(source.map({ observation })).toEqual({ reports: [], problems: [{ path: "", message: "the map function failed: no field", fatal: true }] });
  });

  it("gives only the observation to the map function, thus the default of its next parameter stays", () => {
    const map = vi.fn((_observation: Observation, _languages: readonly string[] = ["en"]) => mapped);
    createSource({ ...required, map }).map({ observation });
    expect(map).toHaveBeenCalledExactlyOnceWith(observation);
  });
});

describe("guardMap", () => {
  it("gives the result of the map function, and keeps the arguments and their types", () => {
    const map = guardMap((_first: Observation, second: number = 3): MapResult => ({ reports: [], problems: [{ path: String(second), message: "", fatal: false }] }));
    expectTypeOf(map).parameters.toEqualTypeOf<[Observation, (number | undefined)?]>();
    expect(map(observation).problems[0]?.path).toBe("3");
    expect(map(observation, 4).problems[0]?.path).toBe("4");
  });

  it.each([
    [new RangeError("too far"), "too far"],
    ["a text", "a text"],
    [undefined, "undefined"],
  ])("gives one fatal problem and no report for the thrown value %s", (thrown, text) => {
    const map = guardMap((): MapResult => {
      throw thrown;
    });
    expect(map()).toEqual({ reports: [], problems: [{ path: "", message: `the map function failed: ${text}`, fatal: true }] });
  });
});

describe("mapOfProvider", () => {
  it("gives a guarded map function for each provider", () => {
    const mapOf: (provider: { readonly id: string }) => ObservationMap = mapOfProvider((provider, { body }) => {
      if (body === "") throw new Error(`no body of ${provider.id}`);
      return { reports: [], problems: [{ path: provider.id, message: body, fatal: false }] };
    });
    const [a, b] = [mapOf({ id: "a" }), mapOf({ id: "b" })];
    expect(a(observation).problems).toEqual([{ path: "a", message: "body", fatal: false }]);
    expect(b(observation).problems[0]?.path).toBe("b");
    expect(b({ ...observation, body: "" }).problems).toEqual([{ path: "", message: "the map function failed: no body of b", fatal: true }]);
  });
});

describe("withValues", () => {
  it("removes each parameter with no value, and keeps the others in their order", () => {
    expect(Object.entries(withValues({ b: ["1"], none: [], a: ["", "2"] }))).toEqual([
      ["b", ["1"]],
      ["a", ["", "2"]],
    ]);
    expect(withValues({})).toEqual({});
  });
});
