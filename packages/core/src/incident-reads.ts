/**
 * This module holds the rule of a reader that keeps the incidents of the reads of a route by their anchors (AL-293). The
 * history reader and the feed reader use it. The module is a pure calculation with no clock and no request.
 */
import { compareCodeUnits } from "@mark1russell7/text/order";
import type { Instant, RegionCode, ReportId } from "./contracts.ts";
import type { HistoryRegion } from "./history.ts";
import { compareRegionCodes, regionCodeKey } from "./map.ts";

/** The part of an incident of a read that the rule reads: its anchor, its reports and the codes of its changes. */
export interface ReadIncident {
  readonly anchor: ReportId;
  readonly reports: readonly ReportId[];
  readonly changes: readonly { readonly codes: readonly RegionCode[] }[];
}

/** The part of one read that the rule reads. */
export interface IncidentRead<I extends ReadIncident> {
  readonly at: Instant | null;
  readonly since: Instant | null;
  readonly next: Instant | null;
  readonly incidents: readonly I[];
  readonly regions: readonly HistoryRegion[];
}

/** The incidents that a reader keeps, with the query `since` of its next read. */
export interface KeptIncidents<I extends ReadIncident> {
  readonly at: Instant | null;
  readonly since: Instant | null;
  readonly incidents: readonly I[];
  readonly regions: readonly HistoryRegion[];
}

/**
 * This function adds one read to the kept incidents. A read with no `since` replaces each incident. A read with `since`
 * replaces each of its incidents. It also drops each kept incident whose anchor is a report of an incident of the read,
 * because these incidents merged. The result keeps only the regions of its changes.
 *
 * The field `since` of the result is the query of the next read. It is `null` when the read has no newest change, or
 * when that time is below the `since` of the read. Then a step of the clock moved the times, and the next read asks for
 * each incident again.
 */
export function addIncidentRead<I extends ReadIncident>(kept: KeptIncidents<I>, read: IncidentRead<I>): KeptIncidents<I> {
  const replaced = new Set<ReportId>(read.incidents.flatMap((incident) => [incident.anchor, ...incident.reports]));
  const older = read.since === null ? [] : kept.incidents.filter((incident) => !replaced.has(incident.anchor));
  const incidents = [...older, ...read.incidents].sort((a, b) => compareCodeUnits(a.anchor, b.anchor));

  // The shapes of a code come from the newest read that has the code. A code of no change leaves the kept incidents.
  const known = new Map<string, HistoryRegion>();
  for (const region of [...kept.regions, ...read.regions]) known.set(regionCodeKey(region.code), region);
  const regions = new Map<string, HistoryRegion>();
  for (const code of incidents.flatMap((incident) => incident.changes.flatMap((change) => change.codes))) {
    const key = regionCodeKey(code);
    const region = known.get(key);
    if (region !== undefined) regions.set(key, region);
  }

  const next = read.next;
  const since = next !== null && (read.since === null || next >= read.since) ? next : null;
  return { at: read.at, since, incidents, regions: [...regions.values()].sort((a, b) => compareRegionCodes(a.code, b.code)) };
}
