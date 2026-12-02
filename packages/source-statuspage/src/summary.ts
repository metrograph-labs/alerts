/**
 * The summary of one answer of a status page, with no function.
 *
 * This module is a leaf: it imports only a type of the alerts core. `fetch.ts` re-exports the type.
 * Thus the read of a StatusIQ page names a summary with no import cycle (AL-265).
 */
import type { Instant } from "@mark1russell7/alerts";

/** The parts of one answer that the fetch keeps until the next answer. */
export interface Summary {
  /** The body of the head of the page. */
  readonly head: string;
  /** The body of each incident that is not resolved. */
  readonly incidents: readonly string[];
  /** True: the answer has the structure of a summary, and each incident is valid. */
  readonly complete: boolean;
  /** The time of the last change of the page, from its field `updated_at`. */
  readonly asOf?: Instant;
}
