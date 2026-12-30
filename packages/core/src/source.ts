/**
 * This module makes the procedures of a source from its parts. A source package gives its descriptor, its fetch and its
 * map function, and `createSource` puts them in the source contract. The map functions share the other functions.
 * `guardMap` makes a map function total, and `mapOfProvider` gives the map function of each provider. `withValues`
 * removes the empty parameters.
 *
 * The module names no source and no kind. A gate of the repository refuses a copy of these functions in a source package.
 */

import { errorMessage } from "@mark1russell7/text";
import type { CanaryResult, MapResult, Observation, SourceDescriptor, SourceProcedures } from "./contracts.ts";

/** A function that maps one observation to its reports and its problems. */
export type ObservationMap = (observation: Observation) => MapResult;

/** The parts of a source: the input of `createSource`. */
export interface SourceParts {
  /** The descriptor of the source. The procedure `describe` gives this object. */
  readonly descriptor: SourceDescriptor;
  /** The fetch of the source. It gets the signal of the caller, thus it stops at its limit, also in the wait of the pace. */
  readonly fetch: SourceProcedures["fetch"];
  /** The map function of the source. `createSource` puts it in `guardMap`. */
  readonly map: ObservationMap;
  /** The check of the canary, for a source that has one. It gets the observations of a fetch. */
  readonly check?: (observations: readonly Observation[]) => CanaryResult | undefined;
  /** The lookup of the region codes of a position, for a source that has one. */
  readonly locate?: NonNullable<SourceProcedures["locate"]>;
  /** The end of the resources of the source, for a source that keeps some, for example a session. */
  readonly close?: NonNullable<SourceProcedures["close"]>;
}

/**
 * This function makes the procedures of a source from its parts. A source with no canary has no `check`, a source with no
 * lookup has no `locate`, and a source with no resources has no `close`. The map does not throw, also when the map
 * function of the source throws.
 */
export function createSource(parts: SourceParts): SourceProcedures {
  const { descriptor, fetch, check, locate, close } = parts;
  const map = guardMap(parts.map);
  return {
    describe: () => descriptor,
    fetch: (input, signal) => fetch(input, signal),
    map: ({ observation }) => map(observation),
    ...(check === undefined ? {} : { check: ({ observations }) => check(observations) }),
    ...(locate === undefined ? {} : { locate: (input) => locate(input) }),
    ...(close === undefined ? {} : { close: () => close() }),
  };
}

/**
 * This function makes a map function total. The function that it gives does not throw: an error of `map` gives no report
 * and one fatal problem with the text of the error. The arguments stay the same.
 */
export function guardMap<Args extends readonly unknown[]>(map: (...args: Args) => MapResult): (...args: Args) => MapResult {
  return (...args) => {
    try {
      return map(...args);
    } catch (error) {
      return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
    }
  };
}

/**
 * This function gives the map functions of a source package with some providers. The function that it gives takes a
 * provider, and gives the map function of that provider. Each map function has the guard `guardMap`.
 */
export function mapOfProvider<Provider>(map: (provider: Provider, observation: Observation) => MapResult): (provider: Provider) => ObservationMap {
  const guarded = guardMap(map);
  return (provider) => (observation) => guarded(provider, observation);
}

/** This function removes each parameter with no value. A report then has no parameter for a field that is not in the message. */
export function withValues(parameters: Readonly<Record<string, readonly string[]>>): Readonly<Record<string, readonly string[]>> {
  return Object.fromEntries(Object.entries(parameters).filter(([, values]) => values.length > 0));
}
