/**
 * The reader of CAP 1.2 messages (the Common Alerting Protocol of OASIS) for the sources of the alert system. The file `README.md`
 * gives the order of the calls.
 *
 * `readCap` gives the elements of a message as texts. `splitAlerts` splits a feed into its alerts, and
 * `splitFeed` also finds a cut feed.
 *
 * `readCapIndex` reads the index of a CAP feed: the link of each CAP message. The reader of each other feed is the entry `/feed` of
 * the news reader package.
 * The package also has the readers of the CAP values. The package does not check the XML signature of a message.
 *
 * `mapCap` maps an observation with one message, and `capReports` maps one message: one report for each info block in the
 * chosen language. A `CapProfile` gives the names of the codes and the parameters of one authority. The map reads the kind of
 * a block from the event codes of the OASIS list and the awareness types of MeteoAlarm.
 */

export { readCapIndex, type CapIndexEntry, type CapIndexMark, type CapIndexRead } from "./feed-index.ts";
export {
  readCap,
  type CapAlert,
  type CapArea,
  type CapInfo,
  type CapPair,
  type CapRead,
  type CapReference,
  type CapResource,
  type CapVersion,
} from "./read.ts";
export { NWS_PROFILE, type CapEventFacts, type CapGeocode, type CapProfile } from "./profile.ts";
export { capReports, mapCap, type CapMapOptions, type CapReportOptions } from "./report.ts";
export { splitAlerts, splitFeed, type CapFeed } from "./split.ts";
export {
  CAP_CATEGORIES,
  CAP_CERTAINTY,
  CAP_CERTAINTY_ALIASES,
  CAP_CERTAINTY_BANDS,
  CAP_CERTAINTY_SOURCE,
  CAP_NOT_ALERTS,
  CAP_OPERATIONS,
  CAP_RESPONSES,
  CAP_SEVERITY,
  CAP_STATUS,
  CAP_URGENCY,
  capCertainty,
  capTime,
  capValue,
  isCapValue,
  type CertaintyBand,
} from "./values.ts";
