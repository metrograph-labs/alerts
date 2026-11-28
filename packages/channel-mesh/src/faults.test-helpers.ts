/**
 * The faults of a `@mark1russell7/rigor-chaos` plan on the simulated mesh. The plan has one connection: the mesh. The
 * direction `up` goes from the home to the bed node, and `down` from the bed node to the home. Each point counts the
 * frames of its direction, from 0.
 *
 * The link of frames of `@mark1russell7/rigor-proxy` (`frameLinkOf`) applies the plan. A radio frame is a datagram with
 * no connection. Thus the plan loses frames with the kind `drop`, and it has no `cut` and no `reset`.
 */

import type { WallClock } from "@mark1russell7/algebra/clock";
import { faultPlan, type Direction, type Fault, type FaultPlan, type FaultSpec } from "@mark1russell7/rigor-chaos";
import { frameLinkOf, type FrameLink } from "@mark1russell7/rigor-proxy";
import type { MeshFilter } from "./testing.ts";

/** One fault that the link applied. */
export interface AppliedFault {
  readonly direction: Direction;
  readonly frame: number;
  readonly kind: Fault["kind"];
  readonly at: number;
}

/** The filters of the two directions of a plan, and the record of the faults that they applied. */
export interface PlanFilters {
  readonly up: MeshFilter;
  readonly down: MeshFilter;
  readonly applied: readonly AppliedFault[];
  /** The link of frames that applies the plan. */
  readonly link: FrameLink;
}

/** The spec of the seeded plans of the fault test: drops, delays, copies and reorders in both directions. */
export const MESH_FAULT_SPEC: FaultSpec = {
  connections: 1,
  perConnection: 30,
  kinds: { drop: 3, delay: 2, duplicate: 2, reorder: 2 },
  // A run of a gate has 15 to 40 frames in each direction. Thus most faults of a plan come in a run.
  within: { frame: 30 },
  ranges: { dropCount: [1, 1], delayMs: [1_000, 20_000], delayForMs: [1_000, 30_000], reorderCount: [2, 4], reorderHoldMs: [1_000, 15_000], duplicateCopies: [1, 3] },
};

/** The longest time that the spec holds a frame: the longest delay, or the longest hold of a reorder. */
export const MESH_FAULT_HOLD_MS = 20_000;

/** This function gives the seeded plan of the fault test. */
export function meshFaultPlan(seed: number): FaultPlan {
  return faultPlan(MESH_FAULT_SPEC, seed);
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** This function gives the filters that apply the faults of a plan on the clock, through one link of frames. */
export function planFilters(plan: FaultPlan, clock: Pick<WallClock, "now" | "after">): PlanFilters {
  // The mesh gives the deliver of a direction with each text. A frame that the link holds goes to the last one.
  const out: Record<Direction, (text: string) => void> = { up: () => undefined, down: () => undefined };
  const link = frameLinkOf({
    plan,
    clock,
    deliver: { up: (frame) => out.up(decoder.decode(frame)), down: (frame) => out.down(decoder.decode(frame)) },
  });
  const filterOf =
    (direction: Direction): MeshFilter =>
    (text, deliver) => {
      out[direction] = deliver;
      link.send(direction, encoder.encode(text));
    };
  // The records of the link are a live list: each fault adds its record to it.
  return { up: filterOf("up"), down: filterOf("down"), applied: link.records, link };
}
