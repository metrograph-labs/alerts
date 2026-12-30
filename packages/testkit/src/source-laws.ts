/**
 * This module holds the laws of a source: what the runtime needs of `describe`, `map` and `check`. The laws know nothing of
 * the source. `createSource` of the core keeps the laws of the guard for each source. Thus the test applies the laws to that
 * factory and to real sources. The laws make no request, because they do not use `fetch`.
 */
import { isDeepStrictEqual } from "node:util";
import type { MapResult, Observation, SourceProcedures } from "@mark1russell7/alerts";
import { errorMessage } from "@mark1russell7/text";

/** The laws of a source, each with its rule. */
export const SOURCE_LAWS = {
  "describe-constant": "Two calls of describe give the same descriptor.",
  "map-total": "The map does not throw, whatever the body of the observation is.",
  "map-repeats": "Two calls of the map with one observation give the same result.",
  "map-keeps-input": "The map does not change its observation.",
  "report-names-source": "Each report has the id of the source and the id of its observation.",
  "check-total": "The check does not throw for an empty list and for the list of the observations.",
} as const;

/** The name of a law of a source. */
export type SourceLaw = keyof typeof SOURCE_LAWS;

/** A law that a source broke, with the cause. */
export interface BrokenSourceLaw {
  readonly law: SourceLaw;
  readonly detail: string;
}

/**
 * This function gives each law that a source breaks for some observations, one time for each law. An empty list tells that
 * the source keeps the laws. The map gets a copy of each observation, thus a map that writes in its input changes no other law.
 */
export function brokenSourceLaws(source: SourceProcedures, observations: readonly Observation[]): readonly BrokenSourceLaw[] {
  const broken = new Map<SourceLaw, string>();
  const note = (law: SourceLaw, detail: string): void => void (broken.has(law) || broken.set(law, detail));

  const descriptor = source.describe();
  if (!isDeepStrictEqual(descriptor, source.describe())) note("describe-constant", "The second call gave another descriptor.");

  for (const observation of observations) {
    const given = structuredClone(observation);
    const mapped = (): MapResult | undefined => {
      try {
        return source.map({ observation: given });
      } catch (error) {
        note("map-total", `${observation.id}: ${errorMessage(error)}`);
        return undefined;
      }
    };
    const first = mapped();
    const second = mapped();
    if (!isDeepStrictEqual(given, observation)) note("map-keeps-input", observation.id);
    if (!isDeepStrictEqual(first, second)) note("map-repeats", observation.id);
    for (const report of first?.reports ?? []) {
      if (report.source !== descriptor.id || report.observation !== observation.id) note("report-names-source", `${observation.id}: ${report.id}`);
    }
  }

  for (const list of [[], observations]) {
    try {
      source.check?.({ observations: list });
    } catch (error) {
      note("check-total", `${list.length} observations: ${errorMessage(error)}`);
    }
  }
  return [...broken].map(([law, detail]) => ({ law, detail }));
}
