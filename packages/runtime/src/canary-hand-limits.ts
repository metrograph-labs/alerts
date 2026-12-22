/**
 * The hand limits of the age checks, by the id of the source. The gate of the canary failures replays each record against
 * the limit of the source of today. A source with a limit for each provider or index has no row here.
 *
 * Only the gate and its script import this module. The runtime does not load it.
 */
import type { Duration } from "@mark1russell7/alerts";
import { NEWEST_MAX_AGE_MS as BOM_SWS } from "@mark1russell7/alerts-source-bom-sws";
import { RELEASE_MAX_AGE_MS as CISA_KEV } from "@mark1russell7/alerts-source-cisa-kev";
import { NEWEST_MAX_AGE_MS as DIGITRAFFIC_RAIL } from "@mark1russell7/alerts-source-digitraffic-rail";
import { NEWEST_MAX_AGE_MS as EIA_930 } from "@mark1russell7/alerts-source-eia-930";
import { NEWEST_MAX_AGE_MS as ENERGY_CHARTS } from "@mark1russell7/alerts-source-energy-charts";
import { STATUS_MAX_AGE_MS as FAA } from "@mark1russell7/alerts-source-faa";
import { FILE_MAX_AGE_MS as GDELT } from "@mark1russell7/alerts-source-gdelt";
import { PUBLISHED_MAX_AGE_MS as NDW } from "@mark1russell7/alerts-source-ndw";
import { TEST_MAX_AGE_MS as NWR } from "@mark1russell7/alerts-source-nwr";

/** The hand limit of the age check of each source, by the id of the source. */
export const CANARY_HAND_LIMITS: Readonly<Record<string, Duration>> = {
  "bom-sws": BOM_SWS,
  "cisa-kev": CISA_KEV,
  "digitraffic-rail": DIGITRAFFIC_RAIL,
  "eia-930": EIA_930,
  "energy-charts": ENERGY_CHARTS,
  "faa-nas-status": FAA,
  gdelt: GDELT,
  ndw: NDW,
  nwr: NWR,
};
