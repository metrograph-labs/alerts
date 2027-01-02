# Contracts

This file gives the contracts of the alert system: the event, the indicator, the source and the channel. The sources effort and the delivery effort start from them. The types are in [`packages/core/src/contracts.ts`](../packages/core/src/contracts.ts), in the package `@mark1russell7/alerts`.

Status: draft, 2026-11-14. The core effort owns this file. To change a contract, write to the core effort first.

## The flow

```
source adapter                 core (pure)                                   runtime
──────────────                 ───────────                                   ───────
fetch ──► Observation ──► map ──► Report ──► merge state ──► Incident ──► assess ──► Level ──► escalate ──► channel.send
  │            (log)                          (grow-only)       │                                  ▲            │
  └─ outcome ──► health ──► coverage ──► system reports ────────┘                                  └─ ack ◄─────┘
```

- An **observation** is one raw message, as the source gave it. The log keeps each one, so the system can map it again after a fix.
- A **report** is one observation in the one format of the system. It is built on CAP 1.2, the format of the NWS and FEMA. A report does not change. An update or a cancel is a new report.
- An **incident** is one real event, made from one or more reports.
- The **health** of each source and the **coverage** of each kind at each place go through the same pipeline as system reports. Thus "weather coverage at a place fell to one source" is an alert like any other.

## Packages

| Package | Folder | What it holds |
| --- | --- | --- |
| `@mark1russell7/alerts` | `packages/core` | The contracts, the merge, the assessment, the routing, the escalation, the health and the coverage. Pure functions on an injected clock. |
| `@mark1russell7/alerts-format-<name>` | `packages/format-<name>` | The reader of one message format that two or more sources use: `format-cap` for CAP 1.2, `format-nws` for VTEC and the NWS kinds. |
| `@mark1russell7/alerts-<hazard>` | `packages/<hazard>` | The facts of one hazard that two or more sources share: `quake` for the shaking of an earthquake, `space-weather` for the NOAA scales, the scale G from Kp and the polar caps. |
| `@mark1russell7/alerts-fetch` | `packages/fetch` | The fetch parts that the sources share: the request through polite-crawler, and the map from an answer to a failure. Its README has one full source. |
| `@mark1russell7/alerts-source-<id>` | `packages/source-<id>` | One source adapter as procedures. |
| `@mark1russell7/alerts-atlas` | `packages/atlas` | The source atlas: each signal class, the candidate sources of each class with a decision and its reason, and the records of the research rounds. Its gate needs 2 or more sources with no risk for each class, or a reason. It measures the layers of the cover of each class. |
| `@mark1russell7/alerts-channel-<id>` | `packages/channel-<id>` | One delivery channel as procedures. |
| `@mark1russell7/alerts-runtime` | `packages/runtime` | The service: the loops, the event log, the delivery ledger and the heartbeat, on `@mark1russell7/service` and the SQLite home. |
| `@mark1russell7/alerts-testkit` | `packages/testkit` | The conformance tests of the adapters, the fixtures and the fault plans. |
| `@alerts/site` | `packages/site` | The public site: a demo that replays made-up messages through the real code. It holds no person and no place. |

The preparedness planner (AL-20) and the app with the map of the watched places (AL-18) get their folders when they start. A package of this repo is for a general part. A part that names a person or a place stays in the private configuration.

The repo is public. It holds no person, no place, no address and no key. The private configuration gives them at run time: people and places from a private store, keys from `~/.alerts/secrets.env`.

## The merge laws

The merge state is a set of grow-only sets: reports, acknowledgments, deliveries and end marks. The join of two states is their union. So the join is:

- **idempotent**: `join(a, a) = a`. A duplicate report changes nothing.
- **commutative**: `join(a, b) = join(b, a)`. The order of arrival changes nothing.
- **associative**: `join(join(a, b), c) = join(a, join(b, c))`. Two copies of the system that exchange their states get the same state.

Two copies can get one report id with two contents, for example from two versions of an adapter. The join then keeps the content with the smaller canonical JSON (RFC 8785). This choice is a total order, so the join keeps the three laws.

The groups of reports are a function of the merge state alone, with no clock. Two reports of one status are in one incident when:

1. one report references the other (the CAP references), or
2. they share a correlation key (an NWS VTEC event, a USGS event id, one CAP message), or
3. the link rule of their kinds matches: the same family of kind, two onsets near in time and two points near on the ground (below).

The key of a CAP message (`capMessageKey`) is a hash of its sender, its identifier and its sent time. Thus two sources that carry one message give one key, also with no VTEC. The hash keeps the sender out of the key, because a sender can be the address of a person.

The identifier of a CAP message is unique only for its sender. So rule 1 reads the sender too:

- A report of a CAP message has the mark of its sender in the parameter `cap.sender`. The mark (`capSenderMark`) is a hash.
- A reference can name a different sender. Then the parameter `cap.referenceSenders` has one mark for each item of `references`, in their order.
- A cancel or an update of one sender does not end an alert of a second sender with the same identifier.
- A report with no mark comes from a copy with older code, or from a source with one sender. It joins each report of its key, as before the marks.
- Copies with old and new code can store one message two times with two ids. The key of the message joins the two reports, and the person gets one alert.

The links are transitive: when A links to B and B links to C, the three reports are in one incident. A link rule gives the blocks of a report, for example its family of kind and its day. The merge tests only two reports that share a block. So the cost grows with the size of the blocks, not with the square of the count of reports.

### The link rule (rule 3)

The key of an NWS VTEC event has a year, because each office starts its event numbers again on 1 January. The function `vtecYear` gives the year of the first message of the event. A message that does not tell this year gets no VTEC key:

- A wrong year joins a new warning to an old incident. An acknowledged incident gives no new notice, so the person does not get the new warning.
- A missing key splits one event into two incidents at worst, and the person gets a second notice.

Two sources can report one real event with different ids. Then no reference and no correlation key joins their reports, and the person gets two alerts for one event. The link rule joins them.

The rule comes from a policy, `LinkPolicy`. The function `linkRule` makes the rule of a policy. The first policy, `DEFAULT_LINK_POLICY`, has two families. Two reports of the family `geo.earthquake` link when:

- their onsets are 30 s apart or less
- the centers of their circle areas are 100 km apart or less, on the great circle
- the values of their parameter `magnitude` are 1.0 apart or less.

Two reports of the family `geo.space-weather.geomagnetic-storm` link when two limits hold. Their onsets are 6 hours apart or less, and the centers of their circle areas are 100 km apart or less. Each source of the family gives the polar caps of `polarCaps`, so the centers are the geomagnetic poles.

A replay of the years 2015 to 2025 measured the window with `scripts/measure-link.ts` of `source-gfz`. At 6 hours, 457 of the 460 runs of GFZ join the SWPC, and 447 at 3 hours. A larger window puts more runs of GFZ in one incident, through the chains of keys of the SWPC. The gate `link.test.ts` of `source-gfz` holds two real storms.

The rule is on the safe side. A false join can hide a second event after an acknowledgment, but a false split gives only a second alert. Thus:

- A report with no onset, no circle area or no magnitude links to no report. The magnitude counts only when the family has a limit of the magnitude.
- Two reports of one source do not link. A source that gives two ids tells of two events, for example a shock and its aftershock.

The field `link` of the private configuration replaces the policy, and `linkPolicySchema` checks it. A family is a code of the taxonomy or a prefix of codes. The blocks of a report are the slot of its onset and the slot before it. A slot is as long as the window of the family.

The chain is a known limit. The rule compares two reports at a time, and the incidents are the connected components. Two events of one source 25 s apart stay apart. A report of another source between them links to each of them, and the three reports are then one incident. A gate case of `link.test.ts` holds this limit.

A pairwise rule only joins incidents when a report comes. It does not split an incident, so a sent alert stays with its incident. The severity of the incident is the highest of its live heads.

### Private reports

A private report has the field `addresses`: the persons that its sender named (AL-92). A report with no field `addresses` is public.

- The CAP scope `Private` gives a private report, and the scope `Public` gives a public report.
- The CAP format maps only the scope `Public`. A message with another scope gives a note and no report. The health of the source does not change.
- The audience of a report is `public`, or the sorted set of its addresses (`audience.ts`).
- Two reports join only with the same audience. The keys of rules 1 and 2 and the blocks of rule 3 hold the audience.
- Thus a private report never changes a public incident. A private incident has the addresses of its reports.
- `assess` gives each person outside the addresses the level `none`, with the reason `not-addressed`.
- A person of the addresses gets the level of the table, with the reason `addressed`. The places, the subjects and the interests do not count.
- The rules of the person apply to a private incident as to a subject.
- The throttle gives each private incident its own stream. The send limit gives the private incidents their own places for each person and level, with the same counts. Thus the messages of the operator and the alerts do not take places from each other.

Each reader of the incidents shows a private incident as this table tells.

| Reader | A private incident in it |
| --- | --- |
| The delivery (`route`) and the digest (`planDigests`) | Only for the persons of its addresses, through `assess`. |
| The map (`/map`), the history (`/history`) and the feed (`/feed`) | Not shown. Each viewer of the page sees them. |
| The threats of the coverage reports (`threats`) | Not counted. A coverage report goes to each person of the place. |
| The report of an exhausted escalation | The label of its kind, not its title. The watchers of the person are not in its addresses. |
| `/interests`, `/health`, `/hosts` and `/status` | Not shown. These routes hold no incident. |
| The rates (AL-31) | Not counted. The rates read the archive of the NWS alerts, not the merge state. |

The exchange gives private reports to the other copy of the same operator. That copy applies the same rules. Old code refuses the field `addresses`. Thus a source of private reports starts only after each copy runs this code.

### The lines and the heads

A line is a report and the reports of its source that update or cancel it. The head of a line is its last report: no report of the same source references it. A cancel of a part is the one exception (below). An incident is live at a time when one or more heads are not cancelled, not expired and not ended at that time. Its corroboration is the count of the different origins of its reports.

The severity, urgency and certainty of an incident are the highest of its live heads. An `unknown` value of a head takes the value of the latest report of its event with a known value. That report is not later than the head and is not a cancel. A tie of time takes the highest value. Thus a row of IEM keeps the values of the message of the NWS.

A copy of a message from another source does not get the references of the line. The rule of the copies closes this gap:

- Two reports of one origin with a shared correlation key tell of one event.
- The later reports of the event replace an earlier report, from any source, when together they name each region code of it.
- A replaced report is not a head. Thus a cancel of the NWS also ends the copy of that alert from IPAWS. The rows of IEM, one for each county, end the NWS message of two counties.

For each code, the latest reports that name it stay. So the rule loses no later statement of a code. A code that no later report names keeps its report live, and a report with no region code is not replaced. Then the report stays live until it expires or its source ends it. This error is on the safe side. The rule reads only the reports of the group, so it keeps the three laws.

The rule of a part: a cancel that names a proper subset of the codes of the report that it references ends only those codes. The NWS ends a part of a warning so: one cancel for the part, and one update for the rest. When the update is lost, the rest stays live until it expires, on the safe side. Each other reference ends the whole report, as CAP tells.

A later statement of a code also removes the code from the areas of the incident. The incident takes from each head only its codes with no later statement. A block with such a code also loses its shapes, because a code cannot cut a shape. The block then decides by its other codes, and a block with no shape covers each place in its codes. So this error is on the safe side too.

An end mark tells that a report of a snapshot source left the list of the source (`ended: true`), or is in the list again (`ended: false`). A report is ended at a time when its latest mark at or before that time is an end. When two marks of one report have the same time, the report stays live. This choice is on the safe side, and it is a function of the set, so the three laws hold. A mark changes no group. It changes only the field `live` and the levels of the live heads. An ended report still gives its known values to the fill of `unknown` values, as an expired report does.

An end mark can also hold the time of the data of the list that ended the report (`asOf`). The runtime reads it to refuse an old list. The merge does not read it.

The incident id is its anchor: its smallest report id. The anchor can change when two incidents merge. So an acknowledgment and a delivery point to a report of the incident, not to the anchor.

A delivery is one accepted send. A failed send makes no delivery, so its step stays due and the runtime tries it again. The sent level of a person for an incident is the highest level of the deliveries to the person for its reports. This value only grows, so a merge does not send an alert again.

Property tests hold each law. They use the seeded generator of `@mark1russell7/rigor-generators`, and the variable `SEED` replays a run. They also examine that each order of arrival gives the same incidents.

### The retention

The merge state keeps only the recent incidents (AL-47, AL-109). Thus the work of a pass and the memory of a start follow the recent incidents, not the age of the log.

- An incident retires as a whole when it is not live and nothing of it changed in its horizon.
- The last change is the latest sent, received, expiry, end mark, delivery or acknowledgment time of its reports. Thus an expiry in the future keeps an incident.
- The horizon of an incident that a person received is 7 days (`RETENTION_HORIZON`). A report of it has a delivery or an acknowledgment.
- The horizon of a quiet incident is 6 hours (`QUIET_HORIZON`). No person received it. Most incidents are quiet, for example an alert of a far area.
- The function `quietKeeps` of the runtime gives the full horizon to more incidents. These are incidents with an escalation, a hold or a suppression of this copy.
- It also gives the full horizon to an incident with a report of a source in observe mode, or with a report that starts the check of an expectation.
- A retired report gets a tombstone for 30 days (`TOMBSTONE_LIFE`). The tombstone keeps out a late copy of the report, also from another copy of the system.
- The tombstone also keeps out the late deliveries, acknowledgments and end marks of its report.
- A tombstone keeps out only the parts of its report id. An update of the source has a new id. Thus it opens a new incident, and the route sends it.

The fold of the runtime retires on a cadence of the event time (AL-109):

- The step comes before the first event at one interval or more after the last step. The interval is 1 hour (`RETIRE_EVERY`). The step has the time of that event.
- A step of the clock, an import and an observation get no step. An import has the time of another copy, and the start reads no observation.
- No wall clock decides a retirement, and the step writes no event. Thus the live runtime and the rebuild of its log give the same state at each event.
- A `retired` event of an older build still folds. It removes its reports and gives them tombstones.

The history of a quiet incident is shorter. The log keeps each event, but it has no index by time. Thus `/history` gives a quiet incident for 6 hours after its last change.

## The source contract

Each source package registers three or more procedures under `alerts.source.<id>`:

| Procedure | Effects | Rule |
| --- | --- | --- |
| `describe` | none | It gives the `SourceDescriptor`. |
| `fetch` | reads `network` | It goes through polite-crawler. It is idempotent. For a failure of the source, it gives `{ ok: false, failure }` and does not throw. |
| `map` | none | A pure and total function. It does not throw. The same observation gives the same reports with the same ids. It makes the ids with the id functions of the core. |
| `check` | none | Optional. It examines a fetch against the canary of the source. |
| `locate` | reads `network` | Optional. It gives the region codes of a position (`ugc`, `same`) for a source with a lookup, for example the `/points` query of the NWS API. It is idempotent. |

The core makes these procedures (`createSource` in `source.ts`). A source package gives its parts, and it does not write the procedures itself:

- The parts are the descriptor, the fetch, the map function of one observation, and the optional `check`, `locate` and `close`.
- `createSource` puts `guardMap` around the map function. An error of the map function gives no report and one fatal problem.
- `guardMap` guards a map function that a package exports. `mapOfProvider` gives the guarded map function of each provider of a package.
- `mapCap` of `format-cap` is the map function of each source of CAP messages. The source gives its options only.
- `readFeed` of the entry `/feed` of `news-reader` reads each RSS and Atom feed. Its entry `/xml` has the helpers for an XML text. `format-cap` has only the index of a CAP feed.
- A `CapProfile` of `format-cap` names the region codes and the parameters of one authority. `NWS_PROFILE` is the profile of the US warning system. A new authority gets its own profile, with no change of the map.
- `withValues` removes each parameter of a report that has no value.
- The test `source-copies.test.ts` of the testkit fails when a source package defines one of these functions again. Its message has the file, the line and the function of the core.

A fetch reads each document with the reader of `@mark1russell7/alerts-fetch`. A source gives the path and the parser of the body. The reader has four steps:

- The conditional request. The reader keeps the validators of an answer only together with its parsed body.
- The 304 rule. A 304 gives the kept document again. A 304 with no kept document is a failure of the kind `network`.
- The bad-body rule. A body that does not parse is a failure, and its validators go.
- The observation. Its id, its time and its URL come from the request, and the URL has no secret.

Use these functions:

- `createDocumentReader` keeps the documents of a source in memory.
- `createChangeReader` keeps only the validators, for a source that gives each document one time.
- `readDocument` reads one document with a copy from a store of the caller.
- `failureByCode` gives the kind of a failure from the error codes of a service. The codes are data in the source package.

The test `document-copies.test.ts` of the testkit fails when a package has one of these steps again.

The runtime calls each fetch in the span `alerts.source.fetch` (`source-span.ts`). The client spans of the requests are its children:

- The attribute `alerts.source` has the id of the source. The attribute `alerts.source.fetch.outcome` is `read`, `stopped` or the kind of the failure.
- A fetch that passed has the count of its observations in `alerts.source.fetch.observations`. A failed fetch has `error.type` and the status error.
- The histogram `alerts.source.fetch.duration` has the time of each fetch, with the source and the outcome. The time includes the waits of the pace.
- The signals hold no message of a failure, because a message can quote a value.

The rules of each adapter:

1. **An empty answer is not a failure.** `{ ok: true, observations: [], complete: true }` means "no alert". A failure is `{ ok: false }`. The health uses the difference.
2. **The map tells of format changes.** A part of a message that the map does not understand is a `MapProblem`. Each problem has one effect:
   - A **fatal** problem makes no report.
   - A **lossy** problem (`lossy: true`) keeps the report, but the report lacks a value of the message or holds a fallback in its place.
   - A **note** keeps the whole report. The message has more than the report holds, for example an unknown field.

   Fatal and lossy problems move the health to `changed`. Notes do not. So a renamed value that the map replaces with a fallback shows in the health.
   When the map cannot read an area or a subject that a watch can match, it gives a fatal problem. A place with no position matches only by codes, so an area needs a region code or a place.
   An alert of a public authority is the exception, because a lost warning is the larger error. The maps of CAP and of the NWS API keep an alert with an area that they cannot read:
   - The report gets one `code` area of the system `source-region` for each country or subdivision of the source. The problem is lossy.
   - Such an area covers each place in that region, also a place with a position. `isSourceRegion` tells such an area.
   - The message starts with a line that tells of the unread area (`NO_AREA_LINE`).
   - The areas that the map can read stay in the report. A cancel gets no region, because it reaches no person by a place.
   - A place with no known country does not match such an area.
   - A second source can carry the same message with an area that its map reads. Then the incident does not have the region.
   - Without such a copy, the region stays until a cancel or an update of its source ends the report, or until the report expires.
   A report with no area, no subject and no address has no place, for example a cancel with no info block or a space weather event of the whole Earth. The schema accepts it, and it reaches no person by a place (AL-157).
   The fetch step checks each report of the map with `reportSchema`. A report that fails it is a lossy problem, and the log does not get it. Thus the log keeps only reports that the other copies accept.
3. **The descriptor tells the truth about dependencies.** `origins` names the authorities whose messages the source carries. `dependsOn` names the failure domains outside the cell: providers, CDNs, carriers, transmitters. Each id starts with its kind, for example `cdn:akamai`. `uses` names the resources of the cell: `internet`, `dns`, `power`, `receiver`. The coverage uses both.
   `kinds` tells the truth about the codes. A source whose tables give each of its codes sets `exact: true`, and `kinds` then lists each code. A group in `kinds` hides a code that no table gives. The sources of the NWS formats take the list from the rows of their tables (`NWS_ALERT_KINDS`, `SAME_KINDS` and `VTEC_KINDS`). A test compares the claims and the tables in the two directions. It fails for a claim with no row and for a row with no claim. A code that a source does not send is in a list with its reason.
   An alert ends. A message with no expiry time gets a default end from its map (`defaultEnd` of the NWS formats):
   - The end is the end of its event, when the message gives it.
   - Without that end, it is the longest time of its kind (`eventSpan`) after the later of its sent time and its onset.
   - The parameter `cap.defaultExpires` tells the basis: `event` or `kind`. A problem of the map tells of it too.
4. **The ids are hashes of content.** The core gives the id functions in `ids.ts`. An adapter does not make its own ids.
   - `observationId`: the SHA-256 of the source id, the content type, the request URL and the body. The fetch time is not part of it, so a poll with no change gives the same id. The URL is the part that the `map` function reads. A URL with the time of the poll gives the URL with no time, and a test holds that `map` does not read the time.
   - `reportId`: the SHA-256 of the source id, the source key and the sent time. A message with two or more reports adds the part of each report, for example the info block `info[1]` of a CAP message. A CAP message also adds the mark of its sender, so two senders with one identifier give two ids.
   - `messageKey`: the SHA-256 of the incident report, the level, the person and the step. An episode after the first one is also in it.
   - The hash input is a JSON array that starts with the scheme `alerts-id/1` and the kind of id. Each copy of the system gives the same id.
5. **The fixtures are real and contain no personal data.** Each adapter keeps recorded answers of its source in `fixtures/`, with the expected reports. The places of the tests are public places, not the places of a real person.
6. **A canary when the source has one.** For example: the national feed of the NWS has one or more active alerts. A national feed with no alert is more likely a fault than a calm country.
7. **A snapshot source tells it.** A source whose complete fetch gives each message in effect sets `listing: "snapshot"`. A message of such a list ends when it leaves the list, with no cancel.
   - After `SNAPSHOT_MISSES` complete fetches in a row with no observation of a live report, the runtime writes an `ended` event.
   - A failed fetch or an incomplete fetch counts nothing.
   - A report that ended and is in a complete list again gets a `back` event.
   - The counts are in memory only. A restart makes an end later, not sooner.
   - A cache can give an old list that is complete. A complete fetch of a snapshot source gives the time of its data (`asOf`): the time of its newest product.
   - An absent report counts a miss only when its `sent` time is not after `asOf`. A newer report keeps its count.
   - The end mark keeps the `asOf` of the list that ended the report. A report comes back only in a list with a later `asOf`.
   - A list with no `asOf` counts as current.
8. **The kinds are codes of the taxonomy.** Each kind that `map` gives is a code of `TAXONOMY`. A kind that the tables do not know is `other.unknown`, with a problem. A gate test of the adapter holds this rule with `unknownKinds`.

The testkit gives one conformance suite. Its laws of a source (`brokenSourceLaws`) examine `describe`, `map` and `check` on real bodies, on cut bodies and on garbage. The laws run on `createSource` with a map function that throws any value, and on the sources of the testkit. The suite examines the outcomes of `fetch` behind a fault proxy: cut, delay, reset, 429, 500 and a changed body.

## The indicator contract

An indicator is a measure that is not an event, for example road traffic, rail delays or grid frequency. One indicator alone tells little. Many indicators that leave their normal level at one time in one area are a signal. This signal can come before an official alert. The types are in `contracts.ts`, and the checks are in `indicators.ts`.

- `DIMENSIONS` is the closed list of the 36 dimensions. A dimension is one kind of measure, for example `rail` or `grid-frequency`. A new dimension is a change of the contract.
- A source declares its measures in the field `measures` of its `SourceDescriptor`. A source with no measures gives only events.
- A `Reading` is one value of one series of a measure at one time. A series is a station, a link or a zone of the source.

### The declaration of a measure

| Field | Rule |
| --- | --- |
| `id` | Small letters, digits and hyphens, with a letter first. It is unique in its source. |
| `dimension` | One id of `DIMENSIONS`. |
| `unit` | A unit in the grammar of `@mark1russell7/quantity`, for example `{vehicle}/h`, `km/h`, `Hz` or `m^3/s`. |
| `area` | The kind of the area of each reading: `code`, `point`, `line`, `polygon`, `zone` or `world`. |
| `moves` | The direction of a change that is a signal: `rise`, `drop` or `both`. A cancelled train is a rise, and a station that goes offline is a drop. |
| `baseline` | The baseline that the source gives: `none`, `expected` or `flag`. |
| `cadence`, `delay`, `backfill` | Optional times in milliseconds. An absent time is not known. A cadence and a backfill are more than 0. |

The direction belongs to the measure, not to the dimension. For example, the delays of a rail line rise and its trips in service drop.

The three baselines:

- With `none`, the core computes the normal level of each series from its history.
- With `expected`, each reading holds the expected value of the source, for example a load forecast or a timetable.
- With `flag`, each reading tells if the source marks the value as an anomaly.

### The areas of a reading

- A `code` area is a region code, for example a country (`iso3166-1`), a subdivision (`iso3166-2`) or an NWS zone (`ugc`).
- A `point` is a station, a gauge, a sensor or a vehicle. A `line` is a road link or a rail line, with two positions or more.
- A `polygon` is a grid cell or a box that the caller chose.
- A `zone` is a zone of the domain of the source, for example an electricity bidding zone. A table of the atlas gives the regions of each zone.
- A `world` area has no place, for example a market series or a service of the world.

### The rules of a reading

1. **The schema checks the form.** `readingSchema` refuses a value that is not finite, an empty series id, a bad version and a line with one position.
2. **The declaration checks the meaning.** `readingProblems` refuses a measure that the source does not declare, an area of another kind and the field of another baseline. It also refuses a value below 0 of a count, for example `{event}` or `{trip}/h`.
3. **The time of a reading is the time of its value.** It is not the time of the fetch.
   - A reading can give the cadence of its series, as the source states it. For example, each GBFS file states its ttl.
   - This cadence replaces the cadence of the measure for the series. A general reader of many feeds needs it, because each feed has its own cadence.
4. **A version keeps two methods apart.** A source changes the version of a series when its method changes, for example a new instrument. `seriesKey` holds the version, so a baseline does not cross a change of method.
5. **A missing value is not a normal value.** A source with no backfill starts with an empty history. A series with no recent reading has no read, not a normal level.

### The read of a series

The function `readSeries` of `baseline.ts` reads one series at one time. It gives one of three reads:

| Read | When |
| --- | --- |
| `score` | The latest value has a robust score, a signal and a normal level, the `center`. |
| `flag` | The measure has the baseline `flag`. The flag of the latest reading is the signal. |
| `no-read` | The series has no reading (`no-reading`), no recent reading (`stale`) or too few values in its history (`few-samples`). |

- The score is the robust z-score of Iglewicz and Hoaglin, from `modifiedZ` of `@mark1russell7/rigor-statistics`. An absolute score of 3.5 or more in the direction of the measure is a signal.
- With the baseline `none`, the history holds the values at the same time of the week, within 1 h, in the 28 days before the latest value. A policy can choose the same time of the day, or each time.
- With the baseline `expected`, the read scores the residual: the value minus the expected value. The center is the expected value plus the median residual.
- A series is stale after 3 cadences with no new value, plus the delay of the measure. The cadence of the reading comes first, then the cadence of the measure. With no cadence, a series is stale after 6 h.
- The history needs 8 values or more. A new series and a new version of a series have no read until then.
- The order of the readings does not change the read. Of two readings at one time, the reading with the smaller observation id counts.
- `DEFAULT_BASELINE` holds these values. A seeded gate test holds that a history with too few values gives no score.

### The store of the readings

The map of a source gives its readings in the field `readings` of `MapResult`. The runtime keeps them in the file `readings.sqlite` of the home folder, not in the event log.

- The fetch step checks each reading of a new observation: the schema of a reading, then `readingProblems`. The reading must also name its own observation.
- A reading that fails a check is a lossy problem of its observation, at the path `readings[n]`. The store does not get it.
- The runtime writes the readings of a fetch before its events. A failed write of the log gives the readings again at the next fetch.
- The key of a reading is its source, measure, series, version, time and observation. A second write of a key changes nothing.
- The read of a series gives each version, in the order of the times. The function `readSeries` takes this list.
- The store deletes each reading that is older than `READING_RETENTION`: the window of `DEFAULT_BASELINE` and one day. The deletion is at most once in each hour.
- A fault of the store does not stop the pass, because the alerts do not need the readings. The entry writes the kind of the error to the output.
- A broken file goes into quarantine, and the store starts empty. A source does not give its old readings again, thus each series has no read until its history fills.
- Each copy keeps its own readings. The exchange of the copies does not send them.

### The breadth of the signals

One measure out of its normal level is a weak sign. Many dimensions out of their normal levels at one time in one area is a strong sign. The function `indicatorBreadth` of `breadth.ts` counts them. It takes the read of each series, the watched places and a table of the regions of each zone.

- The breadth of a place is the count of the dimensions with a signal in a series near the place.
- The breadth of the world holds each series, near a place or not. A dimension with signals in many series tells a change in many areas at one time, for example slow traffic in each city.
- Each dimension also has the count of its series with a read and with no read. A breadth of 2 dimensions of 2 with a read is not a breadth of 2 dimensions of 30.
- A key counts one time in each dimension. When a key has two reads, the higher read counts: a signal, then a read, then no read.
- The order of the series and a duplicate do not change the result. A seeded test holds this. It also holds that a new signal does not lower a breadth.

The function `areaMeetsPlace` matches the area of a series to a place:

| Area | Meets a place when |
| --- | --- |
| `code` | It covers a code of the place, by the rule of `regionCovers`. |
| `point`, `line`, `polygon` | The place has a position, and the area is at its buffer or nearer. |
| `zone` | A region of the zone in the table covers a code of the place. |
| `world` | It meets no place. Only the breadth of the world holds it. |

A zone with no regions in the table, and a shape that `@mark1russell7/geo` refuses, meet no place. Their keys are in the list `unplaced`, so a gap of the table shows.

The breadth gives counts and no decision. The threat level (AL-24) reads the counts.

### The surprise of the signals

The module `threat.ts` tells how rare the signals of one time are (AL-24). A unit is one source of evidence in one area, for example the rail delays near a place.

- `breadthUnits` gives one unit for each dimension of a breadth with a read. A dimension with no read gives no unit.
- `signalRate` gives the base rate of a unit from its history: the upper bound of the Wilson interval of its reads with a signal. A history with fewer than `MIN_READS` (30) reads gives no rate.
- `surpriseOf` gives the chance of the count of the units with a signal, or more, when the units are independent. The law is the Poisson binomial law of their rates, from `@mark1russell7/rigor-statistics`. The surprise is `-log10` of that chance.
- The field `weighted` gives a weight of `-ln(rate)` to each unit. Thus a rare signal counts more than a common signal.
- Its statistic is the sum of the weights of the units with a signal. Its `p` is the upper bound of `weightedBernoulliTest`, and `low` is the lower bound.
- When each unit has the same rate, the weighted `p` is the `p` of the count. A group of more than `MAX_WEIGHTED_UNITS` units has no field `weighted`.
- The field `pairs` tells the links between the domains of one scope. `pairHistories` counts the hours with a read of two units, and the hours with a signal of each and of both.
- For each pair with two signals, `rate` is the upper bound of the Wilson interval of the joint signals, and `surprise` is `-log10(rate)`.
- The value `together` is the binomial chance of the joint count or more when the two units are independent. A low value tells a common cause, thus the two signals are not two independent signs.
- The result is a function of the sets of the units and of the histories. The order and a duplicate do not change it.
- `indicatorUnits` gives the units of the world with the scope `world`, and the units of a place with the scope `place/<id>`. Thus no place id gives the units of the world.
- `indicatorSurprise` gives the surprise of the world and of each place from one list of histories.

The history of a unit counts one read in each bucket of one hour at most (`HISTORY_BUCKET`, `signalHistories`). Two passes a few seconds apart give the same read nearly always. A count of each pass thus counts one read many times, and the hours with many passes count more. A bucket of a fixed size gives each hour the same weight.

- A bucket with no read of a unit adds no read of the unit. A read with a signal adds to the reads and to the signals.
- Two reads of a unit in one bucket count one time. A signal counts.
- The result is a function of the set of the reads. The order and a duplicate do not change it.

`unit-history.ts` of the runtime keeps the history in the store of the readings:

- The first pass of each hour writes the units of its breadth to the table `unit_reads`. The later passes of the hour write nothing.
- The surprise of a pass reads the history of the hours before its hour. Thus the read of the pass is not in its own base rate.
- The store deletes the reads of the units with the old readings. The history thus holds the last 29 days, 696 hours at most.
- The table is a part of the file with its own version. An older build reads only the version of the readings, thus it opens the file.
- The runtime reads the table at the first pass and keeps it in memory. A new hour or a delete calculates the histories again, in O(hours × units). Each other pass reuses them.
- A fault of the table goes to the hook `onReadingsFault` with the action `read` or `add`. The pass then has no surprise, and it continues. The next pass reads the table again.

The field `surprise` of the pass holds the surprise, next to the breadth. The map route gives it in the field `surprise`. A runtime with no store of the readings has no field.

The history does not come from a read of the store at past times. The baseline of a past time reads the 28 days before that time, and the store keeps only one day more. Thus a past read of a score is correct only for the last day, 24 reads. That is fewer than `MIN_READS`. A longer store doubles the store and the cost of each read.

A high surprise tells that a hidden common cause moves many units at one time. The surprise gives no level. The calculation of the level (AL-31) reads it.

The runtime calculates the breadth at each pass, after the fetches and before the view. The field `breadth` of the pass holds it. `series-reads.ts` of the runtime keeps the read of each series of the store between the passes:

- The read of a series changes only at three events. The series gets readings. The store deletes a reading of its window. The time passes the stale time of the latest reading, or the time of a later reading.
- A pass reads from the store only the series of these events. A seeded test holds that the reads are the reads of each series at each time.
- A time before the time of the last pass reads each series again, because the wall clock moved back.
- A series of a measure that no descriptor declares has no read.
- A fault of the store goes to the hook `onReadingsFault` with the action `read`. The pass then has no breadth, and it continues.
- The option `zones` of the runtime gives the table of the regions of each zone. Without the table, each series with the area of a zone is in `unplaced`.

## Health and coverage

The core calculates the health of each source from the records of its fetches, not the adapter. The runtime writes one `FetchRecord` when each fetch ends. The health is a state machine on `@mark1russell7/algebra`, and `HEALTH_MACHINE` is its document.

| State | When |
| --- | --- |
| `unknown` | No fetch passed yet. |
| `healthy` | The last fetch passed, in less than `slowAfter`. |
| `slow` | The last fetch passed, in `slowAfter` or more. |
| `failing` | The last `failAfter` fetches failed, or no fetch passed for `staleAfter`, or the last canary check failed for a cause other than old data. |
| `silent` | No fresh observation for `maxQuiet`, for a source where quiet is not normal, or the last `lateAfter` canary checks in a row found old data (`late`). |
| `changed` | The map gave fatal or lossy problems for the last passed fetch. |

The default of `failAfter` is 2 fetches, the default of `staleAfter` is 3 intervals, and the default of `lateAfter` is 2 checks. When two conditions are true, the first state of this order applies: `failing`, `unknown`, `changed`, `silent`, `slow`, `healthy`. A stuck loop of the runtime writes no record, so the stale timer makes the source `failing`. A failed canary holds until a canary check passes. A canary check that finds old data sets `late`. Old data of a source is `silent`, not `failing`: the fetches pass, but the source gives no new data. One late check is no outage, because one late publication of a source passes at the next check. A passed check or a check that fails for another cause sets the count of late checks to 0. A fetch with no check keeps the count.

An age check gives `age`, the age of the newest item, and `limit`, its hand limit (AL-207). The runtime keeps the last `CANARY_AGE_WINDOW` ages of each source. `liveCanaryLimit` gives the upper bound of the 0.99 quantile of the ages. The hand limit is its floor, and two times the hand limit is its ceiling. With fewer than 368 ages, the limit is the hand limit. The runtime judges each age check with this live limit before it writes the record.

`ageCanary` of the core is the one age rule, and each source with an age check uses it. An item older than its limit fails with `late`. An item after the fetch passes only when the difference is at most `CANARY_CLOCK_SHARE` (a tenth) of the limit, and its age is 0. With a larger difference, a clock is wrong: the clock of the host or of the provider. Then the check fails with no `late`, no `age` and no `limit`, thus the source is `failing` and no live limit passes it. In a feed of many records, `newestAt` gives the newest record at or before the fetch, and `newestObserved` does the same for the observations of a fetch. Thus one record with a wrong date does not fail the source.

A request of a source has a time limit of the same kind. The runtime keeps the last `REQUEST_TIME_WINDOW` request times of each source, and `liveRequestLimit` of `alerts-fetch` gives the limit. It is the upper bound of the 0.99 quantile of the times. The limit of the source is its floor. The ceiling is two times that limit, and at most 55 s, because a fetch has 60 s. With fewer than 368 times, the limit is the limit of the source. A request with no answer in its limit counts as a time above each limit. Only a request that the fetch cannot do without gives a time and gets the measured limit. The histogram `alerts.source.request.duration` holds the time of each request that went to its server, with its outcome, and the gauge `alerts.source.request.limit` holds the limit in force.

The observer of the requests gives the other signals (`requestSignals` of the runtime):

- The counter `alerts.source.requests` counts each request that ended, by source and outcome. Its attribute `alerts.request.sent` is false for a request that did not go to its server.
- The histogram `alerts.source.request.wait` holds the wait of each request for the pace and the rest of its host.
- The log record `alerts.source.request.fault` tells of a caller function that threw. The request goes on without that function.

The route `GET /hosts` gives the hosts of the sources that rest after a failure. Each line has the host, the end of the rest, and the kind and the message of the failure. No request goes to such a host before the end of its rest.

A gate holds the count of the canary failures of each source on recorded ages (`packages/runtime/src/canary-rate.test.ts`). It replays each record with the judge and the window of the runtime, and it fails when a source has more failures than the bound of its record. The script `packages/runtime/scripts/canary-rates.ts` prints the rate of each source from the file of the ages of a copy. With `--out`, it writes the records of the gate.

The health is a pure fold. `observeFetch` adds one record, and `advanceHealth` moves the time. Each step gives the changes of state as transitions, and the time of its next timer in `wakeAt`. A replay of the transitions against the document finds each change that the document does not permit. Tests replay random records, and compare each state with a direct calculation from the records.

A source that is down is a system report. The section [System reports](#system-reports) tells the rules.

The system uses two kinds of independence, and keeps them apart:

- **Independence for coverage** asks: "can one fault stop both sources?" Two sources are independent when their `dependsOn` sets have no shared domain. The NWS API and the NOAA Weather Radio are independent: one comes from a provider on the internet, and the other comes from a transmitter.
- **Independence for corroboration** asks: "are these two witnesses, or one witness twice?" Two sources are independent when their `origins` differ. A news story that repeats an NWS warning is not a second witness.

The cell is the copy of the system on one machine. Its internet link, its DNS resolver, its power and its receivers are common to each of its sources. A source that uses `internet` also uses `dns`. So a source names them in `uses`, not in `dependsOn`. Else each internet source falls into one group, and the coverage cannot tell two providers apart.

`coverage(input, policy)` gives the coverage of each kind at each place. It is a pure calculation on the descriptors, the health of the sources and the places.

- A source counts when its health is in `policy.up`. The first policy counts `healthy` and `slow`. A source with no health is `unknown`.
- A source covers a kind when one of its prefixes has the kind. A source of a part of the kind does not count.
- A source with `exact: true` covers only the codes of its list. It does not cover a code below them.
- The runtime examines the kinds of `coverageKinds`: each code that a source of the configuration claims, and each code of `DANGER_TO_LIFE_CODES`. The second list has each code at or below a kind of `LIFE_SAFETY_KINDS`. Thus a kind of danger to life that no source claims is a gap, and the health shows it.
- A source with no exact list can claim a prefix, for example `met`. With codes below it in the list, the prefix has a row only at a place that such a source covers. At each other place, the codes show the gaps.
- A source covers a place when its coverage is `global`, or when a code of its coverage holds a code of the place (`regionContains`).
- With `containing`, the coverage adds the codes of the regions that hold each code of the place, and then their codes. The runtime gives `containingCodes` of the NWS format. A zone, a fire zone or a county gets its state (`state`) and its country (`iso3166`), and a county gets the code of the other system. A territory gets its own country code, not `US`. A marine zone gets only its code of the other system: `GMZ650` and `077650` are one zone. It gets no state and no country. Thus a place with only a zone code has no false gap.
- A SAME code of a part of a county does not hold the full county. This rule errs on the safe side for the coverage: a source of a part does not hide a gap.
- A shape of the coverage covers a place when the shape contains the position of the place. The buffer does not count, as for the codes.
- A shape covers no place with no position. A shape that `@mark1russell7/geo` refuses covers no place, so the coverage shows a gap.

The coverage has these parts:

- `independent`: the smallest count of outside failure domains whose faults stop each source of the kind that is up. At 2 or more, no single outside fault stops the coverage. The policy asks for 2 or more for each life-safety kind, none for a kind of context, and 1 for each other kind. A smaller count is a system report: `urgent` for a life-safety kind after its hold time, and `life-safety` at zero during a watch or a warning at the place.
- `faults`: the domains of that smallest set. The report names them. A source with no domain in `dependsOn` gets its own domain `source:<id>`.
- `proven`: the search of the smallest set ended. The count is a minimum hitting set, and `minimumHittingSet` of `@mark1russell7/collections/graph` calculates it exactly. When the search passes its budget, `proven` is false, and `coverageShort` gives true. A count that the search did not prove is not a pass.
- `commonResources`: the cell resources that each of these sources uses. One fault of one of them stops all of these sources in this cell. The radio input and a second cell remove these common faults. The blindness formula of the design study uses them as the shared fault `c`.

### System reports

`systemReports(lines, snapshot, at)` makes the reports of the core. Each source in `DOWN_STATES` (`failing`, `silent` and `changed`) is a condition. Each coverage that `coverageShort` finds is a condition. Each stage of the quota of a channel and each stage of the balance of a provider account is a condition. Each condition is a line of CAP reports with the status `system` and the source `system`:

- The start of a condition gives an `alert`.
- A change of its facts gives an `update`. The update references the last key of the line. A new count in the reason of the health is not a fact, so it gives no update.
- The end of the condition gives a `cancel`, an all clear. A later start gives a new line, because the level already sent of a line only grows.
- The state of the fold is data: the open lines and the count of the reports. An equal snapshot gives no report.
- Tests hold the open lines against the conditions over random snapshots, and through the merge.

Each report has an observation: the canonical JSON of its facts. The log keeps it, as it keeps the observations of the sources.

A health report has no area. Its subject is `{ system: "alerts.source", id: <source id> }`. So it goes only to a person who watches that subject in `PersonWatch.subjects`. Its kind is `system.health.<state>`, and it gets `notice` at most. The health of a source whose kinds are all kinds of context has the severity `minor` and the urgency `future`. So it gets `digest` at most. Each other health report also gets `digest` in its hold time. See "The hold times of the notices of the system".

The health line of a source that comes back stays open for its clear time. Thus a source that flaps gives one incident, not one incident for each flap.

- The clear time is `max(floor, fetches × interval)`. The field `sourceClear` of the configuration gives `floor` and `fetches`, and the defaults are 15 minutes and 3.
- While the source is up for less than its clear time, the line keeps its down state, and no report goes. A new down state in that time gives an `update`.
- At the clear time, the line ends with a `cancel`. The runtime wakes at that time (`sourceClearAt`), also when no fetch is due.
- A source that leaves the configuration ends its line at once. A `slow` or `unknown` state keeps an open line and starts no line.
- The policy `{ floor: 0, fetches: 0 }` ends the line at the first state that is up.

A coverage report has the area of the watched place, `{ type: "place", place }`. So it goes to each person who watches that place. Its kind is `system.coverage.<kind>`. Its severity and urgency come from the gap:

| Gap | Severity, urgency | Life-safety kind | Other kind |
| --- | --- | --- | --- |
| No independent source during a watch or a warning of the kind at the place | `extreme`, `immediate` | `life-safety` | `notice` |
| Fewer independent sources than the policy needs, during a threat of the kind or after the hold time | `severe`, `expected` | `urgent` | `notice` |
| The same gap in its hold time, with no threat of the kind | `minor`, `future` | `digest` | `digest` |
| A count that the search did not prove | `moderate`, `expected` | `notice` | `notice` |

The snapshot option `coverageGroups` puts the gaps of one place in groups, and the runtime uses it. One fault of the network then gives a small number of messages, not one message for each kind.

- The gaps of danger to life of one grade are one line with the kind `system.coverage.life-safety` (`LIFE_COVERAGE_KIND`). Its text names each kind and the faults that stop its sources. It has the level of the gap of one such kind.
- A gap that is `extreme` keeps its own line. Thus the loss of all the sources during a threat is always one message of its own.
- A gap with no known start is in a line of its own group. Such a gap comes from the configuration, not from a fault.
- A kind stays in its open line while its grade stays the same.
- The loss of the last source of a kind of danger to life is the exception (`coverageStops`). After the hold time, such a kind goes to a new line with a new message. Thus a person who acknowledged a smaller gap hears that no source is up.
- A rule or a mute for `system.coverage.<kind>` matches only a line of that one kind. To match also a line of more kinds, name `system.coverage.life-safety` or `system.coverage`.

A gap with no threat has a hold time, because a short loss of the line of a host fails two reads and then ends. On 2026-12-30, three such losses ended after approximately one minute each.

- The hold time is the field `coverageHold` of the configuration, in milliseconds. The default is 5 minutes (`DEFAULT_COVERAGE_HOLD`), five times the length of these losses. At 0, a gap has no hold time.
- This time is for a gap with no source that is up. While one source is up, the system can still warn. Then the runtime uses the hold time of the rules of the system: 1 hour.
- When the last source of such a gap stops, the hold time of 5 minutes starts at that stop. The facts of the line have it in the field `stopped`.
- In the hold time, the line is in the log, and it sends no push. After the hold time, an `update` makes the line `severe`. The runtime wakes at that time (`coverageHoldAt`), also when no fetch is due.
- The hold time starts at the first failed read (`downSince`), not at the read that makes the source `failing`. With more sources than the policy needs, it starts at the fault that made the count too small (`coverageLosses`).
- A gap with no known start is a gap of the configuration. Its hold time starts at its first snapshot.
- The facts of the line have the start in the field `since`. Thus a restart does not start the hold time again.
- A threat of the kind at the place ends the hold time at once. A line that told of its gap gets no new hold time.
- A source that comes back ends the gap. Its next gap gets a new hold time.
- A source with an interval of the hold time or more is `failing` only after the hold time. Then its two failed reads are that far apart, and its gap is `severe` at once.
- The counter `alerts.coverage.reports` counts the coverage reports by their state: `held`, `severe`, `unproven` or `ended`. One gap can give more than one report. The counter names no kind and no place.

A quota report has no area. Its subject is `{ system: "alerts.channel", id: <channel id> }`. Its kind is `system.quota.<stage>`, and it gets `notice` at most. `quotaStages` gives the stages that a quota reached, and each stage is one line:

| Stage | Condition | Severity, urgency |
| --- | --- | --- |
| `low` | 2 reserves of units or fewer left in the window | `moderate`, `expected` |
| `reserve` | The reserve or fewer left. The channel sends only `life-safety`. | `severe`, `expected` |
| `spent` | The provider refuses each message | `severe`, `immediate` |

- The facts of a line are the channel, the stage and the end of the window. A new count gives no update. Thus each stage gives one alert in a window.
- The message of the line `reserve` has `useReserve`. The channel sends it from the reserve, one time in each window (`PUSHOVER_RESERVE_NOTICES`). Else the reserve stops the message that tells of it.
- A snapshot with no quotas keeps each open line of a quota. Thus a failed read of a count ends no line.
- A quota can name its units with `unit`. The cap of the spend of a paid account counts `cents` (`spendQuota` of the runtime).
- `spendGates` of the runtime gives two gates of one cap, on one count. The gate of `life-safety` has no reserve. Thus only `life-safety` uses the reserve.

A balance report has no area. Its subjects are `{ system: "alerts.channel", id: <channel id> }` for each channel that the account pays for. Its kind is `system.balance.<stage>`, and it gets `notice` at most. `balanceStages` gives the stages of a `ProviderBalance` at a time, and each stage is one line:

| Stage | Condition | Severity, urgency |
| --- | --- | --- |
| `low` | The last read is below a floor. Each floor is its own line. | `moderate`, `expected` |
| `empty` | The last read is 0 or less. The provider refuses each paid message. | `severe`, `immediate` |
| `unread` | No read passed for the maximum age or longer (`balanceUnreadAt`) | `moderate`, `expected` |

- The facts of a line are the provider, the stage and the floor of a line `low`. A new balance gives no update.
- A spend entry gives one floor or a list of floors, for example `[10, 3]`. One floor is a list of one floor (`balanceFloors`).
- Each floor above the last read gives one line `low`: `balance/<provider>/low/<floor>`. Thus each floor gives one alert.
- Money above a floor cancels the line of that floor. `balanceFloorsBelow` gives the floors above the read, from the highest.
- `low` and `empty` come from the last read that passed, also when the read is old. A read that passes ends `unread`.
- A snapshot with no balances keeps each open line of a balance.
- With two copies, only one copy reports `low` and `empty` (see "The facts of a shared account"). Each copy reports its own `unread`.
- The runtime gives `balanceWatch` for each account. Each pass checks each watch, and a watch reads once a day. A failed read tries again after one hour.
- The time of the next read and the time of `unread` are timers of the pass.

A use report (AL-111) tells the use of a hard limit of a paid provider account in a month. An example is a budget that stops the paid minutes of a CI provider. A use report has no area. Its subject is `{ system: "alerts.limit", id: <limit id> }` (`LIMIT_SUBJECT`). Its kind is `system.use.<stage>`, and it gets `notice` at most. `useStages` gives the stages of a `LimitUse` at a time:

| Stage | Condition | Severity, urgency |
| --- | --- | --- |
| `level` | The used share of the last read reached a level. Each level is its own line. | `moderate`, `expected` |
| `unread` | No read passed for the maximum age or longer (`useUnreadAt`) | `moderate`, `expected` |
| `token` | The token of the reads ends in 14 days or less (`useTokenNoticeAt`) | `moderate`, `expected` |

- The reader gives the level of a read (`LimitUseRead.level`). The rule of the levels has its home outside the core.
- Each level up to the level of the read gives one line: `use/<limit>/level/<level>/<month>`. `useLevelsReached` gives them.
- Thus each level gives one alert in a month. A larger amount at the same level gives no update.
- The month is in the name of a line. Thus a level of the next month is a new alert, also when no read saw the start of the month.
- A read below each level ends each line `level`. A read that passes ends `unread`.
- A snapshot with no uses keeps each open line of a use.
- A use with no read keeps its open lines `level`. After a restart, the first read comes later. Thus a restart sends nothing.
- The runtime gives `limitWatch` for each entry of `limits`. A watch reads once a day. A failed read tries again after one hour.
- With two copies, only one copy reports `level` (see "The facts of a shared account"). Each copy reports its own `unread` and `token`.
- GitHub tells the end of the token in a header of each reply. The read gives the name of the key and the end (`LimitUseRead.token`), and no value of the token (AL-231).
- Limits with one token have one line: `use-token/<key>`. The days that pass give no update. A read with a later end ends the line.
- After a restart, an open line of a token stays open until each limit has a read. The time of the stage `token` is a timer of the pass.
- A token with no end gives no line. A person gets the use reports only when the person watches `{ system: "alerts.limit" }`.

A joint report (AL-148) tells the joint down time of the copies: the time in a window in which no copy could tell the person. A joint report has no area. Its subject is `{ system: "alerts.copy", id: "all" }` (`COPY_SUBJECT`). Its kind is `system.joint.<stage>`, and it gets `notice` at most. `jointStages` gives the stages of a `JointDown` at a time:

| Stage | Condition | Severity, urgency |
| --- | --- | --- |
| `over` | The joint down time of the last read is longer than the limit | `moderate`, `expected` |
| `unread` | No read passed for the maximum age or longer (`jointUnreadAt`) | `moderate`, `expected` |

- The target is 0.999 of each 7 days in which some copy can tell the person. Thus the limit is 10 minutes of joint down time in 7 days.
- The headline of `over` gives the down time and the up share of the window (AL-261). The script `measure-uptime.ts` gives the same share.
- The copies share the loud check of Healthchecks.io (see "The outside heartbeat"). It gets only success pings. Thus it is down only when no copy can tell the person.
- The runtime reads the flips of the loud check with the management API, once in each hour (`JOINT_EVERY`). A failed read tries again after 15 minutes.
- A down span starts at its down flip less the period and the grace of the check. It ends at the next up flip, or at the read. The window clips it.
- The request gets all the flips of the check. The state at the start of the window is the state after the last flip before it. With no such flip, the check is new and was not down. With no flip, it is the state of the check.
- A new sum over the limit gives no update. A read with a sum of the limit or less ends `over`. A read that passes ends `unread`.
- A watch with no read keeps its open line `over`. Thus a restart sends nothing. A snapshot with no field `joint` keeps each open line.
- The value `null` of `joint` tells that the copy has no watch. Then each open line ends.
- The runtime has a watch only when `secrets.env` has `HEALTHCHECKS_API_KEY` and `HEALTHCHECKS_LOUD_PING_URL`. With no key, it has no watch and no line.
- With two copies, only one copy reports `over` (see "The facts of a shared account"). Each copy reports its own `unread`.
- A message names no key, no ping URL and no id of a check. The health route shows the read as `joint down time`.
- A person gets the joint reports only when the person watches `{ system: "alerts.copy" }`.

The history of the up time stays in the log of each copy (AL-261). Healthchecks.io keeps the flips of a check for a short time only.

- Each read that passes gives the up share of 24 hours, 3 days and 7 days (`uptimeWindows`). Each window has the rules of the joint down time.
- The pass writes one event `flip` for each flip of the 7 days. Its id is `flip:joint:<time of the flip>:<up|down>`. Thus each copy keeps one event for each flip.
- The pass writes one event `uptime` for each read, with the share, the down time and the count of the spans of each window.
- The fold changes only the time of the state for these events. Thus they need no new version of the fold.
- The first check of each copy gets the same events (AL-303). The name of the check is the id of the copy, for example `flip:home:<time of the flip>:<up|down>`. The read uses the key of the management API and the ping URL of that check. A copy with the id `joint` gets no such read.
- Each event of the up time also goes to the log export as `alerts.uptime.flip` or `alerts.uptime.window`, with the attribute `alerts.check` (AL-262). Thus the sink has the up time of the shared check and of each copy.
- A build before AL-261 does not know these types. Thus after the first deploy with them, the watch of the swap does not swap back.
- The script `scripts/measure-uptime.ts` gives the shares of each check of `secrets.env`. It gives the exit code 1 when the joint down time of 7 days is longer than the limit.

The ledger of the gaps tells why a check was down. A gap is one down span of the shared check or of the first check of the copy. The module `gap-ledger.ts` of the runtime makes the ledger from the event log of the copy:

- The procedure `alerts.uptime.gaps` gives it: `POST /tell/alerts.uptime/gaps`, on the listener of the intake of the operator. Only the token of `tell.token` gets it. The function `uptimeGapsCall` calls it.
- The input is `{ days }`, from 1 to 90. The default is 30. A copy with no key of the management API has no such procedure, because its log has no flips.
- The cause `stopped` is a time with no run: from the last fetch round to the next start, and then the wait of the pings. The shared check waits for `LOUD_STEADY`, and the first check waits for `END_GROUP` at most.
- The cause `asleep` is a forward step of the wall clock longer than the poll period. The cause `blocked` is a block of the event loop longer than the poll period (`hostSleeps`).
- The cause `stalled` is a time with no fetch round and with no start, sleep or block in it.
- The cause `offline` is a time in which each fetch failed. The ledger takes 12 samples of the fetches of a gap, and only for a gap that the other facts do not explain.
- The cause `refused` is a refused send of a kind that is a fault, up to the next try of the send or the next delivery on the channel. For the shared check, a channel that reaches only a machine does not count.
- Each cause has the time of the gap that its facts cover. The cause of a gap is the one with the longest time.
- A gap has the cause `unknown` when all the facts cover less than half of it. Thus the ledger does not hide a gap with no known cause.
- For each check, `byCause` has the count and the down time of the gaps of each cause. Thus the largest cause of the down time is the first entry.
- The facts are those of one copy. The shared check goes down only when no copy sends a success ping. Thus ask each copy for its ledger of the same gap.
- A check has at most its last 100 gaps in the ledger, and `older` counts the others.
- The start of a runtime loads only `gap-ledger-call.ts`, which holds the procedure. The first call loads `gap-ledger.ts` with the range sets. The test `start-graph.test.ts` holds that.
- The span, the log record and the histogram `rpc.server.call.duration` have the outcome in `alerts.uptime.gaps.outcome`. The span and the log record also have the counts `alerts.uptime.gaps.count` and `alerts.uptime.gaps.unknown`.

A measure of a change (AL-148) reads a fixed window after the change. `jointWindowRead` gives this read, and `measure-uptime.ts --from --to` prints it.

- The counted time is the window less the spans of `--exclude`, for example the deploy spans of a copy. A down span counts only in the counted time.
- The shared check gives the joint down share. The check of each copy gives its own down share.
- Copies with no shared cause have a joint down share equal to the product of the copy shares. The excess is the joint down share less the product.
- Each share has a 95% bootstrap interval over the days of the window. The down hours of one day stay in one block.
- The span sums use the range sets of `@mark1russell7/collections`.
- The script gives the exit code 1 when the joint down share is above the share of the target: 10 minutes in 7 days.

A drift report (AL-139) tells that a copy host does not agree with its code, or that its daily check cannot read. A drift report has no area. Its subject is `{ system: "alerts.copy", id: <name of the check> }` (`COPY_SUBJECT`). Its kind is `system.drift.<stage>`, and it gets `notice` at most. `driftStages` gives the stages of a `DriftCheck` at a time:

| Stage | Condition | Severity, urgency |
| --- | --- | --- |
| `changed` | The last read that passed found one change or more | `moderate`, `expected` |
| `unread` | No read passed for the maximum age or longer (`driftUnreadAt`) | `moderate`, `expected` |

- Each entry of the field `drift.commands` of `copy.json` gives one check: a name, a kind and an `argv`. The runtime starts the program with no shell.
- The checks are a setting of each copy, because an `argv` has the paths and the programs of one host. A mirror does not take them (`configFrom`).
- `config.json` and the parts do not have the field `drift`. The schema refuses it.
- The kind `setup` is a setup check in check mode. It exits with 0, and each line `check: <step>: <reason>` is a change. Another exit code is a failed read.
- The kind `tofu` is a plan with `-detailed-exitcode`. The exit code 0 tells no change, and 2 tells a change. Another exit code is a failed read.
- The runtime starts each command one time in each day (`DRIFT_EVERY`). A failed read tries again after 1 hour. A command has a limit of 5 minutes.
- The commands run one at a time, after the check of the pass. The pass does not wait for them, because a pass must end within its limit.
- A read keeps the count of the changes, and the names that have only letters, digits, `.`, `_` and `-`. It keeps no other output of the command.
- The headline names the check and its first 10 changes. The parameter `steps` holds each name of the read, up to 50.
- A new list of changes gives an update. A read with no change ends `changed`. A read that passes ends `unread`. The maximum age is 2 days.
- A check with no read keeps its open line `changed`. Thus a restart sends nothing. A snapshot with no field `drift` keeps each open line.
- The value `null` of `drift` tells that the copy has no drift check. Then each open line ends. A check that leaves `copy.json` ends its lines.
- Each copy reports the stages of its own checks, `changed` and `unread`. Give a different name to the check of each host.
- A copy that runs a stage with a commit has one more check, `commits-behind-main` (`code-age.ts`), also with no field `drift`. It tells a copy whose code is old.
- That check counts the commits of `main` after the commit of the copy, with the public compare of the GitHub API and no key. Below 100 commits it gives no change.
- Its change names the highest level that the count reached: 100, 200, 400 or 800 commits. Thus a new commit in the same level gives no new notice.
- A message of a failed read names the check. It holds no argument and no output. The health route shows each read as `drift of <name>`.
- A person gets the drift reports only when the person watches `{ system: "alerts.copy" }`.

A redundancy report (AL-90) tells that a function of the alert chain lost a path. An example is the push to a person when the carriers of the texts are down. A redundancy report has no area. Its subject is `{ system: "alerts.function", id: <part id> }` (`FUNCTION_SUBJECT`). Its kind is `system.redundancy.<stage>`, and it gets `notice` at most. The runtime gives a `RedundancyState` for each function from the open incidents of its parts. `redundancyStage` gives its stage:

| Stage | Condition | Severity, urgency |
| --- | --- | --- |
| `single` | The function works, and it has a new single point of failure: a part that alone stops it with the down parts, and not with no part down | `moderate`, `expected` |
| `stopped` | The down parts stop the function | `severe`, `immediate` |

- Each stage of each function is its own line: `redundancy/<part>/<stage>`. A function that stops ends its line `single` and opens `stopped`.
- The facts of a line are the function, the stage and the points. A new down part that leaves the same points gives no update.
- A function with its full redundancy ends each line. A snapshot with no list keeps each open line of a function.
- A person gets the redundancy reports only when the person watches `{ system: "alerts.function" }`.
- The gauge `alerts.chain.paths` gives the count of the independent paths of each function: the smallest count of failures that stops it. A part that each path needs makes the count 1, and a stopped function has the count 0.

A clock report has no area. Its subject is `{ system: "alerts.clock", id: "wall" }`. Its kind is `system.clock.step`, with the severity `minor` and the urgency `past`. Thus it gets `digest` at most:

- The condition is the latest step of the wall clock in `CLOCK_STEP_WINDOW` (24 hours) before the time of the snapshot (`recentStep`).
- The facts of the line are the time and the size of the step. A second step in the window gives an update.
- The line stays open for the window, thus the next digest shows the step. At the end of the window, the line ends with a cancel.
- The headline gives the direction and the size of the step, in whole hours, minutes or seconds (`stepSizeText`).

A log report has no area. Its subject is `{ system: "alerts.log", id: "runtime" }`. Its kind is `system.log.recovered`:

- The condition is the latest recovery of the log in `LOG_RECOVERY_WINDOW` (24 hours) before the time of the snapshot (`recentRecovery`).
- When the salvage read each part of the broken file, the severity is `minor` and the urgency is `past`. Thus it gets `digest` at most.
- When the salvage could not read each part, the severity is `moderate` and the urgency is `expected`. Thus it gets `notice` at most.
- The facts of the line are the time, the quarantine folder, the counts and the flag `whole`. A second recovery in the window gives an update.
- The line stays open for the window. At the end of the window, the line ends with a cancel.
- The description names the quarantine folder and the count of the kept events.

A store report has no area. Its kind is `system.store.empty` (AL-86), with the severity `moderate` and the urgency `expected`. Thus it gets `notice` at most:

- The runtime gives a `StoreFill` for each family of each store: the count of its entries, the start of the instance and the window.
- The window is `STORE_FILL_WINDOW` (60 minutes). The store of shapes has the families `county`, `forecast` and `fire`.
- The condition is a family with no entry at the end of its window (`storeEmptyAt`). The end of the window is a timer of the pass.
- The subjects are `{ system: "alerts.store", id: "<store>/<family>" }` (`STORE_SUBJECT`) and each source that feeds the store.
- Thus a person who watches a source of the store gets the report. The sources of the store of shapes are the sources of the NWS API.
- The facts of the line are the store and the family. A restart gives a new start, and an open line stays open while the family has no entry.
- The first entry of the family ends the line with a cancel. A snapshot with no list of stores keeps each open line of a store.
- A store that gets no turn after a start, as a refresh that waits for the good start, fails the check.

The merge state of the runtime has a bound of reports (AL-145). Each report stays in the memory while its incident is live. A flood of new reports thus fills the heap. The default bound is `REPORT_LIMIT` (10,000 reports), and the field `reportLimit` of the configuration replaces it:

- A report and its parts take approximately 9 to 11 kB of the heap. A pass also makes a route of approximately 1.2 kB for each live incident and each person.
- With 10 persons, 10,000 reports take approximately 230 MB at the peak of a pass. That is less than half of the heap of a host with 1 GB.
- The fetch step asks for the admission of each new observation (`admit` of `fetchStep`). The count includes the system reports.
- At the bound, a new observation goes in only when one of its reports has priority (`keepsAtBound`). A report with priority is an update or a cancel, a report for named persons, or a report at a watched place (`matchPlaces`).
- Thus a full state keeps out only the new reports of other areas. The delivery sends those reports to no person.
- A refused observation does not go into the log. It stays new, thus a later fetch gives it again, and it goes in when the state has space.
- The bound does not refuse an import from another copy, a system report or a fold of the log at a start.

A bound report has no area. Its kind is `system.store.full`, with the severity `moderate` and the urgency `expected`. Thus it gets `notice` at most:

- The runtime gives a `StoreBound` with the store `state`, the family `reports`, the count of the entries, the bound and the count of the waiting observations.
- The condition is a count at the bound, or a waiting observation (`atBound`). The line is `bound/<store>/<family>`.
- The subjects are the store (`STORE_SUBJECT`) and each source with a waiting observation at the open of the line.
- The facts of the line are the store and the family. A change of the counts alone gives no update.
- A count below the bound with no waiting observation ends the line with a cancel. A snapshot with no list of bounds keeps each open line of a bound.

The heap of a start grows with the count of the routes (AL-154). A route is one live incident for one person. The runtime tells when the count reaches a limit:

- Each start keeps about 183 B of heap for each route, and its peak memory grows by 2.6 to 3.1 kB for each route.
- The laws of capacity (CAP-67) fit the start up to 11,000 routes on a host with 1 GB. Each start at 100,000 routes filled the heap of 556 MB.
- The default limit is `ROUTE_LIMIT` (40,000 routes), and the runtime option `routeLimit` replaces it.
- Capacity CAP-99 measured the start on a host with 1 GB and a heap of 556 MB. Each start was ready at 40,000 routes, 19 of 20 at 70,000, and no start at 100,000.
- CAP-108 measures the limit of a host with a larger heap.
- Each instance takes its limit from its heap limit (AL-249). The input is `heap_size_limit` of V8 in the process of the copy, not the memory of the host.
- The limit is the `hold` of the highest point of the capacity line with a `ceiling` at the heap limit or less. The line has no slope between two points.
- The points come from the file `limits/alerts-routes.line.json` of the package `@mark1russell7/capacity` (AL-258). A new measure comes as a new version of the package.
- The file `limits/alerts-scale.line.json` of the same package gives the holds of one copy: the persons, the transit feeds and the open incidents on each measured instance (AL-170).
- The configuration check compares the persons and the feeds with the largest measured instance that fits in the host. The start also compares the open incidents.
- A level above its hold gives a warning with the resource that ends first. The warning stops nothing.
- Each start writes one line with the heap limit in bytes and the route line. The owner sends the bytes to capacity.
- A heap limit below the lowest point keeps `ROUTE_LIMIT`, with no measurement. Its line is a warning, and the start continues.
- The runtime counts the routes of each delivery step. The view of the next pass gives a `RouteLoad` with the count and the limit.

A route report has no area. Its kind is `system.store.routes`, with the severity `moderate` and the urgency `expected`. Thus it gets `notice` at most:

- The condition is a count at the limit or more. The line is `routes/delivery`, and its subject is the store `delivery/routes` (`STORE_SUBJECT`).
- The facts of the line are the store and the family. A change of the count alone gives no update.
- The line only tells. Each route still sends.
- The copies count the routes from the same log. Thus only the copy that reports the shared facts (`reportsShared`) opens and ends the line.
- A count below the limit ends the line with a cancel. A snapshot with no count keeps the open line, as after a restart before its first delivery step.

A copy report has no area. Its subject is `{ system: "alerts.copy", id: <copy id> }` (`COPY_SUBJECT`). Its kind is `system.copy.<stage>`, with the severity `moderate` and the urgency `expected`. Thus it gets `notice` at most. `copyStages` gives the stages of a `CopyWatch` at a time, and each stage is one line:

| Stage | Condition |
| --- | --- |
| `skew` | The clocks of the two copies differed by more than `skewLimit` at the last read |
| `config` | The other copy had a different hash of the configuration at the last read |
| `unread` | No read passed for the maximum age or longer (`copyUnreadAt`) |
| `unsteady` | The copy is not steady for `COPY_STEADY_LIMIT` (20 minutes) or longer (`copyUnsteadyAt`) |
| `memory` | The free memory of the host of the copy is under its floor for `MEMORY_LOW_LIMIT` (5 minutes) or longer (`copyMemoryAt`) |

- The facts of a line are the copy and the stage. A new difference or a new age gives no update.
- `skew` and `config` come from the last read that passed, also when the read is old. A read that passes ends `unread`.
- A snapshot with no copies keeps each open line of a copy.
- The times of `unread` and `unsteady` are timers of the pass.

A copy that starts again and again is not steady (AL-108). It answers the exchange in each try, and it stops after each try.

- The answer of the exchange tells if the copy is steady (`steady`). The passes of a steady start span `LOUD_STEADY` (5 minutes) or more, as for the first success to the loud check.
- The watch keeps the first read that tells that the copy is not steady (`CopyWatch.unsteadySince`). A failed read keeps it, and a steady read ends it.
- The limit is longer than a normal start: the longest ready window (10 minutes) and the steady wait, plus 5 minutes.
- An open line `unread` of a copy that is not steady stays open at a read that passes. Thus the line opens one time, not at each stop of the copy.
- An open line `unsteady` stays open over a restart of this copy, until the first steady read.
- A copy of an older build tells nothing. Its watch has no `unsteadySince`, and a read that passes ends `unread` as before.
- On 2026-11-21, a copy made 125 starts. The line `unread` of the other copy opened at each stop and ended at each start, and no line told of the loop.

A copy tells the free memory of its host to the other copies (AL-312). A small host can swap and stop its copy at the liveness check.

- The answer of the exchange gives the last `MemAvailable` of the host and its floor (`memory`). A copy of an older build gives none.
- The floor comes from the series `memory-available-bytes` of the copy in the store of the readings (`hostMemoryFloor`).
- The floor is the 0.01 quantile of the last 8 days without the last day, minus 2 standard deviations, and 0 or more. A history shorter than 7 days gives no floor.
- The last day does not teach the floor (`HOST_FLOOR_HOLD`). Thus a low memory that lasts does not lower its floor and end its own warning. A new normal level teaches the floor after one day.
- The copy calculates the floor again once an hour, not at each read.
- With `OTEL_METRIC_QUERY_URL` and the export of the metrics, the series is in the metric store, and the store of the readings gets none.
  - The copy reads that store with the range query of Prometheus, one point for each 5 minutes (`host-sink.ts`). The attribute `alerts.copy` keeps the copies apart.
  - The metric store must keep its points for 9 days or more. With a shorter history, the floor comes from the old readings of the copy, then there is no floor.
  - A failed read keeps the last floor until the next hour.
- The watch keeps the first read under the floor (`CopyWatch.memoryLowSince`). A read at or above the floor, or with no floor, ends it. A failed read keeps it.
- The facts of the line are the copy and the stage. A new value of the free memory gives no update.

A copy can write the measured chances of the parts of a joined stack one time in each week (`chances-job.ts`).

- The private file `chances.json` turns the read on. Its fields are `joined` (the path of the stack), `days` (the window) and `nwr` (a call sign).
- The file `chances-read.json` holds the low end of the 95% Wilson interval of each part, with its successes and its trials.
- The parts `phone:<person>` and `person:<person>` come from the life-safety messages and their acknowledgments (`chances-reach.ts`). The file holds them only when the joined stack names the person.
- A phone is good when an acknowledgment came through a message in one day. A person is good when that acknowledgment came in 10 minutes. Thus the product of the two chances is the share in time.
- The part `source:nwr` comes from one read of the NWR outage list each day (`nwr-outages.ts`). A read that fails or that the parser does not know is no trial.

A copy that deploys tells the other copies (AL-208). A copy that stages is up and steady, but it stops soon.

- Each command of `deploy.ts` that takes the deploy lock writes the deploy mark `deploying.json` in the host folder. Its end is 1 hour after the take of the lock.
- At the release of the lock, the end moves to 2 minutes later. Thus the mark also covers a restart after a swap.
- The answer of the exchange gives the end of the mark (`deployUntil`) while the mark did not end. The watch keeps it on its own clock (`CopyWatch.deployUntil`), and `GET /status` gives it.
- A deploy does not stop its runtime while another copy has a mark that did not end.
- Before that check, the deploy waits for a read of each other copy that started after its own mark. Thus two deploys that start at about the same time both refuse, and no deploy stops two copies.

Each start of a copy tells the end of its last run to the other copies (AL-222). A small host can have no room for a read over ssh.

- The start reads the last 64 KiB of the log of the program, `host/logs/runtime.log`, before its first line. It writes one line `The last run: ...`.
- The facts are the time of the last line with a time, the last line, and a block of the event loop that did not end.
- A line of the watch of long blocks (AL-119) with no later line of the runtime is a block that did not end. A liveness stop in a block gives it.
- The fields of a message, for example the trace ids of its span, are not the last line. The last line is the message before them.
- The supervisor writes its notes about the runtime into the log of the runtime. A note does not end a block, and it does not change the time of the last line.
- A note at the level warn or error after the last line of the runtime tells the stop. Then that note is the last line.
- The answer of the exchange gives the facts with the time of the start (`lastEnd`). The read keeps them on the clock of that copy (`CopyRead.lastEnd`), and `GET /health` gives them.
- A copy of an older build tells nothing. Its read has no `lastEnd`.

An account can stop the billing of a copy host at a spend limit. Then the host stops, and the line `unread` of the copy names the billing stop (AL-70).

- The field `billing` of a peer in `copy.json` names a command: `argv`, a JSON `field` and the values of a stop (`stoppedWhen`). It names no provider.
- The runtime starts the program with no shell, only when the copy reaches `unread`. One read passes in each down time of the copy.
- A failed read tries again after 5 minutes, then after two times as long, up to 1 hour. A read has a limit of 1 minute.
- The program prints one JSON value. The field is a path of names with dots between them. A value in `stoppedWhen` is `stopped`, and each other text, number or boolean is `on`.
- A failed command, a time out, a bad JSON value or a missing field is `unread`. The message holds no argument and no output.
- The pass does not wait for the read. Thus the alert of the line goes out at once with the text of a down copy.
- The billing state goes into `CopyWatch.billing` and into the parameter `billing` of the line. `stopped` and `unread` are facts of the line, thus each gives an update.
- `stopped` names the billing stop in the headline. `unread` adds that the billing state is unread. `on` keeps the text of a down copy.
- A read of the copy that passes ends the down time and its billing state. The health route shows each read as `billing of <copy>`.

A drill report has no area. Its subject is `{ system: "alerts.drill", id: <drill id> }` (`DRILL_SUBJECT`). Each copy has its own lines, thus the name of a line holds the copy id.

| Line | Kind | Condition | Level |
| --- | --- | --- | --- |
| `drill/<copy>/<id>` | `system.drill.run` | The last run waits for its acknowledgment | `life-safety` (`extreme`, `immediate`) |
| `drill/<copy>/<id>/failed` | `system.drill.failed` | The verdict of the last run is `failed` | `notice` at most |
| `drill/<copy>/<id>/no-start` | `system.drill.failed` | The drill has no next start | `notice` at most |
| `drill/<copy>/<id>/missed` | `system.drill.failed` | The window of the next start after the last run ended with no run | `notice` at most |
| `drill-watch/<copy>/<id>` | `system.drill.failed` | No read of another copy gave the start of its drill in the window (`watchedDrillMiss`) | `notice` at most |

- `DrillSnapshot` gives the copy, the drill and its last run. A drill that is due has a run that starts at the time of the snapshot.
- The facts of the run line are the copy, the drill and the start. An acknowledgment in the time cancels the line.
- At the end of the time, the run line ends, and the failed line opens. A late acknowledgment gives an update of the failed line.
- The next run ends the failed line. A snapshot with no drills keeps each open line of a drill.
- A snapshot with `noStart` opens the line `no-start`, with the reason `no-start`. A next start ends it.
- A snapshot with `missed` opens the line `missed`, with the reason `missed` and the missed start as its onset. The next run ends it.
- `missedDrillAt(drill, runs, at, quiet)` gives the missed start. A late start in the same window is not a miss, and before the first run nothing is missed.
- `drillWatches` gives the drills of the other copies in the watch of this copy. A miss opens the line `drill-watch`, with the reason `unseen` or `no-read`.
- The facts of that line are the copy, the drill, the due start and the reason. A new read gives no update. The next start of the other copy ends the line.
- A watch of the drill with no list of copies has an empty copy part in its name. A snapshot with no watches keeps each open line of a watch.

An exhaustion report has no area. Its subjects are the person (`alerts.person`, `PERSON_SUBJECT`) and the incident (`alerts.incident`, `INCIDENT_SUBJECT`). Only the copy that reports the shared facts makes these lines.

| Line | Kind | Condition | Level |
| --- | --- | --- | --- |
| `exhausted/<person>/<incident>/<episode>/<level>` | `system.escalation.exhausted` | The escalation of the level is exhausted, with no acknowledgment | The level of the escalation |

- The facts of the line are the person, the incident, the episode, the level and the time of the exhaustion. The title is not a fact.
- The headline names the person, the kind and the title of the incident, and the level. The severity and the urgency give the level again.
- An acknowledgment and the end of the incident cancel the line. A snapshot with no list of exhaustions keeps each open line.

A down-channel report has no area. Its subjects are the channel (`alerts.channel`, `CHANNEL_SUBJECT`) and each endpoint of the channel (`ChannelDescriptor.api`). Each copy makes its own lines, because each copy has its own network path. The section on the down channels tells the rules.

| Line | Kind | Condition | Level |
| --- | --- | --- | --- |
| `channel/<copy>/<channel>` | `system.channel.down` | A run of failed calls that opens a line, or an open line with no good call since its onset | `notice` at most |

`latestIn(items, at, window)` gives the latest item in a window before a time. `recentStep` and `recentRecovery` use it.
`threats(incidents, places)` gives the watches and the warnings. A threat is a live incident with the status `actual` at a watched place. Its stage is `watch`, `warning` or absent. A report of the core has the status `system`, so it is not a threat.

The assessment policy holds five system classes, and each class admits only the status `system`. The class `system-drill` holds the drill runs, and it reaches `life-safety`. The class `system-escalation` holds the exhausted escalations, and it also reaches `life-safety`. The class `system-tell` holds the messages of the operator (`system.tell.<class>`, AL-92). It reaches `urgent` at most. A class can name its statuses. Else the statuses of the policy apply. The NWS kinds `system.test` and `system.admin` are not in these classes, so the policy statuses apply to them.

The policy also holds the class `context`. Its kinds are `CONTEXT_KINDS`: the service alerts of public transit, `transport.transit`. Each lookup of its table gives `none`. So no person gets these reports, and the map and the log keep them. A feed of one large network has many alerts each day. The count of its alerts is a reading of an indicator. A policy of the configuration can give the kinds a level.

#### The hold times of the notices of the system

In the first night with phone messages, 2027-01-01, three messages went to the phone. Two told of a fault of one feed that ended after some minutes. One told that the program was blocked for 1.0 second. No message told of a danger. Messages with no use teach a person to ignore the phone.

Thus a notice of the system goes to the daily digest first. It goes to the phone when its fault holds for the time of its rule, or when a warning cannot go out. The rules are data (`DEFAULT_SYSTEM_HOLDS`), and the first rule with a prefix of the kind applies:

| Kinds | Hold time | Reason |
| --- | --- | --- |
| `system.channel`, `system.quota.reserve`, `system.quota.spent`, `system.balance.empty`, `system.limit`, `system.escalation` | 0 | A warning cannot go out, or it did not reach its person. |
| `system.drill`, `system.status`, `system.place`, `system.health.observe-life-safety` | 0 | A person asked for these messages, or they tell of a real warning. |
| `system.redundancy.stopped` | 5 minutes | A function of the alert chain has no path. |
| `system.loop` | 30 seconds of blocks in 1 hour | The supervisor can stop a runtime that is blocked for that time. |
| `system.clock`, `system.log.recovered`, `system.copy.oom` | `digest` | The event is over, thus it never goes to the phone. |
| `system` | 1 hour | Each other fault, for example one feed that is down. |

- The field `systemHolds` of the configuration puts its own rules before these rules. A rule is `{ "kinds": ["system.health"], "hold": 1800000 }`. The value `digest` keeps the notices of the rule away from the phone.
- In the hold time, a report is `minor` and `future`, thus it gets `digest`. Its parameter `hold` (`HOLD_PARAMETER`) has the start of the fault.
- At the end of the hold time, an `update` gives the real severity. The runtime wakes at that time (`holdAt` of the step), also when no fetch is due.
- The facts of the line have the start in the field `hold`. Thus a restart does not start the hold time again.
- The hold time of a source that is down starts at its first failed read. A source that is up again in its clear time stays in the digest, and its next fault gets a new hold time.
- A line that told its real severity before gets no second message.
- A source gets no message of its own while a line of the coverage tells of a loss that the source is a part of. A gap of the configuration or a loss of other sources hides no source.
- Two losses of one start are one fault. When one of them has no source up, the two losses go to the phone in one message after 5 minutes.
- A rule for `system.coverage.life-safety` applies to each kind of danger to life.
- A fault that ends in its hold time is in the next digest, with the words "It ended.".
- The snapshot of `systemReports` takes the rules in the optional field `holds`. Without it, each report has its real severity at once, and only a loss of the coverage has a hold time.
- The counter `alerts.system.reports` counts the reports by their state and the class of their kind. The state is `held`, `told`, `digest` (a notice that is always minor) or `ended`. The counter names no source and no place.

### Lateness across sources

Some sources carry a copy of the messages of another source. FEMA IPAWS carries each NWS warning for Wireless Emergency Alerts. Over 30 days, the public IPAWS feed had 17 gaps of 4 hours or more and one gap of 12.6 hours. So a quiet feed is normal, and the quiet timer of the health cannot show that the source stopped. The check across sources shows it.

- An `Expectation` is data: the source `from`, the source `to` and a `ReportFilter`. For IPAWS, the filter is the status `actual` and the parameter `WEAHandling`.
- The two copies must be in one incident. So the source `to` must give a correlation key of the source `from`, for example the VTEC key.
- `carriages(state, incidents, expectations)` gives one check for each expectation and each message of `from`. A message is the reports of `from` in one incident with one sent time that pass the filter. Its copy is the first report of `to` in the incident with the same sent time. Thus an extension has its own check. The result is a function of the set of reports.
- `delayLimit(delays, { quantile, level })` gives the limit of the delay. It is the distribution-free upper bound of the quantile of the measured delays, from `quantileInterval` of `@mark1russell7/rigor-statistics`. No person sets a time.
- A small sample has no upper bound. Then the expectation has no limit, and the check only measures.
- `decide(checks, expectation, at, limitOf)` gives the record of one expectation: one decision for each check that started by `at`, in the order of the start. The record is a fold over the time.
- The deadline of a check is fixed at its start: `started + limit`, with the limit in force at that time. A later change of the limit does not move it.
- A check is `met` when its copy comes by the deadline, and `missed` when the deadline passes first. A copy after the deadline is a miss. A check before its deadline with no copy is `open`.
- A met check gives its delay to the sample of the delays. A missed check gives its limit, because its delay is only known to be more than the limit. Thus a lag or a backlog of the copies does not raise the limit.
- In the warm-up, no limit is in force. A check is `measured` when its copy comes, and `waiting` before that. A warm-up check is not a miss.
- With the measured rule, each limit after the first limit is at most the first limit. The rank of the bound grows by 1 or less for each sample, and each new sample is at most the limit at its start. Two gates of `lateness.test.ts` hold these rules.
- Thus a lasting rise of the normal delay shows as a lasting late state. A person ends it with a new baseline: an entry `{ id, since }` in the field `expectations` of the configuration.
- The `since` of an `Expectation` starts its record. `lateness` reads only the checks that start at `since` or later. The check of the instance refuses an unknown id and a `since` in the future.
- In normal work, some copies come late and some copies do not come. So one miss is not a proof.
- `missRecord(record)` counts the misses of the past. Only a decided check after a met check is a trial, so a long stop of the source counts as one miss.
- `missLimit(record, level)` gives the count of misses in a row that makes the source late. It is the smallest k with `high ** k <= 1 - level`. `high` is the upper bound of the rate of the misses, from `clopperPearson` of `@mark1russell7/rigor-statistics`. No person sets a count.
- `limitRule({ quantile, level })` gives the measured rule: `delayLimit` for the delay and `missLimit` for the count.
- `lateness(checks, expectations, at, rule)` gives the state of each expectation: `no-limit`, `no-data`, `met` or `late`. The source is late when the misses after the last met check reach the count.
- A lag keeps the source late: each copy after its deadline is a miss. The first met check ends the misses, because it shows that the source carries the reports in time again.
- `wakeAt` is the next deadline of an open check. The runtime starts `lateness` again at that time.
- Each decision calculates the limit again, so the cost is O(n²) for n checks.

A late source has two effects:

- `coverage` does not count it, also when its health state is up. Its fetches pass, but it does not carry the reports. `lateSources` gives the list for `CoverageInput.late`.
- Each late expectation is a line of system reports with the kind `system.health.late`. Its subject is the source `to`, so it goes to the person who watches the sources. Each new miss is a new fact, so it gives an update.

A copy that did not come is not a measure of the delay, because its delay is not known. So a sample from a time when the source was down gives a lower limit of the delay. A lower limit gives more late states, which is the safe side. In normal work, a run of misses that makes the source late comes with a chance of `1 - level` or less.

## The channel contract

Each channel package registers four procedures under `alerts.channel.<id>`, and it can register a fifth, `probe`:

| Procedure | Effects | Rule |
| --- | --- | --- |
| `describe` | none | It gives the `ChannelDescriptor`: the failure domains, the cell resources, the break through Do Not Disturb, the repeats, the kind of acknowledgment and the cost. |
| `send` | writes `network` | It sends one `Message` to one `Address`, with the copy id of this send. When `message.quiet` is true, it uses its silent mode. A failure is `{ ok: false }`. It does not throw. |
| `status` | reads `network` | It gives the state of a receipt: accepted, delivered, acknowledged, expired or failed. |
| `cancel` | writes `network` | It stops the repeats of a message: each copy of a receipt, or one copy by its copy id. It is idempotent. |
| `probe` | reads `network` | It is optional. It makes an authenticated read that sends nothing and costs nothing. A success ends the line of a down channel, and a failure counts in its run (AL-65). |

A descriptor with `address` tells the fields of the address of a person on the channel. Each field has a name, a need and a form.

- The load of the configuration checks each address on a known channel with `addressProblems`. A problem stops the start, before the first alert.
- An address has each necessary field, and each value has the form of its field. It has no field that the channel does not read.
- A problem names the field and its form, and not its value, because a value can be a secret.
- The form is a regular expression of the whole value. Pushover takes the key form of `@procedures/notify`. The Twilio call takes a phone number in E.164 form.

A descriptor with `services` names the online services that the channel needs, as the keys of entities. Pushover names `domain:api.pushover.net` and the push endpoint of the platform. The Twilio channels name `domain:api.twilio.com`.

- A key names the endpoint that the channel uses, not the company. Thus an outage of another product of the company does not reach the path of the alerts.
- `api` names the endpoints that the calls of the channel reach. Each one is also in `services`, and the schema refuses an empty list. Pushover names `domain:api.pushover.net` only: its calls never reach the push endpoint of the platform.
- A status source gives each component that serves an endpoint the key of that endpoint. Then an outage of the component reaches the path.
- Each person with a contact on the channel gets each service in the layer `delivery` of the interests. `docs/RELEVANCE.md` tells the layers.
- Thus an outage of a service on the path of the alerts reaches the person as a named service does.

A channel can also name the services of one address with the optional procedure `services`. An example is the region of the carrier network of a phone number.

- The load gives the services of the first contact of a person on the channel to that person only (`ContactServices`, `contactChannels`).
- Only the keys of entities count. A missing secret, a lookup that throws and a key of another kind give no service.
- The services of an address can tell a private fact, for example the region of a number. Thus no problem and no log holds them.
- The check of the instance gives the services to the load (`InstanceCheck.services`). The route `GET /interests` uses the same lookup, with one change: a text shows no type of the sender.
- The services can need a secret, for example the number of a sender. Thus `InstanceCheck.services` takes the secrets and gives the lookup.

The two Twilio channels give the region of the carrier network of the phone (`twilioCallServices`, `twilioTextServices`).

- A node is `provider-region:twilio/<region>/<product>`. The regions are `north-america`, `latin-america`, `apac`, `europe` and `middle-east-africa`. The status page of Twilio has the same regions.
- The region comes from the country of the phone (libphonenumber-js) and the table `TWILIO_REGIONS`. A test holds one region for each country of libphonenumber-js.
- The United States, Canada and the United States territories are in North America. The other countries of the North American numbering plan are in Latin America.
- A call gives `voice`. A text gives `sms`. In North America, a text adds the type of its sender: `sms/long-code`, `sms/short-code` or `sms/toll-free`. The type comes from the number of `TWILIO_TEXT_FROM`.
- A node covers each node below it. Thus an outage of all SMS in North America reaches each type, and an outage of one type reaches only that type.
- The type of the real sender is a private fact. Thus the route `GET /interests` cuts each node of a carrier region to its provider, region and product (`shownNode`). The load keeps the full node.
- A phone with no country gives no node. The functions do not throw.

The channel does not escalate. The core does:

- An `EscalationPolicy` gives the steps of a level: a channel and a time for each step. The first step of `life-safety` is Pushover at emergency priority. It repeats until acknowledged, and sounds through silent mode with iOS Critical Alerts.
- The escalation is a state machine on the clock of algebra: sent, then acknowledged, or the next step at its time, or exhausted. An exhausted escalation of a real warning is a system report to each person who watches the person (AL-21). The section on the exhausted escalations tells the rules.
- An acknowledgment comes from any channel or from the UI. It stops the escalation of that level of that incident, and the core cancels the repeats on the other channels.
- Only an acknowledgment proves that the person got a message. The Pushover receipt field `last_delivered_at` is the time of a retry of the server, not a proof.
- The core decides the silent mode. `escalate` sets `quiet` on each send, and `Message.quiet` takes it. Each channel maps it to its silent mode: Pushover priority `-1`, or a text and no call on Twilio. No channel keeps its own rule about the time of day.
- A sound rule of the quiet window (`QuietWindow.sounds`, AL-97) makes a send loud in the window. The first rule lets an urgent `needs-you` of the operator sound, at most 2 in one window. Each other message below `life-safety` stays quiet.
- On an iPhone, an Emergency message of Pushover sounds through silent mode only when the Pushover app has Critical Alerts on for Emergency. A reset of the iOS permission of Pushover turns that setting off.
- A channel with `why` in its descriptor gets a why line in `Message.why`: why the message reaches the person, in the limit of the channel. `WHY_LIMITS` in `why.ts` holds the limit of each kind of channel. Pushover takes the push limit, and puts the line first in the body.

The Twilio call channel makes one voice call for each send:

- The call says the title, the why line and the body two times. Its last sentence tells the person to acknowledge in the app.
- A quiet message, a message that expired and an address with a problem get no call. The outcome is `refused`.
- An answer is `delivered`, and not `acknowledged`. The machine detection of Twilio can take a voice mailbox for a person.
- A call that nobody answered, and a call that Twilio could not make, are `failed`. The escalation goes to its next step.
- `cancel` ends the call in each state. Twilio refuses the end of a call that it does not know, and the cancel ends with no error.
- `readTwilioBalance` reads the balance of the account. It gives each failure as a value.
- `twilioSetupProblems` checks the credentials, the number that calls and the number that texts, with no request. A problem names the field, and no value.
- A failure of a send has the mark `[number]` in place of each phone number of the send. An error of Twilio can quote a number.

The Twilio text channel `twilio-text` sends one SMS message for each send (AL-56):

- The text has the title, the why line and the body as sentences, with `TWILIO_TEXT_LIMIT` (160) code points or fewer. The cut is at the end of a word.
- The address is the address of a call: the field `to`, in E.164 form. The sender is the registered number of the texts.
- A quiet message, a message that expired and an address with a problem get no text. The outcome is `refused`.
- The channel does not break through the silent mode, and it does not repeat. Its `ack` is `none`.
- A text that the carrier delivered is `delivered`. A text that did not go, or that the carrier did not deliver, is `failed`.
- `cancel` does nothing. Twilio cannot stop a text in its queue.
- A text costs `TWILIO_TEXT_COST_USD` (4 cents): 3 segments and the carrier fees, rounded up. Thus a text costs no more than a call.
- A text goes only to a number with the opt-in. Each other send fails with the kind `consent`, and Twilio gets no request.
- Twilio refuses a text to a number that replied STOP (Twilio error 21610). The channel then records the STOP and gives `consent`.

The opt-in list of the texts and the emails is the field `optIn` of the private configuration (`opt-in.ts`). The list holds phone numbers and email addresses, so the repository holds only its form and its checks:

- A record has one value, the time of the yes in UTC with seconds, the way (`written` or `spoken`) and the version of the consent words.
- The value is a `number` or an `email`, not the two. Each one is a value or the name of a secret, as the address of a contact.
- `OPT_IN_KINDS` gives the kind of the value of each version of the consent words. `texts-consent/1` needs a phone number in E.164 form. `email-consent/1` needs an email address.
- The opt-in page of the site gives the words of `texts-consent/1`. The words of `email-consent/1` are in the paragraph of the email channel below.
- The key of an email address is in lower case (`optInKey`). Thus the case of an address does not change its opt-in.
- An address field of a descriptor with `optIn` needs a record for each value. The address of `twilio-text` has it, and the address of a call does not.
- `optedIn` folds the record of a number and its STOP and START replies. The last reply decides, and a STOP wins a tie.
- A number with no record has no opt-in. A START reply does not add a number. A new yes is a record with a later time.
- The kind `consent` does not stop the deliveries of the channel to the other people, as `reserved` does not.
- Twilio keeps its own STOP handling. The runtime reads the replies too, and the fold uses them.

The watch of the replies (`replyWatch` of the runtime, AL-56) gives the opt-in of the text channel:

- `readTwilioReplies` reads the received texts to the number of the texts from the time of the first record. A STOP or START keyword of Twilio gives a change.
- The read gives all the changes, not only the new ones. Thus the runtime keeps no state of the replies, and a restart reads them again.
- A read that cannot read each page fails, and gives no part of the list. A part of the list can miss a STOP.
- The watch reads at the first pass, then each 5 minutes. A failed read keeps the last changes and retries after 5 minutes.
- A refusal of Twilio with the error 21610 is a STOP until the next read that passed. That read has the reply.
- A failed read is a note in the body of each ping of the heartbeat. The note holds no number and no message of Twilio.

The cap of the spend of a Twilio channel is two gates of `polite-crawler/api`, with one store, one key and one quota name:

- The limit of the gates is the monthly cap less the fixed costs of the spend entry (`fixed`). A fixed cost is, for example, the rent of a phone number.
- Give fixed costs only for a cap of the whole bill. With no fixed cost, the whole cap is for the sends.
- The reserve is a part of that limit. `loadConfig` refuses fixed costs that use all of the cap, and a reserve that is not below the rest.
- The two gates count the same units. The gate of `life-safety` has no reserve. Thus only `life-safety` uses the last part of the cap.
- A full cap gives `rate-limited`. A cap in its reserve gives `reserved` to a message below `life-safety`.
- A call that Twilio refused, did not authorize or limited gives its units back. Twilio made no call.
- A network fault, a time-out and a server error keep the units, because the call can have started.
- A fault of the store of a gate does not stop a call. The call goes with no count.
- The text channel takes its units from the same gates as the call channel. Thus one cap holds the calls and the texts of the account.
- `takeSpend` in `spend.ts` takes the units for each channel. The quota line of the status is the line of `twilio-call`.

The webhook channel (`@mark1russell7/alerts-channel-webhook`, AL-55) sends each message as one signed JSON request to the URL of a receiver:

- The request follows Standard Webhooks (`@procedures/notify/webhook`). Each request has the headers `webhook-id`, `webhook-timestamp` and `webhook-signature`.
- The id is the delivery key of the message. Thus the requests of two copies have one id, and the receiver keeps one of them.
- The body is the event `alert.message`. Its data has the key, the person, the level, the title, the body, the incident and the quiet flag of the message.
- The data also has the URL, the end time, the why line and the copy id, when the send has them.
- The secrets are the value of the key `WEBHOOK_SECRET` of `secrets.env`, in the `whsec_` form. A space splits two secrets.
- Each secret adds a signature. Thus a receiver can change its secret with no gap.
- A bad value stops the start. Its problem names the key and the place of the bad secret, and no value.
- Without the key, the instance has no sender on the channel. A step on the channel then stops the start.
- A copy that leaves the channel to the other copies (`leaveChannels` of `copy.json`) needs no key. It sends nothing on the channel.
- The address has one field, `url`: an `https:` URL, or an `http:` URL of the loopback host.
- The load of the configuration refuses a plain URL to another host, because the body holds the alert.
- The receiver is a program. Thus the channel has no silent mode, no repeats and no acknowledgement. The body tells if the message is quiet.
- When no person reads the messages of the receiver, give the channel the reach `machine` in `channelReach`. A stuck receiver then does not stop the success pings to the loud check.
- The channel follows no redirect. A status of 2xx is a send. 401 and 403 give `auth`.
- 429, 502 and 504 give `rate-limited`, with a wait of 5 seconds or more. Each other status of 5xx gives `server`.
- 410, a redirect and each other status give `refused`. A fault of the network gives `network`, and the time limit of 10 seconds gives `timeout`.
- The channel sends no message after its end time. It gives `expired`.
- `status` gives `accepted`, because a receiver tells no state after its answer. `cancel` does nothing.
- The User-Agent of each request is `alerts-runtime`. The receiver gets no contact of the configuration.
- The channel has no probe, because each probe is a request to the receiver.

The email channel (`@mark1russell7/alerts-channel-email`) sends each message as one plain-text email to the address of the person:

- The builder and the send come from `@procedures/notify/email`. The transport is a parameter, for example `smtpTransport` of `@procedures/notify/email-smtp`.
- The subject is the title. The text is the body, then the URL and the why line, each after an empty line.
- The local part of the `Message-ID` is the delivery key. Thus the emails of two copies have one `Message-ID`.
- Each email has the header `Auto-Submitted: auto-generated` (RFC 3834). Thus an automatic reply does not come back.
- The address has one field, `address`, with the opt-in. An email goes only to an address with a record of `email-consent/1`. Each other send fails with the kind `consent`.
- The words of `email-consent/1`: "Yes, send me alert emails from the alerts program at this address. The emails tell of severe weather, power outages, other hazards near the places that I watch, check-ins, and tests of the alert path. I can take back this yes at any time."
- An email has no sound, no repeats and no acknowledgement. Thus the channel has no silent mode. `status` gives `accepted`, and `cancel` does nothing.
- A refusal of the keys gives `auth`. A 4xx reply gives `rate-limited`, and a 5xx reply or an email that the builder refuses gives `refused`.
- The runtime takes the SMTP keys from `secrets.env`: `EMAIL_SMTP_HOST`, `EMAIL_SMTP_USER` (the address of the sender), `EMAIL_SMTP_PASSWORD` and the optional `EMAIL_SMTP_PORT`.
- The default port is 465, with TLS from the start. Another port uses STARTTLS. Some keys and not all, or a bad value, stop the start.
- Without the keys, the instance has no sender on the channel. A step on the channel then stops the start.
- Each send has a client span `smtp send` and a point of the histogram `alerts.email.send.duration`. A failed send also has `error.type`. The signals hold the host and the port, and no address, no text and no password.
- The log keeps a delivery event for each email that the server accepts, as for each other channel.

The sounder channel (`@mark1russell7/alerts-channel-sounder`, AL-41) makes a sound on a device in the home of the person:

- The channel needs no phone, no push service and no internet link. Its descriptor uses only the power of the cell.
- A sounder is the adapter of one device: the speaker of a computer, a siren, or a radio node with a buzzer.
- The first adapter is `commandSounder`. It starts a program for each sound, as an argument list with no shell.
- The runner of the program is a parameter. Thus the package has no dependency other than the core.
- The channel gives the pattern of the sounds. The level `life-safety` has 60 sounds at most, `urgent` has 3, and each other level has 1.
- The options can set the count of each level and the wait between two sounds. The default wait is 1 second.
- A send makes the first sound before its answer. Thus an accepted send tells that the device made a sound.
- The other sounds come after the answer. A failed sound does not stop them.
- The sounds stop at a cancel, at the end time of the message, or after the count of the level.
- One device makes one sound at a time. The sounds of two messages on one device come in turns.
- The channel repeats, thus the dispatcher keeps the copy id of each send. `cancel({ copy })` stops one copy.
- `cancel({ receipt })` stops each copy of the delivery key. A cancel is idempotent, and it stops the program of a sound in progress.
- A device has no silent mode. The channel refuses a quiet message with the kind `quiet`.
- The channel sends no message after its end time. It gives `expired`.
- A device shows no text. The descriptor has no why line, and its limits of the title and the body are 0.
- The channel has no acknowledgement. A person stops the sounds with an acknowledgement on another channel, which cancels the plan.
- `status` gives `delivered` after a sound, and `failed` when the last sound failed. The dispatcher does not poll it.
- The sounds are in memory only. A restart of the runtime ends them, and `status` then gives `accepted` with that reason.
- The address has one field that is not necessary, `device`: the name of a sounder. A system with one sounder needs no name.
- A program that did not start gives `refused`. A program that passed its time limit of 5 seconds gives `timeout`.
- An exit code other than 0 gives `server`. A message of a failure holds no argument of the program.
- The channel has a probe only when a sounder has one. A probe makes no sound.
- The fact `breaksThrough` is true only for a device that sets its own loudness. A person can set the volume of a computer to zero.
- The runtime does not load the channel at this time. The next step adds it to the instance, with the command of the copy.

The mesh channel (`@mark1russell7/alerts-channel-mesh`, AL-41) sounds a siren on a node of a LoRa mesh, for example a Meshtastic node near a bed:

- The channel needs no phone, no push service and no internet link. Its descriptor uses only the power of the cell.
- A home node on the computer of the copy is the link. The bed node has a siren on an output pin and a button.
- The frames are short texts: `alarm`, `stop`, `ack` and `beat`. Each frame starts with its version, `M1`, and has 200 bytes or fewer.
- The decode of a frame is total. It refuses an unknown version, an unknown kind, a bad field and a frame that is too long.
- An alarm frame ends with the bell character. Thus the module External Notification sounds the siren for an alarm, and not for a beat.
- A frame holds no title and no body, because each radio on the channel hears it. The limits of the title and the body are 0.
- The alarm id comes from the first 16 characters of the delivery key. A new alarm of the same key gets a new round after a hyphen.
- A send writes the first alarm frame before its answer. A failure of the link gives `network`.
- The channel writes the alarm frame again on its backoff until the ack, a cancel or the end time. The waits are 5 seconds to 60 seconds.
- After 30 minutes with no ack, the channel stops the frames, and `status` gives `failed`.
- A push of the button stops the siren and sends an ack. The node sends the ack again for each later alarm frame of that id.
- The receiver keeps the acks by the alarm id. An ack that comes again counts one time.
- An ack for an id that is not the current alarm acknowledges nothing. Thus a late ack of an old alarm has no effect.
- `status` gives `acknowledged` with the name of the node, and the time when the home node got the ack. The dispatcher polls it.
- A cancel and the end time send 3 stop frames on the backoff. A node that ended an alarm does not start it again for a late frame.
- The bed node sends a beat in each period. The default period is 2 minutes.
- The probe passes only when the last beat of the bed node is younger than 3 periods. Else it gives `network`.
- The age of a beat comes from the clock of the home, not from the clock of the node.
- A siren has no silent mode. The channel refuses a quiet message with the kind `quiet`.
- The channel sounds only for the levels `urgent` and `life-safety`. It refuses each other level.
- The settings of the bed node are data (`node-config.ts`). They name the channel and the name of its key in `secrets.env`, and never the key.
- The entry `/testing` has a simulated node and a simulated mesh. A fault test applies seeded plans of `rigor-chaos` to the two directions of the mesh.
- The command link (`commandLink`, AL-41-wire) connects the channel to the home node through two programs. The section "The mesh link of a copy" tells the rules.
- The runtime loads the channel from the field `mesh` of `copy.json`. A bench test with real radios comes next (AL-41-bench).

The supervisor sends a notice to a receiver when the runtime stops again and again (`loop-notice.ts`, AL-55). A runtime in a loop sends no alert, because the runtime is the sender:

- The URL is the value of the key `SUPERVISOR_WEBHOOK_URL` of `secrets.env`. Each copy has its own file, thus its own receiver.
- The key `WEBHOOK_SECRET` signs each notice. A URL with no secret is a bad key.
- Without the key, the supervisor sends no notice.
- A bad key writes one warning, and the supervisor sends no notice. The supervisor does not stop.
- The supervisor reads the keys at its start. A change of the keys takes effect at the next start of the supervisor.
- A loop starts at 3 stops of the runtime in 15 minutes. A stop after a ready start counts too, because a crash after each ready start is a loop.
- The start of a loop sends the event `runtime.restarts`. Its data has the copy id, the count of stops, the window, the end of the last stop and the time of the first stop.
- A loop ends when the runtime is ready and has no stop for 15 minutes. The end sends the event `runtime.ready`, with the copy id, the count of stops and the time of the first stop.
- One loop gives one event of each type. The id comes from the copy, the type and the time of the first stop.
- A failed send goes again after 60 seconds, with the same id. Thus the receiver keeps one of each event.
- The end of the last stop comes from the warning of the group. It has one line of 200 characters or fewer.
- The requests follow the rules of the webhook channel: the same headers, the same URL rule and the User-Agent `alerts-runtime`.

## The delivery promise

For `life-safety`, the system prefers a duplicate to a miss.

- Each copy of the system keeps the delivery ledger in its merge state. A copy waits for its rank times a short delay before a send, and does not send when the joined ledger already has the delivery.
- When two copies cannot reach each other, both can send. Then the person can get the alert two times. The person does not get it zero times.
- The message key is the SHA-256 of the incident report, the level, the person and the step. A channel that can drop a repeated key does so.

## The copies of the system

A copy of the system is one runtime on one computer: a cell. When one computer, its power or its link stops, a second copy still sends the alerts (AL-16). This section gives the design. Some parts of it are not in the code yet.

### The settings of a copy

Each copy loads the same configuration: `config.json` and the parts. The sync of the configuration keeps them the same. Each copy has its own `secrets.env`, because two copies do not share an account of a source. The file `copy.json` of `ALERTS_HOME` gives the settings of one copy, and each copy has its own file:

- `format`: the text `alerts-copy/1`.
- `id`: the name of the copy, for example `home` or `cloud`. Two copies do not have the same id.
- `rank`: the order of the copy, from 0. The copy with rank 0 sends first.
- `listen`: the address and the port of the exchange. The address is the tailnet address of the computer, not all addresses.
- `peers`: the id and the URL of the exchange of each other copy. A peer can also have a billing read of its host (`billing`, AL-70). The section "System reports" tells it.
- `pingKey`: the key of `secrets.env` that holds the ping URL of the first check of this copy. The default is `HEALTHCHECKS_PING_URL`. It is not the key of the loud check, because the copies share the loud check.
- `accounts`: the number of the account of each source with an account, by the id of the source. The keys of account 2 end in `_2`. The default is account 1.
- `configFrom`: the id of the copy that gives the configuration of this copy. It is the id of a copy of `peers`. The section "The sync of the configuration" tells the steps.
- `leaveChannels`: the ids of the channels that this copy leaves to the other copies (AL-55). The section "The channels that a copy leaves" tells the rules.
- `sounder`: the sounder channel of this copy (AL-41). The section "The sounder of a copy" tells the rules.
- `mesh`: the mesh channel of this copy (AL-41-wire). The section "The mesh link of a copy" tells the rules.
- `weatherRadio`: the weather radio of this copy. The section "The weather radio of a copy" tells the rules.
- `drift`: the drift checks of the host of this copy (AL-139). The section "System reports" tells their lines.
- `phoneIntake`: the origin that a phone opens for the intake of this copy (AL-273). The section "The check-in link of a reminder" tells the rules.
- The same origin gives the link of the section "The acknowledgment link of a life-safety message".

Without `copy.json`, the runtime is the only copy. It has rank 0 and no exchange. The key `COPY_TOKEN` of `secrets.env` gives the token of the exchange, the same for each copy. The check of the profile `daemon` needs it when the copy has other copies.

The runtime reads `copy.json` at its start, and the reload hook watches it with `config.json` and `secrets.env`. A change that passes the check restarts the runtime. A file with problems gives way to the last good set of the private files, and a problem holds no address and no URL.

The file `otel.env` of `ALERTS_HOME` gives the settings of the export of the spans, the metrics and the log records of one copy, for example `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_PROTOCOL`. The runtime reads it at its start, before the context of the traces:

- It sets only the variables with the prefix `OTEL_`. A variable of the environment keeps its value.
- The runtime does not set a variable with no `OTEL_` prefix, and the log tells its name. Thus the file changes no port and no key.
- With no endpoint, the runtime loads no exporter, and no span leaves the process. A missing file is not a problem.
- The variable `OTEL_METRIC_QUERY_URL` gives the address of the metric store that gets the exported metrics, for example an `otel-sink`. With it, the history of the host memory is only in that store.
- The variable `OTEL_TRACE_VIEW_URL` gives the address of the view of one trace, with `{traceId}` in it. The health gives this address to the local page.
- With the address, the error view of a failed read has a link to the trace of that read. The runtime refuses an address with a user part.
- With an endpoint, each line of the output of the runtime also goes to the log export, as the event `alerts.output.line`. The record has the level, the text and the trace of the pass. The lines before the start of the export are in the log file only.
- `OTEL_LOGS_EXPORTER=none` stops the export of the log records. The log file keeps each line.
- The reload hook does not watch the file. A change needs a restart of the runtime.

### The channels that a copy leaves

A receiver that only one computer reaches gets its messages from the copy on that computer. An example is a receiver on the loopback host. The other copies name its channel in the field `leaveChannels` of `copy.json`:

- Only a copy with other copies has the field. Each id is a channel of the instance, and no id is in the list two times.
- The plans of the copy keep each step on the channel. Thus the delivery keys and the numbers of the steps are the same in each copy.
- The copy sends, cancels and polls nothing on the channel. It counts no failure of the channel, and no send on the channel is overdue.
- A step on the channel needs no sender of the copy. Thus the copy needs no secret of the channel.
- When the copy on that computer stops, the receiver gets no message. Each other step still goes from each copy.
- An older runtime refuses the field. Add the field only after each copy has the code that reads it.

### The webhook relay of a copy

A receiver on the loopback host takes requests only from its own computer. With a relay, a copy on another computer also sends to it, for example when the runtime of the near copy is down. The relay is a part of the supervisor of the near copy, because the supervisor lives while its runtime is down.

The near copy serves the relay:

- `relayListen` of `copy.json`: the address and the port of the relay. The address is the tailnet address of the computer, and not all the interfaces. The port is not the port of `listen`.
- `SUPERVISOR_WEBHOOK_URL` of `secrets.env`: the receiver. The relay sends to no other URL. The value is the same text as the URL of the contact of the webhook channel. With no value or another value, the runtime of this copy does not start.
- `WEBHOOK_SECRET` of `secrets.env`: the secrets that check each signature.
- `COPY_TOKEN` of `secrets.env`: each call needs it, as a call of the exchange does.

The other copy sends through the relay:

- `relayUrl` of the near copy in `peers`: the URL of the relay, with no base path. One copy at most has the field.
- The copy has the same `WEBHOOK_SECRET`, and it does not name the channel `webhook` in `leaveChannels`.
- The configuration gives the channel `webhook` the value `machine` in `channelReach`. A bad set of these fields stops the start.
- Only a request for an `http:` URL goes through the relay. A request for an `https:` URL goes direct.

The procedure is `alerts.webhook.relay`, at the path `/relay` of the listener. Its input has the URL, the three headers of the signature and the signed body. Its output has the HTTP status for the sender:

| Status | Cause |
| --- | --- |
| The status of the receiver | The relay sent the request with no change. |
| 401 | The signature or its time is wrong. The receiver gets nothing. |
| 404 | The URL is not the receiver of the near copy. The receiver gets nothing. |
| 502 or 504 | The receiver gave no answer. The message goes again. |

- The relay does not sign. The receiver does its own check, and it drops an id that it has already. Thus two copies give one notice.
- The rank wait stays the same. A copy does not send a message that the joined ledger has already.
- A relay that does not start does not stop the supervisor. The supervisor writes a warning for each new cause. It reads the files and starts the relay again each 60 seconds.
- After a start of the relay, a change of the fields or the keys takes effect at the next start of the supervisor.
- Each call has a span, a log record and an entry of `rpc.server.call.duration`. The export uses `otel.env` of the near copy, with the service name `alerts-supervisor`.
- When the near computer is off, the receiver and the relay are off too. Then the receiver gets nothing, and the first check of the other copy tells the failure.
- An older runtime refuses the two fields. Add them only after each copy has the code that reads them.

### The sounder of a copy

A sounder is a device in the home of one copy, for example the speaker of its computer. Only that copy can start its sounds. Thus the field `sounder` of `copy.json` holds the sounders, and the configuration holds the contacts and the steps:

- `devices`: the programs of each device, by its name. A name has small letters, digits and hyphens, and 32 characters or fewer.
- Each device has the program `sound`. It can also have a program for a level in `levels`, and the program `probe` that makes no sound.
- `sounds`: the most sounds of one message at each level. The defaults are 60 for `life-safety`, 3 for `urgent` and 1 for the other levels.
- `gapMs`: the wait between two sounds of a message. The default is 1 second.
- The runtime starts each program with no shell. A problem names the field and no argument, because an argument can be a private path.
- A copy with no field `sounder` names the channel `sounder` in `leaveChannels`. Without it, a step on the channel stops the start of that copy.
- A copy with the field `sounder` does not leave the channel.

### The mesh link of a copy

The home node of the mesh channel is on the computer of one copy. Only that copy can write the frames. Thus the field `mesh` of `copy.json` holds the link, and the configuration holds the contacts and the steps:

- `node`: the name of the bed node, for example `bed-node`.
- `send`: the program that writes one frame to the home node, and its arguments. The runtime adds the frame as the last argument.
- `listen`: the program that writes each frame of the home node on one line. It operates until the runtime stops.
- `ackNodes`, `beatMs` and `levels`: the nodes whose ack counts, the beat period and the levels that sound. The channel gives the defaults.
- A send passes only when the program `send` exits with the code 0 in 10 seconds.
- The worker `mesh` of the service reads the program `listen`. When the program stops, the worker starts it again after its backoff.
- The two programs are the adapter of the radio. Thus the runtime knows no radio, and it uses no library of the radio.
- The folder `bridges/meshtastic` has the two programs for a Meshtastic home node (AL-41-bridge), with the license GPL-3.0-or-later. Its README tells the arguments.
- In the bridge, only the program `listen` connects to the radio. The program `send` gives its frame to `listen` through a control endpoint.
- The runtime starts each program with no shell. A problem names the field and no argument, because an argument can be a private path.
- A copy with no field `mesh` names the channel `mesh` in `leaveChannels`. Without it, a step on the channel stops the start of that copy.
- A copy with the field `mesh` does not leave the channel.

### The weather radio of a copy

An SDR dongle and its antenna are on the host of one copy. Thus the field `weatherRadio` of `copy.json` turns on the source of the weather radio on that copy:

- `frequency`: the channel of the transmitter in hertz, for example `162550000`. A frequency that is not one of the 7 channels stops the start.
- `coverage`: the SAME codes of the counties that the transmitter serves, with 6 digits each.
- `ppm`, `gain` and `device`: the frequency error of the dongle, its gain and its index. The defaults are 0, an automatic gain and the first dongle.
- The first fetch starts `rtl_fm` and `multimon-ng` with no shell. The stop of the runtime stops them.
- When a program stops or is not on the host, each fetch fails. The health of the source tells the reason. The receiver starts again after its backoff.
- A copy with no field has no such source, and it loads no code of the receiver. The other copies get the reports by the exchange.
- An older runtime refuses the field. Add the field only after each copy has the code that reads it.

### The rank wait

A copy waits `rank × RANK_DELAY` before each send: the knob `rank_wait` of the escalation. `RANK_DELAY` is 30 seconds, the sum of four times:

- the flight limit of one send, 20 seconds: the copy before writes its delivery in this time
- the period of the exchange, 5 seconds
- the time limit of one exchange, 3 seconds
- the limit of the difference between two clocks, 2 seconds

Thus when each copy is up, the copy after gets the delivery of the copy before, and it does not send. A late pass of the copy before can give a duplicate, and the delivery promise accepts it.

A copy with a higher rank sends first when it sees the incident `RANK_DELAY` or more before the other copies. Then the other copies get its delivery, and they do not send.

The field `rankDelay` of the configuration gives the wait of one rank for a level. With 0 for `life-safety`, each copy sends each life-safety push at once. Thus the worst alerts come once from each copy.

A phone takes one call at a time. Thus a channel with `exclusive` in its descriptor has a rank floor: the least wait of one rank before its step. The wait of a step is `rank × max(rank delay of the level, floor of the channel)`. The Twilio call channel is exclusive. The default floor `RANK_FLOOR` is 31 seconds, for the worst case:

- the copy with rank 0 sees the incident one exchange after the copy with rank 1: 5 seconds and 3 seconds
- the call of rank 0 ends in the call limit, 10 seconds
- a read in progress misses the delivery, thus two periods and one time limit bring it to rank 1: 13 seconds

The field `rankFloor` of the configuration replaces the default floor. A push channel has no floor.

### The exchange

Each copy reads the log of each other copy, and adds the shared events to its own log:

- The procedure `alerts.log.entries` gives the shared events of the log after a position, one page at a time. It also gives the time of the copy and the hash of its configuration.
- A page has the format `alerts-exchange/1`. It examines 500 entries of the log or fewer. It gives the head of the log and the position of the next page.
- Each page gives the id of the log: the id of its first event, or the id of its last event `recovered`. The salvage of a broken file gives new positions. Thus a new log and a recovered log have a new id, and the worker starts again from 0.
- The procedures host of `@procedures/peer` serves the procedure on the address `listen`. The host checks the token. The runtime has no route and no token check of its own.
- A worker of each copy reads each other copy each 5 seconds, with a time limit of 3 seconds. It keeps the read position of each copy in memory.
- The worker refuses a page that starts after its position, because the page skips entries.
- A recovery of the log of this copy clears the positions of the other copies. The salvage can lose an import and keep the position after it.
- The event `exchange` writes the position to the log with the imports of a page, or after 10,000 entries with no import. Thus a restart reads 10,000 entries again or fewer.
- At its start, a copy reads each other copy before its first delivery step, for one time limit or less. Thus a restart does not repeat the sends of another copy.

The shared events are the parts of the merge state and of the delivery ledger:

- the reports of each `fetch` event, with no fetch record and no cursor
- the status messages and the missed starts of the drills of an event `system`, as the reports of a `fetch` event (`sharedSystemReport`)
- the events `delivery`, with no copy id, because a copy id names the tries of a send in one copy
- the events `ended`, `back`, `acknowledgment`, `cancelled` and `escalation-end`

The other events stay in their copy, because each copy has its own sources, health and channels:

- each other report of an event `system`
- the events `started`, `observation`, `escalation`, `clock`, `recovered` and `drill`
- the events of the tries of a send: `attempt`, `settled` and `refused`
- the event `calls`: the calls of the channels in one pass, for the measure of a shared channel (AL-147)

The rules of an import:

- A copy writes each shared event of another copy as an event `import`. Its field `from` holds the id of the copy that wrote the event, and its field `event` holds the event.
- An import of a step of the ledger keeps the id of its event. The log keeps one event for each id, thus the same delivery of two copies is one event.
- An import of a `fetch`, `ended` or `back` event gets the id of its copy before its id. Each copy gives its own ids to these events.
- The import checks each item of a page with the schemas of the core. A bad item gives a problem with no value of the event, and the other items go in.
- The fold of an imported event changes only the shared state. It is the merge, the cancels, the ends of the escalations and the refusals of a delivered key.
- The state keeps the own parts of the merge apart from the imported parts. The views join the two sides. The snapshot step of a source reads only the own parts.
- The health, the cursors and the counts of the deliveries of each channel stay with their copy.
- A copy also gives the events that it imported. Thus three copies agree when only two pairs of them can reach each other. A copy skips the events that it wrote.
- The instants of an imported event come from the clock of another copy. Thus a step of the clock of this copy does not move them.
- An acknowledgment goes to each copy. Each copy polls the receipts of each delivery in the ledger, thus an acknowledgment comes also when the copy of the send is down.

The exchange also checks the copies. Each of these faults is a line of system reports:

- the time of another copy differs from the time of this copy by more than 2 seconds, at the middle of the call
- another copy has a different hash of the configuration: then the copies can route an alert in two ways
- the reads of another copy fail for 60 seconds: then the two copies can both send

### The facts of a shared account

The copies read the same provider accounts. Thus only one copy reports the stages `low` and `empty` of a balance (AL-62):

- The copy with the smallest id of the copies that answer reports them (`reportsShared`). The ids are in the order of code units.
- Another copy answers until `SHARED_HANDOVER` (15 minutes) after its last read that passed, or after the start of its watch.
- 15 minutes is longer than a restart. Thus a restart does not move the reports to another copy.
- The other copies cancel their open lines `low` and `empty`. A cancel of a system line sends no new message.
- When the copy that reports stops, the next copy reports after the handover. Thus a failover can send the alert one more time.
- The handover time (`sharedHandoverAt`) is a timer of the pass.
- Each copy reports its own stage `unread`, because it tells that the reads of that copy fail.
- Each copy reports its own lines of a quota, because each copy counts its own sends.
- A snapshot with no id of its copy, or with no watches of other copies, reports each stage, as one copy does.

The worker of the exchange (`exchangeWorker` of the runtime) does the reads:

- A round reads each other copy at the same time. It reads the pages of a copy until the copy has no more entries, or for 20 pages.
- A copy with more entries gives `more`. Then the next round starts at once. Else the next round starts after 5 seconds.
- A round that imports an event or changes a stage wakes the loop of the passes.
- Each read that passes gives the watch of its copy. The time of the read is the middle of the call, on the clock of this copy.
- The skew is the time of the other copy minus the time of the read.
- A failed read, a bad answer or a page of another copy is a failure of the copy. The worker keeps its message, and the last read stays.
- A step of the wall clock moves the times of the watches, as it moves the other times of the runtime. A read with a step during its call keeps its imports, but it gives no times.
- Each pass waits for `ready` of the worker before its view. It resolves after the first round, or after one time limit.
- The transport is a parameter (`ExchangeCall`). `serveEntries` gives the output of the procedure on the side of the other copy.

The HTTP transport (`exchange-http.ts` of the runtime) carries the reads:

- The procedures host of the exchange has the base path `/exchange` on the address `listen`. The reader adds the base path to the URL of each other copy.
- The host serves only `alerts.log.entries` and `alerts.config.files`, and it is read-only. Its probes are off, because the probes of the service stay on the loopback.
- Each call needs the token `COPY_TOKEN` in the header `Authorization`. A call with another token or with no token gets 401, and the source reads no page.
- The token has 32 characters or more. Without it, a copy with other copies or with the address `listen` does not start.
- The host checks the input before the handler. `after` is a whole number of 0 or more, and `limit` is from 1 to 500. The input has no other field.
- The reader keeps one client of `@procedures/client` for each other copy. The worker gives the time limit and the stop as the signal of each call.
- The hash of the configuration is the SHA-256 of its canonical JSON (RFC 8785), with the scheme `alerts-config-hash/1` (`configHash` of the core). The order of the keys does not change it.
- The entry writes each problem of a page to its output. It writes a failure of the reads of a copy one time at its start, and one time at its end.

### The sync of the configuration

A copy with the field `configFrom` in `copy.json` is a mirror. It takes `config.json` and the parts from the copy of that field (AL-17).

- The source copy serves the procedure `alerts.config.files` on the host of its exchange. The procedure gives the texts of `config.json` and of each part of its start.
- The procedure gives no text of `secrets.env` and no text of `copy.json`. Each copy keeps its own keys and settings.
- A copy with `configFrom` serves no texts, with the cause `mirror`. Thus the sync has no chain and no loop.
- A copy that started with the last good set serves no texts, with the cause `good`. Its private files have problems.

The mirror does these steps before each read of the reload hook (`config-sync.ts` of the runtime):

1. It reads the texts only when the last read of the source tells another hash of the configuration. After a read, the next read waits 10 minutes or more.
2. It checks the texts with its own `secrets.env` and `copy.json`, as a start does. The texts also give the hash of the source. Texts with problems change no file.
3. It writes each changed part, removes each part that the source does not have, and writes `config.json` last. Each write goes to a temporary file first.
4. Then the reload hook reads the whole set. A set that passes the check starts the runtime again.

A set that changes the snapshot key of the live start, or adds or changes a source, does not go to the private files (AL-179, AL-306):

- A start of that set folds the whole log. On a small host, that fold takes longer than the ready window.
- The mirror writes the set into the folder `host/sync-held`, in place of the files. It tells the hold one time.
- `deploy.ts files --held` writes the held set. It folds before the start when the key changes, and then it removes the folder.
- A fault of the key also holds the set. Thus a fault does not start a fold of the whole log.

- The mirror tells each refusal one time, until a different refusal. A problem holds no text of a file, no address and no URL.
- A write that fails can leave a mix of two sets. The check refuses a mix with problems. A mix that passes gives another hash, thus the next try corrects it.
- The texts go only over the exchange: the tailnet, with the token.
- Add the field `configFrom` only after the code of the mirror has it. An older runtime refuses an unknown field of `copy.json`.

### The checks of the copies

- Each copy pings its own first check, with the URL of `pingKey`. Thus the owner gets a message when one copy stops.
- The copies share the loud check, and each copy sends it only the success pings. Thus the outage call comes only when no copy pings it in its grace: no copy can tell the person.
- A fail of one copy goes only to its own first check. A fail comes from a channel that refuses, or from an overdue send of the joined ledger. While another copy sends success, the loud check stays up. Thus a fault of one copy makes no call (AL-100).
- One outage gives one call. The loud check goes down one time, and Healthchecks.io calls one time for each down. The first success of a copy ends the outage.
- The loud check answers one question: can this copy tell the person? A stuck channel of a person stops the success pings of the copy.
- A stuck channel that reaches only a machine does not stop them. The first check of the copy still gets that fail.
- The field `channelReach` of the configuration gives the reach of each channel as data. A channel with no entry counts as a channel of a person.
- A fail of the only copy also stops its success pings. Thus the loud check calls after its period and grace, not at once. The first check tells the owner at once.
- After a start, a copy sends its first success to the loud check 5 minutes after its first pass (`LOUD_STEADY`). A start that stops before then sends no success to it.
- On 2026-11-21, the starts of a copy with too little memory stopped after 3 minutes of passes or less. Each of their success pings ended the down, and the next down called again: 6 rounds of calls in 11 hours.
- Thus a stop and a start of the only copy must end in the period plus the grace of the loud check, less `LOUD_STEADY`.

The repeated ends of one copy are one incident of its first check (`repeated-ends.ts`):

- Without the group, the first pass of each start sent a success to the first check. Thus the check went up, and the next end told the owner again.
- A start that finds its first check down holds its success pings to that check. The check stays down, thus a later end makes no second message or call.
- The other copy tells each later end with the stages `unread`, `unsteady` and `dark` of the copy report. Each stage gets `notice` at most.
- The incident ends when the copy runs for 1 hour with no end (`END_GROUP`). Then the first check gets its success. An end after that is a new incident.
- The group holds only while another copy is steady (`steadyCopy`). That copy answers, it is not dark, and its run is 70 minutes or longer (`STEADY_RUN`).
- When the steady copy stops its answers, the group ends at the first pass after `COPY_MAX_AGE`. The first check then gets its success, and the next end calls at once.
- Two copies never hold at the same time, because a copy in a group has a run shorter than `STEADY_RUN`.
- The group does not change the loud check, the first check of the other copy or a `/fail`. It does not change the delivery or the escalation of an alert.
- The group needs `HEALTHCHECKS_API_KEY`, `HEALTHCHECKS_LOUD_PING_URL` and an exchange. Without one of them, or with no read of the check, each success goes as before.
- The first check stays down for up to 1 hour of good passes. Thus its up share in the events of the up time is lower than the true share of the copy.

### The quotas and the caps

- The Pushover gate of each copy notes the count of the application from each answer of Pushover. The copies share the application, thus each gate is correct again at its next send.
- The cap of the Twilio spend counts each call of another copy at its import. A count above the cap sets the gate to the cap.
- Thus the copies keep one cap, apart from the calls that they make while they cannot reach each other.

### The host of a copy on Linux

- `install.ts` also installs the host on Linux: a systemd unit starts the supervisor at the boot, and again after a stop.
- systemd stops the supervisor with SIGTERM. The supervisor sends the message `shutdown` to the runtime, as on Windows.
- A cloud copy runs far from the places. Thus one storm or one power cut does not stop the two copies.
- A change of the supervisor needs a restart of the unit. The section "The deploy of new code" tells the steps.

## The mutation run

The lane file `mutation.json` names the packages whose tests have a mutation score, and the lowest score of each one. The section "Mutation" of [`CI.md`](../CI.md) tells how the lane works.

No workflow starts the lane yet, so CI does not hold these scores. The patch `notes/mutation-lane.patch` adds the workflow. To start the lane in CI, a maintainer does these steps:

1. Start `git apply notes/mutation-lane.patch`.
2. Delete the patch and this step list.
3. Start one full run, and compare each score with its lowest score.

To calculate the score of one package on a computer, for example `fetch`, use these commands:

```sh
pnpm exec rigor-mutation config fetch --out "$PWD/packages/fetch/reports/mutation/stryker.json"
cd packages/fetch && pnpm exec stryker run reports/mutation/stryker.json
cd ../.. && pnpm exec rigor-mutation scores fetch
```

## The taxonomy

`TAXONOMY` of the core holds each kind code, its plain name and a summary of one sentence. A code is dotted, for example `met.flood.flash`.

- The first part is a category: the 12 categories of CAP 1.2, then `cyber`, `market`, `civic`, `personal` and `system`. `categoryOf` gives it.
- The taxonomy is a tree. The parent of each code is also a code, and each category is a root. `parentKind` gives the parent.
- The taxonomy is closed. `knownKind` tells if a code is in it. The coverage codes `system.coverage.<code>` are a family of the core.
- A parent code is a group of its descendants. An adapter gives the leaf code of its event. A person, a rule or a class of the atlas can name a group.
- A code with a typo does not match the life-safety class, so it can stop a wake. Thus each adapter has a gate test, and each policy names only known codes.
- The schemas hold the same rule with `kindCodeSchema`. It covers the kinds of a source, a watch, a rule, a mute and the priors, and each `topic` id.
- The JSON Schema of a kind code is a plain string at this time. Only the parse checks the code against the taxonomy.
- A code does not leave the taxonomy by a plain removal. `taxonomy.lock.json` holds each code that the taxonomy has or had, and a test holds the lock.
- A removed code gets an entry in `KIND_ALIASES`, from the old code to its new code. The parse changes an old code to its new code before the check.
- The source atlas uses the codes as its signal classes. Its gate needs a class for each code outside `system` and `other`.
- A gap is a class with fewer than 2 adopted or planned sources with no risk. The gap count shows the research and the plans.
- The layers of the cover show the alerts that arrive. The next section tells the rule of the layers.
- The kinds go from physical events to technical outages. A new adapter adds its new codes to `TAXONOMY` in its pull request, with a class in the atlas.

## The cover rule

The owner of the project decided this rule on 2026-11-15. The target is the most redundancy at each layer, not the least that passes the gate.

- Independence is a measure of each layer. It is not a filter. A shared origin or path does not lower a plan and does not refuse a source.
- The cover of a class is a vector of layers, from the adopted sources with no risk:
  - `adopted` counts these sources.
  - `paths` counts the most of these sources with a known path and no shared part. A second path to the same origin counts in full at this layer.
  - `origins` counts the known origins of these sources that issue the class.
  - The distinct channels of delivery are a later layer.
- A parent class counts at each leaf code. A leaf code of a class is a code of the taxonomy under it with no code under it.
  - A source reaches a leaf code through the class, the leaf code or a code between them.
  - An origin counts at a leaf code when it issues the code or an ancestor of it.
  - Each layer and the gap count take the leaf code with the most. Thus two sources of two different children are not a pair.
- No layer replaces another one. Each round records two measures of each layer: the cover and the total.
- The cover of a layer counts the classes with 2 or more. The total is the sum over the classes, so it shows each gain above 2.
- The gate stops a change that makes the cover or the total of a layer fall below the measure of the latest round. A real loss needs a new round whose cause names the loss.

The origins and the paths are data:

- An origin is the body that issues a signal, for example the NWS. `origins.json` is the closed list of the origins.
- A path starts with the host that the adapter reads. Then come the CDNs, the carriers and the providers, for example `cdn:akamai` or `carrier:noaaport`. `paths.json` is the closed list of the parts.
- The id of each part that is not a host starts with its kind. The `dependsOn` of a descriptor uses the same ids. A test of the atlas checks that each adopted adapter names each CDN and carrier of its path.
- Each source names its origins and its path. The gate checks each id against its list, and each entry of a list has a source.
- An origin or a part that the research did not find has the id `unknown`. It is a gap of the research, not a gap of the cover.
- A layer does not count an unknown origin or a path with an unknown part. Each round records the two counts of unknowns (`unknownOrigins` and `unknownPaths`).

The claims of the pairs:

- A shared origin or a shared part of a path is a claim that two sources fail together. `pairClaims` gives the claim of each pair that reaches one leaf code of a class.
- A claim is data with its evidence, and it can be wrong. A later check compares each claim with the joint outages of the health log.
- Each source of a pair with a claim stays in each layer. The claim changes only the count of distinct paths or origins.

## The lifelines and the needs

The module `lifelines.ts` of the core holds the FEMA Community Lifelines and the needs of a person under them (AL-106).

- `LIFELINES` holds the codes of the 8 lifelines, in the order of FEMA. `LIFELINE_LABELS` holds their names, as FEMA writes them.
- The source is the Community Lifelines Implementation Toolkit, version 2.1 (2023). Version 2.1 added Water Systems as the 8th lifeline.
- A need is a thing that a person uses each day. It has a code, a lifeline, a level, a unit and an amount for each person each day.
- The levels of a need are `life`, `health` and `comfort`. `NEED_ALERT_LEVELS` gives the level of an alert when a need of each level is at risk.
- The unit of a need is in the grammar of `@mark1russell7/quantity`, for example `L`, `kcal` or `{dose}`.
- `NEEDS` holds only the needs with a default amount from an official source. Each one has the title, the URL and the date of its source.
- The module names no person, no household and no place. The people and their amounts are input data.
- `lifelines.lock.json` holds the codes of the lifelines and of the needs, and a test holds the lock.

## The route and the delivery step

The core function `route` gives the escalations at a time. Each escalation is one incident, one level and one person.

- The levels of an incident and a person are the levels of its starts and its deliveries, and the assessed level.
- The assessed level counts only when it is higher than those levels and the person has a policy for it. So the level does not go down.
- The level `digest` has no escalation, and a delivery of the level `digest` does not count. The digest tells it (see "The digest").
- Only the highest level continues. A lower level ends at the start of a higher level, so its repeats stop.
- An escalation continues until an acknowledgment, the end of the incident or the end of the person. An acknowledgment of a level also covers each lower level.
- The end of an incident is its expiry, or the time when it stops being live.
- The end of the person: a live incident no longer reaches the person (the assessed level is `none`). Each escalation of the person ends at that time, so its repeats stop. A lower level that still reaches the person does not end the escalation.

The start of an escalation is the time at which its level first applied. The runtime writes each start to its log. After a restart, each step comes at its time from the same start.

The runtime also writes each end of a person to its log (`EscalationEnd`). Each end closes an episode of the person in the incident:

- When the threat comes back to the person, a new episode starts. Its sends get new message keys, so a channel does not drop them as repeats.
- An item of the log belongs to the episode of its time. An acknowledgment before the start of a new episode does not cover it.
- An earlier episode continues only to cancel its deliveries with no cancel.

Each end has a reason (`EndReason`). The runtime sends no message for an end of either reason.

- `ended`: the threat left the person. An end with no reason is an end `ended`.
- `muted`: a mute of the person changed. The assessment gives the mute in its field `muted`.
- A mute with the effect `absent` gives the level `none`, thus the escalation of the person ends.
- A mute with the effect `silent` keeps the level and puts the episode in the silent mode. The start of a silent episode has `silent: true`.
- A change between loud and silent ends the episode at once. The next episode starts in the new mode in the same pass.
- A silent episode sends one quiet message at most. It sends its step 0 only when the person has no delivery of the incident. It does not exhaust.
- An acknowledgment before an end `muted` still covers the next episode. Thus a change of a mute does not alert the person again.

The runtime does one delivery step in each pass, after the system reports:

1. It polls each open receipt of a channel with the acknowledgment `poll`, one time in each interval. A receipt that the person acknowledged gives an acknowledgment.
2. It writes the start of each new escalation and the end of each person that the incident no longer reaches.
3. It sends each step that is due, and it cancels the repeats of each escalation that is over.
4. It writes the result of each call to the log at once, after the call.

Each call of a channel has a time limit. A failed call writes nothing, so the next step decides it again. Before it goes again, a call waits for the time that the channel tells, or for the retry time of the configuration.

A send that passes its time limit stays in flight, because the provider can accept it later:

- No second send of its key starts until the first send ends, or until the flight limit `flightLimit` ends. The flight limit is not shorter than the time limit.
- A late send that the provider accepts gets its delivery in the log at the next step. Thus its acknowledgment and its cancel work.
- After the flight limit, a second send goes. On a channel that repeats, a late first send that lands after it gets no delivery in the log, and its stop goes again. On a channel that does not repeat, it gets its delivery when the log has no delivery of the key. Else the step lists its key in `duplicates`.
- A send that the channel accepts in time, and whose write to the log fails, also gets its delivery at the next step. Thus no second send goes.

Each send of a key has a new copy id: the run id, `-` and a count. It has only letters, digits, `_` and `-` (`COPY_ID`), because a stop puts it in the path of a URL. The channel can have a copy that the log does not keep:

- A copy past its flight limit.
- A copy whose send failed with no answer: a time-out, a network failure or a server failure.
- A copy of a key that the log already has, with another receipt.

On a channel that repeats, the step stops such a copy by its copy id. The next copy goes in parallel. The step does not cancel by the delivery key here, because that cancel also stops the next copy. A failed stop goes again at a later step. A stale copy that the channel accepts later gets its stop again.

Each failed send with no answer adds a copy. Thus an outage of the channel adds a copy at each retry. The stops of a channel that is down do not grow with the copies:

- A step with a failed stop on a channel marks the channel as down. A step whose stops on the channel all end well marks it as up.
- On a channel that is down, each step sends only the first ready stop: the probe. The other stops wait. Thus an outage costs one stop at each retry.
- A failed stop goes to the end of the order. Thus the next probe is another copy, and one bad copy does not hold the others.
- After a good probe, the other stops go at the next step. The step wakes the loop, and the next step comes within one retry.
- The wait before the next probe starts at the retry. It doubles after each failed probe, up to `probeLimit` (60 seconds by default).
- A good answer of a down channel to a send, a poll or a cancel moves its next probe to the next step. Thus the stops go soon after an outage.
- A channel with `maxInFlight` in its descriptor gets no more calls in progress at the same time. Pushover sets 2, from the rules of its API.
- A call that has no free place waits for a later step. The end of a call wakes the loop.
- A call keeps its place until it ends or its flight limit passes. Thus a hung call does not hold its place for all time.

The Pushover channel tags each emergency message with its delivery key and its copy id. A cancel of a receipt goes by the delivery key. Thus it also stops the repeats of a copy whose receipt the log does not have. A crash after a send and before its write is such a case. A stop of one copy goes by its copy id.

The log keeps each copy on a channel that repeats, and its end. Thus a restart does not lose the stop of a hung copy (AL-32):

- Before each send on a channel that repeats, the step writes an `attempt` event with the delivery key, the channel and the copy id.
- The `delivery` event of an accepted send has the copy id. It ends the copy.
- A `refused` event ends the copy of a send that the channel refused in its time limit.
- A `settled` event ends a copy that needs no stop. Either the channel refused its send after its time limit, or a stop of the copy went after the end of its send.
- The state has the open copies: each try with no end. The first step after a restart stops each of them by its copy id.
- A stop of a copy whose send did not end does not end the copy. The channel can accept that copy later, and then its stop goes again.

A write of the `attempt` event that fails throws, and the send does not go.

The log also keeps the calls of the channels of each pass in a `calls` event (AL-147). The fold changes nothing for it:

- Each call has its channel, its kind (`send`, `status`, `cancel`, `copy` or `probe`), its end time and the kind of its failure.
- The event has the time of the last passed fetch of the copy. It shows that the network of the copy worked.
- The placement plan reads these calls from the logs of the live copies. They measure the chance of a push or call service with no status page.

The log also keeps each refused send. A refused send is a refusal, a bad key, a full quota or a quota in its reserve, in the time limit of the send:

- The `refused` event has the delivery key, the channel, the kind and the retry time.
- The state keeps the last refusal of each key. A delivery of the key removes it.
- A start of a run and a refusal drop each refusal whose retry is at or before their time. Thus the state keeps only the refusals that wait.
- A step writes its refusals after all of its deliveries. Each refusal keeps the count of the deliveries of its channel before it.
- After a restart, the first step keeps the wait of each refusal. Thus the quota of a channel holds across a restart.
- The heartbeat reads the refusals of the state at the start. Thus a restart does not end the fail of a refused channel.

A channel rule (`ChannelRule`) of a person keeps or removes the steps of a plan for some incidents (AL-43). The function `ruleSteps` applies the rules in `route`:

- A rule has kinds (prefixes of the taxonomy), an optional subject and channels. With `only`, only the steps on the channels stay. With `except`, those steps go.
- A rule applies only to an incident with the status `system`, `test` or `exercise` (`RULED_STATUSES`). No rule changes the plan of a real warning.
- When two rules apply, a step stays only when each rule keeps it. Thus the order of the rules has no effect.
- The route keeps the indexes of the rules that apply and of the removed steps in `Route.ruled`. A route with no rule that applies has no field `ruled`.
- The indexes are of the configuration of the pass. A reload that changes the path of a drill during a run gives other indexes for the same run.
- The rules do not change the why record of the route.
- A plan with no step sends nothing. `escalate` gives it the state `exhausted` at its end.

A policy can have a subject (`EscalationPolicy.about`, AL-43). The function `policyFor` gives the policy of a level for an incident in `route` and in the check of a drill:

- An incident with the status `system`, `test` or `exercise` gets the first policy of the level whose subject matches a subject of the incident. The match is `matchSubjects`, the match of the channel rules.
- In a system of paths (`PATH_SYSTEMS`), a subject with an id matches each subject that overlaps it (`nodesOverlap`). An example is a region of a carrier and a product of the region.
- Each other incident, and an incident with no such policy, gets the first policy of the level with no subject. Thus no policy with a subject changes the plan of a real warning.
- When two policies of a level match one incident, the first one in the list applies. An example is a policy about `alerts.drill` and a policy about `alerts.drill` with an id.
- The channel rules apply to the chosen policy. The why record does not change.
- A person with policies of their own gets no policy of the configuration, also no policy with a subject.
- An example: a policy of `notice` about `alerts.drill` with a call. The failure of a push drill then calls the person, and a real notice stays a push.

A recipient has no problem from `recipientProblems` before it gets alerts:

- A person who watches a place or a subject has a policy of the level `life-safety` with no subject.
- No two policies have the same level and the same subject.
- No rule keeps a life-safety kind, or the coverage of one, below `life-safety`. A rule with no kinds applies to each kind.
- Each rule names kinds of the taxonomy, and the quiet window has a good time zone and good local times.
- Only a policy of the level `digest` has a daily time. The daily time has a good time zone and a good local time.
- A policy of the level `digest` with no daily time needs a quiet window of the person. Else the person gets no digest.
- Each channel rule has one or more kinds of the taxonomy, and each of its channels is a channel of the instance.

The message of a send takes its text from one report of the incident. That report is the latest one with the severity and the urgency of the incident. The body has the instruction first, then the area and the description. The channel cuts the text to its limits.

## The exhausted escalations

The core function `exhaustions(routes, channels, reports)` gives the exhausted escalations at a time (AL-21). The runtime gives them to the system fold of the next pass.

- Only an incident with the status `actual` has an exhaustion. A drill run, a test and an exercise have none.
- A plan with no step has no exhaustion, because a channel rule empties such a plan on purpose.
- A plan whose channels ask for no acknowledgment at its level has no exhaustion. `asksForAck(policy, channels)` gives this rule.
- `ackLevels` of a channel descriptor gives the levels at which the channel asks for an acknowledgment. Pushover asks only at `life-safety`, its emergency priority.
- A channel with the `ack` `none` has no `ackLevels`. The schema refuses this contradiction.
- The person who watches the subject `alerts.person` with the id of a person gets the exhaustions of that person. A person never gets its own exhaustion.
- The exhaustion report keeps the level of the escalation. Thus the quiet window of the watcher applies, and an `urgent` exhaustion is quiet at night.
- An exhaustion report has the status `system`. Thus it has no exhaustion of its own, and the chain stops at one step.
- The repeats of the first person continue after the exhaustion. An acknowledgment of the first person cancels the report and the sends of the watcher.
- When the copy that reports the shared facts changes, the old copy cancels its line and the new copy opens one. The watcher can get a second push.

## The send limit

The core function `limitRoutes` applies the send limit of each person to the routes of a pass (AL-72). The limit keeps a burst of new incidents away from the phone.

- Each level below `life-safety` has a count: the most new escalations of one person in one window. A `life-safety` escalation has no limit.
- The defaults are 6 at `notice` and 12 at `urgent` in one hour (`DEFAULT_SEND_LIMITS`). The busiest hour of one person before the burst of 2026-11-18 had 4 and 8.
- The field `sendLimit` of the configuration changes the window or a count. The window is one minute to one day, and each count is 1 or more.
- The count of a person and a level is the incidents with a delivery of the level in the window. The deliveries of the other copies count, thus the limit applies over all the copies.
- Each delivery in the window counts, not only the first delivery of the incident. Thus a new episode of an incident from before the window counts after its send.
- The limit counts escalations, not messages. An escalation with a delivery in its episode sends its later steps with no limit.
- A new escalation has a send and no delivery in its episode. It gets a place in the order of the age of its event (`eventAge`, AL-14), then of its first due time, then of its anchor. The age is the time since the onset of an incident of the urgency `past`, for example an earthquake. Each other incident has the age 0. Thus a late report of an old event does not take the place of a current one.
- A new episode is a new escalation. Thus an older copy that opens each episode again after the ends of a newer copy stays in the limit.
- A send in flight or a refused send keeps its place, because its due time is early.
- A route with a send in flight, or with an open copy in the log, gets a place before each other new route. It does not get a hold, because the phone can already have its message.
- A new escalation with no place gets a hold. The hold is an event `hold` of the log of the copy. It is not shared.
- One event tells the hold of each person with the same incident, level, episode and time (`groupHolds`, `EscalationHold.others`). It has at most 1,000 persons (`HOLD_PERSONS`). Thus the events of a burst grow with its incidents, not with its incidents times the persons.
- One event also tells the start of each person with the same incident, level, episode, time and mode (`groupStarts`, `EscalationStart.others`). An older build reads only the first person. Its next step starts the others again, and it sends no delivered step again.
- The step makes its routes in parts of the persons when it has more than 20,000 pairs of a live incident and a person (`PART_ROUTES`, `routesInParts`). It keeps only the routes with work, for example a send, a cancel or a poll. It also keeps each route of a person with a check-in. Thus the held routes of a burst do not stay in memory.
- The rules of the limit and of the throttle read one person at a time. Thus the parts give the same sends and events as one list. A turn of the event loop comes between two parts.
- `DeliveryStep.routeCount` counts each route, also a route that the step does not keep. The line of the routes in the view reads this count.
- A held escalation sends nothing in its episode. Its cancels go. It has no exhaustion and no overdue send. The next digest tells its incident.
- A person with a hold in the window gets one private notice of the kind `system.limit.held` (AL-81). Its address is the person, thus no other person gets it.
- The person is the only fact of the notice. Thus a later hold in the window gives no new report. The line ends one window after the last hold.
- The notice names the held alerts from the highest level, at most 3 (`HELD_SHOWN`), and the count of the rest (AL-98). Its text comes from the first report of the line.
- A hold of a private report does not count (`heldPersons`). Thus a held message of the operator, or a held notice, opens no notice.
- Only one copy reports the notice (`reportsShared`), as for a low balance. Each copy counts the deliveries of all the copies, thus each copy holds the same burst.
- The notice takes a private place of the person. Thus a burst of alerts does not hold it, and the throttle does not stop it.
- A copy takes a share of each count for each other copy that it cannot read: 1 divided by 1 plus the count of such copies (`limitShare`).
- A copy that it cannot read is in the stage `unread` (no read for 60 s), or it has no read from the start of its watch.
- Thus two copies that do not see each other send the full count together, not two times the count. Each share has one place at least.
- The overshoot is limited to the first 60 s of a split. Two copies that start in a split take a share at once.

A refused send backs off. Its wait doubles after each refusal of its key in a row, up to 10 minutes (`REFUSAL_LIMIT`).

- The state keeps the count of the refusals of each key in a row (`refusalStreak`). The wait is `retry` times 2 to the power of the count, up to the limit (`refusalWait`). Fault case 7 takes its schedule from `refusalWait`.
- The log keeps the last refusal of a key until its retry time plus `REFUSAL_LIMIT`, or plus its wait when the wait is longer (`refusalKept`).
- Thus a refusal of another key in a burst, or a restart, does not set the wait back to `retry`. A delivery of the key ends the count.

## The observe mode of a new source

A new source starts in the observe mode (AL-73). It sends nothing below `life-safety` until its rate passes a gate.

- The mode of a source is an event `mode` of the log of the copy. Its id is `mode:<source>:<mode>`, so each mode keeps its first time.
- A source that went live does not observe again. Each copy judges its own sources, so the event is not shared.
- The first start with modes seeds each source of the configuration as `live`. A source of context only starts in the observe mode.
- An incident is held when each of its reports comes from a source that observes. A source that this copy does not operate counts as live.
- An incident with a delivery, an escalation start or a hold is not held. A send in flight has a start and no delivery.
- A held incident starts no escalation and no digest entry. The cut comes before the routes and the digest of the delivery step.
- An incident that reaches a person at `life-safety` goes out. The operator gets a note: the kind `system.health.observe-life-safety`.
- The note stays open while the incident reaches a person at `life-safety`, also after its send.
- A held incident that reaches a person at `digest` or higher is missed (`missed` of `observeCut`). Its source gets the line `observe/<source>/cut` (AL-275).
- The kind of the line is `system.health.observe-cut`, minor and future. Thus the owner gets it in the digest, and no push.
- The headline gives the count of the missed incidents and the first 8 characters of each id, 5 ids at most. Thus no cut is silent.
- The line updates when a new incident is missed, and it ends when the source holds no missed incident.
- The verdict (`observeVerdict`) replays the incidents of the source from the last 24 hours. Each person gets the level of each incident.
- Each cap is the send limit of the person times `limitShare`, with 1 at least. The digest cap is 20 entries in one day.
- The verdict passes when the source has 24 hours in the observe mode and no person passes a cap. Then the source goes live.
- A verdict that fails after 24 hours opens the line `system.health.observe`. Its text is the reason.
- The reason names each person by number, with no id: "person 1: 7 notices in 1 hour, limit 6".
- The log holds the reports and the start of the mode. Thus a restart does not start the 24 hours again.
- `GET /status` gives the mode of each source. A source that observes also has its hours, its rate in each hour, its highest share and its reason.

A source can skip the observe mode only with a reason and a volume bound (AL-275). The field `observeSkip` of its descriptor gives them.

- `observeSkipOf` refuses a skip with an empty reason, a bound count that is not a positive integer, or a window that is not positive.
- A source with a skip goes live at its first pass. The reason of its event `mode` is `skip: <reason>`.
- A source with a skip that observes from an earlier build goes live at its next pass.
- The bound is a live gate. `overBound` counts the distinct reports of the source in the window that ends at the pass.
- A source over its bound counts as a source that observes in the cut. Thus the cut holds its incidents, and the owner gets the cut line.
- The text of the line gives the counts: "The source is over its volume bound: 3 reports in 1 hour, bound 2."
- When the count falls to the bound, the cut sends the held incidents, and the cut line ends.

## The throttle

The core function `throttleRoutes` applies the rise-only throttle of each person, channel and stream to the routes of a pass (AL-72 part 4). It comes after the send limit.

- In one window, a channel sends a second message of a stream to a person only at a higher level.
- By default, there are two streams: the system lines (the kinds of the family `system`) and the alerts (each other kind). Thus a health notice does not stop a weather notice, and a weather notice does not stop a health notice.
- With the streams `family`, each family of the alerts is a stream. The family is the first part of the kind, for example `met` of `met.flood`. The system lines stay one stream.
- The kind of the incident of a route, or of the report of a delivery, gives the stream. The report comes from the merge state. A retirement removes a report and its deliveries together, thus a delivery in the window always has its report.
- A private incident (`addresses`, AL-92) is its own stream, by its anchor. Thus only its own deliveries count in its bar, and a system line does not stop it. Its intake has its own gates: a check of repeats and a daily cap.
- A later report with a smaller id changes the anchor of an incident. After the end of a route, a new route then has another stream. Two private reports in one incident are rare, thus the worst result is one more push.
- A delivery of a report that the copy does not know is in the stream of the system lines. The copies share the reports of the alerts, but not the system lines. Thus such a delivery is a system line of the other copy.
- An alert delivery of the other copy can come before its report. Then the worst result is one more push. The other choice can stop a weather notice under a system line of the other copy, and only the digest then tells it.
- A send at the same level or at a lower level does not go. It gets a suppression with its reason: `same-level` or `lower-level`.
- The suppression is an event `suppressed` of the log of the copy. It is not shared. Its field `over` has the highest level of the stream in the window.
- A suppression does not end. Thus a suppressed send does not go late, also after its window.
- The default window is 30 minutes for each person, channel and stream (`DEFAULT_THROTTLE`).
- The field `throttle` of the configuration changes the window, the key, the streams or the levels with an exemption. The window is one minute to one day.
- The key `channel` has one window for each person, channel and stream. The key `incident` has one window for each person, channel, stream and incident.
- A level with an exemption always sends. The default exemption is `life-safety`. Thus a `life-safety` alert of a new incident goes at once, and each step of its escalation goes until the acknowledgment.
- The sends of a level with an exemption count in the bar of the other levels. A digest has no throttle, and it does not count.
- The bar counts the deliveries of the other copies, thus the throttle applies over all the copies.
- A send in flight, or a send with an open copy in the log, goes. Its level counts in the bar.
- The other sends of a pass go in the order of their due times, then of the anchor, the episode, the step and the channel.
- An escalation with a suppression and no delivery has no exhaustion. The next digest tells its incident.
- A system line ends with a cancel of its sends, not with a send. Thus the throttle does not stop the end of a line.
- The send limit stays. It counts the new escalations of each level over all the channels, and the throttle counts the messages on each channel.

The default window comes from a replay of the burst of 2026-11-18, with made-up ids (`packages/core/fixtures/burst-2026-11-18.json`).

- The burst gave 171 messages to one person on one channel in 22 minutes: 130 at `notice` and 41 at `urgent`, in two waves 9 minutes apart.
- With a window of 15 minutes or more, the replay gives 2 messages in the burst: the first notice and the first urgent message. A window of 10 minutes gives 3.
- On 2026-11-16 and 2026-11-17, the shortest time between two messages that did not come at the same time was 32 minutes.
- The default window, 30 minutes, is in the range from 15 to 32 minutes. It keeps the burst at 2 messages, and it stops no separate message of a normal day.

## The down channels

The runtime reads the results of its own calls, because the path of the alerts has no second status source (AL-65).

- `channelRuns(runs, step)` adds the calls of one delivery step to the run of each channel. The runtime keeps the runs in memory.
- Only the failed calls `send`, `status` and `probe` of the kinds `network`, `timeout`, `server` and `auth` count (`COUNTED_FAILURES`).
- The kinds `consent`, `quiet`, `expired`, `refused`, `reserved` and `rate-limited` do not count. They are facts of a person, a message or a quota.
- An accepted send or a probe success in a step ends the run of its channel. The failed calls of that step start no run.
- A run opens a line at `failures` failed calls over at least `span`. The field `channelDown` of the configuration gives them, and the defaults are 3 and 60 s.
- Thus one pass with three people does not open a line: its failed sends come at one time.
- A run opens a line only when the network of the copy works. A failure `server` or `auth` is an answer of the provider.
- Else a source fetch with success after the first failed call and before a later one shows the network. A copy that is offline opens no line, and its outside check tells of it.
- An open line ends at a good call at or after its onset: an accepted send or a probe success. A restart empties the runs, and an empty run does not end a line.
- The watch of the runtime (`channelWatch`) calls the probe of each channel with a probe. A channel with no probe keeps its line until an accepted send.
- The first probe comes 1 minute after the start. After a good call, the next probe waits 15 minutes (`PROBE_IDLE`). Thus a quiet channel gets a probe too.
- A failed probe counts in the run. Thus an outage with no message opens a line before the next alert needs the channel.
- After k failed probes in a row, the next probe waits 1, 2, 4 and up to 30 minutes (`PROBE_BACKOFF`). Three failed probes open a line about 3 minutes after the first.
- A probe past the call limit is a `timeout`, and a probe that throws is a `network` failure. The message of a failed probe goes into no report and no log.
- The probes run with the fetches of a pass. Thus a probe success ends the line in the view of the same pass.
- A run that starts to open a line, and an accepted send on a down channel, wake the next pass at once.
- The probe of Pushover reads the limits of the application (`apps/limits.json`). The probe of Twilio reads the balance of the account (`Balance.json`). The two reads send nothing and cost nothing.
- The facts of the line are the copy, the channel, the onset and the cause. A new count gives no update, and a new cause gives one.
- The cause `key` comes from a last failure `auth`. Its headline tells that the provider refuses the key, and that it is not an outage. This fault does not end by itself.
- `loadConfig` adds one channel rule for each channel of each person (`channelDownRules`). The report of a down channel goes on each other channel of the person.
- The subjects of the report hold the endpoints of the channel. The layer `delivery` of the interests has an edge from each endpoint to each person with a contact on the channel. Thus only these people get the report.
- A report of a status source with the same endpoint key is a separate incident. The link of the two is planned in the relevance work (AL-35).

## The digest

The core function `planDigests` gives the digests at a time (AL-64). A digest is one message each day for each person. The runtime sends it in the delivery step, after the escalations.

- A person gets a digest when the person has a policy of the level `digest` with no subject.
- The field `daily` of that policy gives the digest time: a time zone of the IANA database and a local time `HH:MM`.
- A policy with no field `daily` uses the end of the quiet window of the person.
- Each step of the policy sends one message on its channel. The field `at` of the step adds a wait after the digest time.
- In a gap of the local time, the digest time is the end of the gap. When the local time goes back, the digest time is the first such instant.

The digest time of a pass is the last digest time at or before the time of the pass. A digest tells these incidents:

- Each live incident at the level `digest` for the person. The system got it at or before the digest time. A later incident waits for the next digest.
- Each incident that a quiet push of `notice` or `urgent` told in the quiet window, after the digest time before. Thus the morning digest tells again what came in the night.
- Each incident that the send limit held or the throttle stopped after the digest time before, when the person has no message of the incident (AL-72).
- Each fault of the system that ended in its hold time and that no digest told. It started after the second digest time before.

The rules of the entries:

- Each incident is one entry, by its anchor. An incident of the night has the highest level of its quiet pushes.
- An incident of the level `digest` goes in one digest of each step. A louder delivery to the person keeps it out, because the person already has its message.
- A system line with a report after its last digest delivery goes in again (AL-275). The new report must come at or before the digest time.
- Thus the next digest tells the new state of an updated line, for example a cut line with a new held incident.
- A digest of the same digest time that told an incident of the night keeps it out.
- A held incident has the highest level of its holds. A digest of the same digest time that told it keeps it out.
- The entries go from the highest level to the lowest, then from the earliest receipt. The faults of the system that ended come last in their level.
- A digest with no entry sends nothing.
- A runtime that was down at the digest time sends the digest when it comes back, until the next digest time.

The record of a digest:

- The key of the message comes from the person, the digest time and the step (`digestKey`). Thus a send after a failure has the same key.
- An accepted digest writes one delivery of the level `digest` for each entry (`digestDeliveries`). Its key comes from `digestEntryKey`.
- The merge state keeps each delivery. Thus a restart and each other copy know the incidents that a digest told.
- A failed send writes nothing, and the digest stays due. The flight limit and the refusals apply as to each other send.
- A copy of rank N waits N times the rank delay of the level `digest` before a send. On an exclusive channel, the rank floor applies.
- Each step of a person sends one digest for each digest time, across the copies. A digest delivery of the step at or after the digest time keeps the step quiet.
- Thus the entries that only one copy knows, for example its own system reports, wait for the next digest. A night entry of that kind gets no second message.
- The title gives the count of the entries. The body has one line for each entry, after its level when that level is not `digest`.

## The status messages

A person can get two status messages. The field `status` of the person in the configuration turns them on. Without it, the person gets none.

- `daily`: the local time and the zone of the status of each day. The status tells the threat level of each place, the sources that are down, the other copies and the open alerts.
- `changes: true`: one message at each change of the threat level of a place. The threat level is the highest level of the live real incidents at the place for the person.
- `calm`: the time that a place stays below its level before the fall gives a message. The default is 30 minutes (`DEFAULT_STATUS_CALM`). A rise gives its message at once.

The rules of `statusStep`:

- Each message is a private system report of the kind `system.status.daily` or `system.status.level`. It reaches the level `notice` at most. Thus the policy `notice` of the person gives its channels, and the quiet window applies.
- An alert of the level `digest` changes no threat level. It is in the daily status only.
- The daily status lists the open alerts by the level, then by the relevance for the person (the value of the reason `reach`), then by the anchor.
- An alert that ends and starts again in the calm time gives no message. A place falls to the highest level of its calm time.
- Only one copy starts a message (`reportsShared`). The exchange gives the status messages to the other copies, thus a handover or a restart sends no message again.
- Each copy has the message in its merge state. Thus another copy sends it when the first copy stops before its send. The ledger keeps one send of each message.
- A runtime that was down at the daily time sends the status when it comes back.
- The message of a place with no alert ends after 24 hours (`STATUS_CLEAR_HOLD`).
- A level of `none` tells only that the system has no open alert at the place. The daily status also tells the sources that are down.

The counter `alerts.status.messages` counts the messages that a copy started. Its attributes are the type and the new level, and it names no person and no place.

## Levels and the first night rule

| Level | What it does |
| --- | --- |
| `life-safety` | It wakes the person, sounds through silent mode and escalates until acknowledged. |
| `urgent` | A push at once, without the break through Do Not Disturb. |
| `notice` | A push in the day. In the quiet window of the person, a quiet push that the next digest tells again. |
| `digest` | The next digest: one message each day for each person. |

The first assessment is a table of data: `DEFAULT_ASSESS_POLICY`. The policy puts each kind in a class. Each class has two lookups: the highest level for the severity and the highest level for the urgency. The level of the table is the lower of the two.

| Severity | Life-safety class | Other kinds |
| --- | --- | --- |
| `extreme` | `life-safety` | `urgent` |
| `severe` | `life-safety` | `urgent` |
| `moderate` | `urgent` | `notice` |
| `minor` | `notice` | `digest` |
| `unknown` | `life-safety` | `digest` |

| Urgency | Life-safety class | Other kinds |
| --- | --- | --- |
| `immediate` | `life-safety` | `urgent` |
| `expected` | `life-safety` | `urgent` |
| `future` | `urgent` | `notice` |
| `past` | `digest` | `digest` |
| `unknown` | `life-safety` | `notice` |

So an incident is `life-safety` when each of these conditions is true:

- The status is `actual`.
- The kind is in the life-safety class.
- An area of the incident contains a watched place.
- The severity is `severe`, `extreme` or `unknown`.
- The urgency is `immediate`, `expected` or `unknown`.

A kind is in the life-safety class when its warning tells the people at a place to act at once to save their lives. They take shelter, leave, or go to high ground. The class holds tornado, flash flood, extreme wind, hurricane, typhoon, storm surge, fire, tsunami, earthquake early warning, debris flow and volcanic eruption. It also holds the national emergency (EAN), evacuation, shelter in place, civil danger, civil emergency, and chemical, biological, radiological and nuclear hazards. For these kinds, an unknown value counts as high, because a miss costs more than a false alarm. A tornado watch has the urgency `future`, so it is `urgent`: a push at once that does not wake the person.

Some dangerous kinds are not in the class. Their danger comes over hours, or it is on the road or at sea. These kinds reach `urgent` at most:

- extreme heat, extreme cold, a coastal flood, a river flood, a winter storm and a blizzard.
- a dust storm and a snow squall, which are dangers to drivers.
- the marine kinds, and ashfall. The ashfall codes are children of `geo.volcano`, not of the eruption.

A severe thunderstorm with the destructive damage threat is also not in the class. The damage threat tags of the NWS and the Wireless Emergency Alert handling of the issuer are inputs of AL-31.

An earthquake has its own class. Its report tells of shaking that occurred, so its urgency is `past`. The table of the class has a window (`pastWithin`) of eight hours (AL-14). In that window after the onset, `past` counts as `immediate`. Most late first reports come after a read gap of the copy, so a short window stops exactly those reports. A message of an event older than one hour (`AGE_LINE_AFTER`) tells its age in its first line. The reason `table` then has `recentPast`. With no onset or no time, the age is unknown, and `past` counts as `immediate`.

So an earthquake is `life-safety` when its status is `actual` and its severity is `extreme` (MMI VIII or more) or `unknown`. Its urgency must be `immediate`, `expected` or `unknown`, or `past` in the window. The severity `severe` (MMI VII) gives `urgent`. After the window, a report is a `digest`. `LIFE_SAFETY_KINDS` has the codes of both classes, because each of them can reach `life-safety`.

Each lookup only grows with the severity and with the urgency. So a more severe or more urgent incident does not get a lower level. Tests hold this order and the rule above for each value.

The level for a person is the highest level at the places of the person. A rule of the person can lower the level of some kinds at some places. For example, warnings at the places of other people can come as `urgent`. At each place, the first rule that matches applies, and a rule does not raise the level.

An incident can have lines (`Incident.lines`): one for each report that gives its values, with the areas of that report. The merge gives the lines only when their values differ. Then the table level at a place comes from the lines whose areas hold the place. It is the highest level of those lines.

For example, an earthquake has one line for each band of its shaking. A place in the outer band gets the level of that band, not the level of the center. The reason `place-table` tells the reports of the lines at the place. A rule of the person then applies to that level. A seeded gate holds the rule: the level of an incident is the highest level of each of its lines alone.

The assessment reads no clock. The caller gives the time `at`, and only a window `pastWithin` reads it. The escalation reads `now`, so it holds the night rule:

- Each person can have a quiet window (`PersonWatch.quiet`): a time zone, and a start and an end in local times, for example `22:00` to `07:00`. An equal start and end give the full day.
- In the window, each send below `life-safety` is quiet. A `life-safety` send ignores the window. It wakes the person.
- A channel with no silent mode, as a call or a text, sends no quiet message. It gives the kind `quiet`. The step stays due, and it goes at the first try after the window.
- The quiet value is for the time of the send. A step that became due before the end of the window and goes out after it is not quiet.
- `inQuietWindow` is `inWindow` of `@mark1russell7/algebra/clock`. It calculates the local time in the time zone of the window. Thus the window follows the change to and from daylight saving time.
- Tests hold a window across midnight, the two days of the change, an hour that occurs two times and an hour that does not occur.
- A bad window gives no quiet send. A message that is too loud is not a miss. `quietWindowProblems` finds the bad window.
- The system does not use the Quiet Hours of Pushover. The core holds the one rule, so each channel follows the same rule.

Each assessment has its reasons: the gate that stopped it, the class, the two lookups, the places and the rules. The UI shows them.

The table becomes the calculation of AL-31. The calculation multiplies the probability that the event is real and the harm of the event. It compares the result with the cost to interrupt the person at that time. Each factor comes from a public measure, not from a value that a person sets.

The shadow score (`shadowScore`) is the first step. It operates next to the table. It decides a level only through the score rule of a person (step 4, below):

- The priors (`ScorePriors`, format `alerts-priors/2`) are data. For each prefix of a kind, they give the verified share of its warnings and the deaths and injuries of one event. For each CAP certainty value, they give a probability.
- Format 2 adds the harm in one area under one active alert of a kind, for each significance (`KindPrior.under`). The measure counts each event under an alert, so it holds the probability of the event.
- The optional field `KindPrior.causes` gives the share of the deaths of a kind from one cause, for example `co-poisoning`. The shadow score does not read it.
- Each cause share keeps its cited counts (`CauseRead`): the deaths of the cause and all the deaths that the source counted. `causeShareOf` of the rates gives the pooled share. Its interval holds the Wilson interval and the share of each source.
- A planner multiplies the deaths of a kind, the share of a cause and the share of that cause that a step averts. A cause with no cited count is absent.
- An incident with a significance and a measure of its alerts gets the basis `alert`. Its expected harm is that measure. The longest prefix of the kind with a measure of that significance decides.
- An observed event gets the basis `event`. The measure under an alert also counts the alerts with no event, thus it is too low for an event that occurs.
- On the basis `event`, the probability of an observed event is that of the certainty `observed`. The probability of a warning is the verified share of its kind. The measure of the warnings decides over the certainty word of the sender. Each other incident gets the probability of its certainty.
- For each field, the longest prefix of the kind with that field decides. A prefix ends at a dot, as in `hasKind`.
- Each value has its interval. The score keeps the key of the priors that gave each factor, so the UI tells the source. A factor of the table `under` also keeps the significance and the kind of area.
- The expected harm (`expectedOf`) is the probability times the deaths, and the probability times the injuries. `mul` of `@mark1russell7/interval` rounds each interval outward. Thus the interval holds each exact product.
- Each count of the priors is from 0 to `Number.MAX_SAFE_INTEGER`. Thus each product has a finite interval.
- A factor that the priors do not give makes a score with no read. The score names each missing factor. It does not take 0 or a default value.
- `assessWithShadow` adds the score as the last reason of an assessment with a reason of the table. The level and the other reasons stay those of `assess`. A seeded gate test holds this. An assessment whose reason `score` holds the score gets no second score.

The priors come from the base rates of the package `rates` (`priorsOf`). The file `packages/core/src/data/priors.json` holds them, and the entry `@mark1russell7/alerts/priors` gives them. A test of `rates` holds the file equal to the priors of `data/rates.json`:

- The verified share of a kind is the own share of IEM Cow. It is the share of the warnings that a storm report of the same hazard verified. Its interval is the gate interval of the share.
- A share with a reason of no read gives no prior. A phenomenon that Cow does not verify gives no prior.
- The deaths of one event of a kind are its deaths over its events. Each sum adds the NCEI types of the kind. The injuries are the same.
- The interval of the deaths and of the injuries is the hull of two intervals and the value. The exact Poisson interval of the count over the events (`poissonInterval` of `@mark1russell7/rigor-statistics`) holds a small count. Thus a count of 0 gets a wide interval, not a point at 0.
- The percentile bootstrap over the years holds the change from year to year. Its seed comes from the kind and the field. It applies only when each year has an event. Otherwise a draw of the years can have no event.
- A kind with no event in the years gives no prior of deaths and no prior of injuries. Thus the score has no read for that kind.
- The probability of a CAP certainty is the middle of its band. Its interval is the band.
- The harm under an alert of a kind and a significance comes from the section `under` of format 4. It is the harm in one kind of area over the areas of that kind (`areaTypeOf`). Its interval is that of the deaths of one event, with the areas as the units.
- `areaTypeOf` takes the kind of area with more placed events of the kind. On a tie, the kind of area with more areas decides. On a tie of the areas too, the counties decide.
- A kind with no NCEI kind gives no harm under an alert. NCEI does not measure its harm, and 0 is not a measure.

The deaths of one NCEI event are too high for some kinds: NCEI enters many events of these kinds because a person was hurt. An example is rip currents. Thus format 3 of the base rates (`alerts-rates/3`) adds the section `under`, the harm under an active alert. Step 4 of AL-31 takes the priors of each alert from it (format 4). The gate does not read it at this time:

- The alerts come from the archive of the VTEC alerts of IEM (`watchwarn.py`), one national request for each month. The requests do not ask for the marine phenomena (`MARINE_PHENOMENA`, with the reason).
- An alert is one event number of one office, in one VTEC year, for one phenomenon and one significance. A watch of the Storm Prediction Center and a tropical alert have a national number. Their alerts count one time for all the offices (`NATIONAL_NUMBERS`, with the reason). The measure checks this list against the data (`numberingDoubts`). A doubt is a warning of the workflow.
- A kind of the taxonomy adds the alerts of its phenomena. An example is `met.heat.extreme`, with the excessive heat and the extreme heat warnings.
- The harm of a kind under an alert is the deaths and injuries of the NCEI events of the NCEI kind of the alert kind. The function `nceiKindOf` gives that NCEI kind, with the same prefix rule as the score. An event is under an alert when an alert row of the same county or zone (UGC) is active. The time of the event is from its begin minus one hour (`UNDER_MARGIN_MS`) to its end.
- The section also has the NCEI harm of each kind in the years, so the share of the harm under an alert is a division. It also counts the events that the join cannot place, by reason: marine, area, time zone or time.
- NCEI gives its own state codes to the territories and the waters. The join reads them (`NCEI_TERRITORIES`, `NCEI_WATERS`). A water event meets only the rows of its marine zone, for example a hurricane warning of `GMZ335`.
- A county event meets only the county rows of an alert, and a zone event meets only its zone rows. Thus an alert of zones and the events of counties have no common harm.
- Format 4 (`alerts-rates/4`) gives the areas of each kind and significance, and the harm in them, in counties and in zones, in each year (`byArea`). An area is one alert in one county or zone. It counts one time, in the VTEC year of the alert.
- Format 4 also gives the placed events of the NCEI kind in counties and in zones (`placed`). The prior of an alert takes the kind of area with more events.
- Format 5 (`alerts-rates/5`) adds the distinct UGC codes of the alert rows of each year, in counties and in zones (`codes`). A place is in one county and in one zone. Thus the areas of a kind in a year, over the codes of that kind of area, give the alerts in one place.

The level of the table of an alert comes from its CAP severity and urgency. The archive of the VTEC alerts has no CAP fields. Thus the workflow `cap.yml` counts the CAP fields of the new NWS alerts in `data/cap.json` of the package `rates` (format `alerts-cap/1`):

- The NWS API keeps the alerts of approximately 7 days. Two measures each week read the whole UTC days that no earlier measure read, at most 6 days.
- One alert counts one time. It is an actual alert with one operational VTEC code of the action `NEW`. The measure counts the other alerts by reason.
- The counts are in the UTC month of the time `sent` of each alert, for each VTEC code, as `severity/urgency/certainty`.
- Each measure uploads the whole file, and the next measure adds to it. A person examines the file and commits it from the artifact.
- The NWS sends alerts each day. Thus a day of the window with no alert is a gap of the API. The measure gives a warning, and the file keeps the count of each day.
- The replay of the table over the archive takes the CAP fields of each VTEC code from this file (step 4b of AL-31).

The replay (`replayOf` of the package `rates`, format `alerts-replay/1`) puts the table and the score on the alerts of the archive:

- A type is one kind of the taxonomy and one significance. Its keys are the CAP fields of its VTEC codes in `data/cap.json`.
- Each key gets the level of the table at a place of the person, and the expected deaths of the shadow score.
- The alerts of a type in one place in a year come from its areas. Its areas in counties go over the counties of that year, and its areas in zones over the zones.
- At each risk value, the replay gives the sends at `life-safety` in one place in each year. A send at `life-safety` wakes a person at night.
- The rule sends at `life-safety` when the table gives it, or when the expected deaths are at the risk value or higher. Thus the table stays the floor.
- The replay also gives the sends of the score alone, the sends that the score adds, and the sends that the floor keeps.
- A type with no read of the place or of the CAP fields is not in the curve. The replay names each such type.
- The replay uses the CAP fields of the recent alerts for the alerts of all the years.
- Each run of `cap.yml` writes the replay with the committed base rates and priors.

The runtime reads the committed priors at its start (`committedPriors` of the package `rates`). A fault of the file stops only the score, and each alert goes on:

- The map route gives the score of each incident that reaches a person (the field `shadow` of each incident of the view).
- The log keeps the score at the start of each escalation (the field `shadow` of the event `escalation`). Thus a later study can compare each decision of the table with its score. A score of a log line from before the basis `alert` has no field `basis`. Its basis is `event`.
- `shadowDifferences` gives each pair of incidents where the table and the score disagree. The table gives one incident the higher level. The score gives the other more expected deaths and more expected injuries, and the intervals do not overlap. Thus the rule needs no weight between a death and an injury.

The score rule of a person (`PersonWatch.score`, step 4 of AL-31) lets the score decide a level, with the rule of the replay:

- The rule has a risk value above 0. An incident gets `life-safety` when the expected deaths of its score are at the risk value or higher. Thus the risk value of the replay curve gives the sends of the rule.
- The table stays the floor. The rule raises the level of the incident and of each line. It does not lower a level, and the rules of the person still lower the raised level.
- The list `except` holds the prefixes of the kinds that the rule does not examine. For these kinds, the table decides. An example is the kinds of the beach (`met.rip-current`, `met.surf`, `met.beach-hazards`): they hurt swimmers, not a person who sleeps.
- The quiet table of the sources of other copies (AL-76) is not raised.
- The reason `score` follows the reason `table`. It gives the risk value, the score and the field `raised`. A score with no read does not raise.
- The rule reads the priors in the policy (`AssessPolicy.priors`). The runtime adds the committed priors to the policy only when a person has a score rule (`policyWithPriors`). With no priors, the reason has no score, and the table decides.
- A person with no rule gets each assessment of the table. A seeded gate test holds this. The value of each person goes in the private configuration.

## The service

The runtime operates as one service of `@mark1russell7/service`. Its entry is `packages/runtime/src/main.ts`. Only that file uses `run()`, and only that file reads a real clock.

The loop of the runtime is the worker `passes`:

- The worker does one pass at a time. After a pass, it sleeps until the wake time of the pass, or until `wake()`.
- The function `loopTimes` gives the times of the loop from the limits of the runtime. No time of the loop is set by hand.
- The bound of a pass is the longest fetch limit, plus two calls of the delivery. A failed pass waits its retry, and the wait doubles up to the shortest interval of a source.
- A pass has at most `FETCHES_AT_ONCE` (1,000) fetches in flight. A live copy has far fewer sources, so each due fetch starts at once. Only a start of the capacity lab reaches this number.
- The loop reads two clocks. The monotonic clock of the lifecycle gives its waits and its bounds. The wall clock gives the instants of the runtime.
- A test gives `fakeClock` and `fakeWallClock` of `@mark1russell7/algebra/clock`.

The service keeps the loop alive and safe:

- The check `passes.progress` gates the liveness. It fails when a pass takes longer than its bound, or when the next pass is later than its bound. Then the supervisor stops the process and starts it again.
- The drain holds the pass in flight. Its cap is the cap of the profile, plus the bound of a pass. Thus a shutdown does not cut a pass.
- The service closes the log in the phase `tear down dependencies`, after the close of the worker. Thus no pass writes to a closed log.
- The API on the loopback address gives `GET /status`: the time, the wake time, the sources, the sends and the conflicts of the last pass. It also gives the reason when the loop is stuck, and the files of the start. The probes have a port of their own.
- The API also gives `GET /map`, the `MapPayload` of the last pass. The section "The map" tells its parts.
- The API also gives `GET /health`, the `HealthPayload` of each part of the system. The section "The health route" tells its parts.

The function `openInstance` makes the instance of the owner from the private configuration:

- The sources are the NWS API and IPAWS. The channels are Pushover, and the Twilio call channel when `secrets.env` has its keys.
- The keys of Twilio are `TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET` and `TWILIO_FROM`. An API key signs each request.
- The optional key `TWILIO_TEXT_FROM` adds the text channel. It holds the registered sender of texts: a phone of a 10DLC campaign or a verified toll-free phone.
- The instance does not text from `TWILIO_FROM`. Without `TWILIO_TEXT_FROM`, the text channel and the texts of the outage call are off.
- A spend entry of a provider of a channel gives the cap of the channel. The count of the cap is in `quotas.sqlite`.
- The cap also keeps the own count: the cost of the sends of this copy alone. The reads of the spend of the provider do not change it (AL-91).
- Each pass writes the use reads of the cap of Twilio into `use.json` when they change. The format is `UseRead` of `@mark1russell7/stack-spend`.
  - The count read has the part `meter:twilio-<copy>` and the source `count`. Its amount is the own count, in US dollars.
  - The provider read has the part `account:twilio` and the source `provider`. It is the last spend of the account that Twilio gave in the month.
  - The date of each read is a date of the time zone of the cap.
- The spend entry of Twilio also gives the watch of the balance: one read each day, and its floors.
- Each entry of the field `limits` gives the watch of the use of one hard limit (AL-111). The section "The use report" tells its lines.
- The field `chain` gives the stack of the alert chain (AL-90): a stack document with a layer of risks, and the subjects that tell the state of its parts. A live incident about a subject tells that its part is down. The runtime gives a `RedundancyState` for each goal of the layer.
- The watch of a limit of GitHub reads the usage report of the account one time each day. The first read comes 20 minutes after the start.
- The token of the reads is in the key `tokenKey` of the limit, or in `GITHUB_BILLING_TOKEN`. A fine-grained token needs Plan (read) of a user, or Administration (read) of an organization.
- A fine-grained token has one owner: a user or one organization. Thus each account needs its own key. The limits with one key share one client.
- The used amount is the sum of the net amounts of the products of the limit in the month, in UTC.
- The limit is `monthlyUsd`, or the smallest budget of the organization that stops the paid use of its product (the field `budget`, or the first product).
- The level comes from `useStates` of `@mark1russell7/stack-spend`. The reader loads it and the client of GitHub at its first read.
- Each source gets the watch of `sourcePlaces`. Thus a source gets the region codes, and a position only when the place shares it with that source.
- The User-Agent of each request names the project and its page. It names no person.
- The times of the delivery come from facts of the channel. A call has a limit of 10 seconds. The poll goes at the pace of the emergency repeats, 30 seconds.
- A failed call goes again after one time limit of a call. The flight limit is two time limits.
- The limits of the lateness use the quantile 0.99, at the level 0.95.

The instance does not start when it finds one of these problems:

- a missing secret, or an API token that does not have the form of a Pushover key (30 letters and digits)
- each problem of `parseConfig`: the JSON, the schema, the references and the fields of each address on its channel
- some keys of Twilio and not all, or a key of Twilio with a bad form
- the key `TWILIO_TEXT_FROM` with no keys of Twilio, or a value of the key that is not in E.164 form
- a step of a policy on a channel that the instance has no sender for. Without the keys of Twilio, the call channel has no sender. Without `TWILIO_TEXT_FROM`, the text channel has no sender.
- a step on a channel with a cost, when the configuration has no spend entry for a provider of the channel
- a cap of the news reader with no federation rule of the language models, or a rule with no organization
- a watch of a limit of a provider with no reader, or a limit of GitHub with no value for the key of its token
- a place that no regional source covers. Usually the place does not have a code of each level: the zone, the county, SAME, the state and the country. A source with the coverage `global`, for example the SWPC, covers each place with no code. Thus the check does not count it.

The field `news` of `copy.json` starts the news reader (AL-34). With the field `cap`, language models read the items that the free rules flag:

- The runtime has no API key of the models. The host proves its identity with the token of its Google Cloud machine, and the Anthropic API gives an access token with a short life.
- `secrets.env` holds the ids of the federation rule: `ANTHROPIC_FEDERATION_RULE_ID` and `ANTHROPIC_ORGANIZATION_ID`. The ids `ANTHROPIC_SERVICE_ACCOUNT_ID` and `ANTHROPIC_WORKSPACE_ID` are optional.
- A cap with no rule id stops the start. A rule id with no organization also stops the start of a copy with a cap.
- One read of the ladder is one request at most. The ladder holds the worst cost of that request in `quotas.sqlite` before the request goes. Thus the port asks no second time after a failure.
- Each call has a client span `chat <model>` and points of the histograms `gen_ai.client.operation.duration` and `gen_ai.client.token.usage`. A failed call also has `error.type`. The signals hold no text of the news.

A script and a procedure make the records of a test of the news reader. No record holds the title or the address of an article:

- `scripts/news-compare.ts` compares the ladder with one model at low effort on the labelled items, with the real models. It costs money, and `--cap` is the most that it costs. An item that a model did not read gives no verdict, and the record has the cause. With the settings of `otel.env`, the script exports its signals. The comparison has the span, the log record and the histogram of a call, with the outcome in `alerts.news.compare.outcome`.
- The procedure `alerts.news.week` gives each report of the news source in the last days, with its kind, its place and its probability: `POST /tell/alerts.news/week`, on the listener of the intake of the operator. Only the token of `tell.token` gets it. The input is `{ days }`, from 1 to 31, and the default is 7.
- The record of `alerts.news.week` counts the articles that the reader kept with no point, because they give no report. With a cap, it has the spend of the month. The field `read` is `false` for a window with no good fetch.
- The span, the log record and the histogram of `alerts.news.week` have the outcome in `alerts.news.week.outcome`.

A procedure gives the ask to the owner for the next copy, from the front file of `placement-plan.ts` in the private folder:

- The procedure `alerts.placement.ask` reads `placement-front.json`: `POST /tell/alerts.placement/ask`, on the listener of the intake of the operator. Only the token of `tell.token` gets it. It has no input.
- An ask has the provider, the region, the cost, the steps, the limit of cost of a month and the rights of the key. Its provider has no live copy.
- The answer has `ok: false` and a list `holds` when the front does not carry an ask. An assumed shared need, no joint measure, no limit of cost, a failed price read and a front older than 7 days each hold it.
- The list `open` of an ask names what it does not settle. Examples are a limit that the provider does not hold, and a provider with no measured chance.
- The option `--cost-limit` of `placement-plan.ts` gives the limit of cost. A spend entry of a channel provider holds the ask.
- The procedure opens no account and calls no provider. No account and no cost exists before the answer of the owner.
- The signals have the outcome in `alerts.placement.ask.outcome`: `ready` or `held`. The span and the log record have the codes of the causes in `alerts.placement.ask.holds`. No signal names a provider.

The environment gives `PORT` (8080), `PROBE_PORT` (9090) and `SERVICE_PROFILE` (`local`, `daemon` or `pod`). The folder `ALERTS_HOME` (`.alerts` in the home folder) holds the private files: `config.json`, `secrets.env`, the log `runtime.sqlite` and the outlines of the zones `shapes.sqlite`. It also holds the counts of the quotas, `quotas.sqlite`, the use reads of the caps, `use.json`, and the copy of the transit catalog, `transit-catalog.json`. The file `canary-ages.json` holds the measured ages of the canary checks, and `request-times.json` holds the measured times of the requests. The file `kept-pages.json` names the status pages with no history that the runtime reads, for example `{"pages": ["hetzner"]}`. The file `kept-reports.json` holds their reports. After 30 days of reads, they give a measured input of the placement. No repository holds them. A problem of `secrets.env` names its line and its key, and no value. The output of a failed pass shows no value of `secrets.env`.

Each runtime takes the lock `home.lock` of the folder at its start, before it reads or writes a file of the folder (AL-58). The lock is the instance lock of `@mark1russell7/service/host`:

- While a live runtime holds the lock, a second runtime on the folder stops at its start. It writes no event, it fetches nothing and it sends nothing. The supervisor starts it again after its backoff.
- The shutdown releases the lock last, after the log closes. A lock of a process that stopped is stale, and the next start removes it.
- The test `home-lock.test.ts` starts the entry on a folder that the test holds. The entry stops with the error `HomeHeld` and writes no file.

After each pass, the runtime gets the outlines of the zones of the watched states. It stops before the next fetch of a source of the NWS API (`refreshUntil`). A fetch of another host does not limit it. A broken file of outlines goes into quarantine, and the runtime gets the outlines again.

The runtime also reads the transit feeds near the places:

- At the start, the copy `transit-catalog.json` gives the feeds of service alerts whose box meets a watched place. The runtime reads `MAX_TRANSIT_FEEDS` (40) feeds at most, the smallest boxes first.
- Only this choice reads the position of a place. No request holds a position.
- After a pass, the runtime reads the catalog again when the copy is one day old. The read is a conditional GET. The host of the catalog has its own place in the pace, so the read does not stop a source.
- A failed read keeps the copy, and the runtime tries again after one hour.
- When a new copy changes the chosen feeds, the profile `daemon` stops the runtime one time. The supervisor starts it with the new feeds. Each other profile tells the operator to start it again.
- A start with no copy reads no feed. The first read of the catalog gives the copy and the restart.

### Steps of the wall clock

A step changes the wall clock and not the monotonic clock, for example a correction of the system time. A change of `CLOCK_STEP_ABOVE` (2 seconds) or less is a drift, not a step. The instance gives a frame clock to the runtime, the loop and the channels. The clock is `frameClock` of `@mark1russell7/algebra/clock`, with the drift limit `CLOCK_STEP_ABOVE`:

- In a frame, the time is the wall time at the mark plus the monotonic time since the mark. Thus the time does not go back in a pass.
- At the start of each pass, the runtime reads the step since the last mark. Then it marks a new frame.
- The runtime writes each step to the log as the event `clock`, with its size. The fold of the event moves each own instant of the state by the size.
- Then the delivery step and each balance watch move their times in memory by the same size. `Pass.stepped` gives the size to the hooks, and the heartbeat moves its times.
- The mark comes after the write. Thus a failed write leaves the step to the next pass, with the same id `clock:<n>`.
- After the step `n`, each id from a time gets the tag `~<n>`: the fetches, the ends of a list and the refused sends. Thus a repeated time gives a new event.
- The rebuild of the log moves the parts of the merge before each clock event. Thus the rebuild equals the fold.

The own instants move. They are the times of the runtime:

- the receipt time of each report, and each time of a system report
- the fetches, the health, the deliveries and the end marks
- the escalations and the refusals

The instants of others do not move. They come from the clocks of the sources and the channels:

- the times of a report of a source: `sent`, `effective`, `onset`, `expires` and `ends`
- `asOf` of an end mark
- the time of an acknowledgment
- each instant of an event that another copy wrote

### The check of the log at the boot

At the boot, the instance opens the log with `openCheckedRuntimeLog`. A broken log file does not stop the runtime:

1. The function checks the file with `PRAGMA quick_check`. A new file and a log in memory get no check.
2. The check or the open finds a broken file. Then the salvage copies each event that it can read into a temporary file, in the order of the log.
3. The broken file goes into the quarantine folder `runtime.sqlite.broken-<time>` next to the log. Its companion files go with it. The time is the boot time in UTC, for example `20261116T120500Z`. Then the temporary file takes the path.
4. Then the runtime appends one event `recovered` for each quarantine folder, with the id `recovered:<folder>`. The event has the kind of the fault, the counts of the salvage, the flag `whole` and the first 10 problems.
5. The fold of the event adds a recovery to the state, and the view gives the log report of it. A later step of the wall clock moves the time of the recovery.

The flag `whole` is true only when the salvage read each part of the file with no problem and lost no position. A file that is not a database gives no lost positions, but `whole` is false.

A fault that is not a broken file goes to the caller, for example a lock or a folder at the path. Then nothing moves, and the boot fails. Fault case 12 of the testkit tests this boot. It becomes a gate when the testkit opens the log with `openCheckedRuntimeLog`.

The quarantine folder stays. Examine the disk of the computer, and keep the folder until you know the cause.

The steps 1 to 3 are `openCheckedEventLog` of `@mark1russell7/sqlite`. A record in the quarantine folder keeps the cause and the counts. A crash in a step leaves the record or the broken file, and the next boot completes the steps.

The runtime appends the events of step 4 at each boot, from `listRecoveries` of the home. An event that the log has changes nothing. Thus a crash before the append loses no report.

A WAL, SHM or journal file with no database file also goes into a quarantine folder. Its event has the fault `orphan-journal`. A quarantine folder with no record gives the fault `no-read`.

### The snapshot of the start (AL-105)

The log keeps each event, thus the fold of the whole log grows with the age of the log. The snapshot of the start keeps the state and the entry index at one position of the log. The next start reads the snapshot, and it folds only the events after that position.

- The snapshot is in its own file `snapshot.sqlite`, next to the log. The store is `foldSnapshot` of `@mark1russell7/sqlite`.
- After the good start, a pass writes the snapshot at most once in each 30 minutes of the wall clock (`START_SNAPSHOT_EVERY`). The write is one transaction. A failed write keeps the old snapshot.
- The mark of the snapshot is the position and the id of the last event of the log.
- Each part of the state is one row: one row for each report, each delivery and each end mark. The views `merge` and `escalationEnds` get no row, because the read joins the two sides again.

The start reads the snapshot only when its key and its mark agree with the log. The key has these parts:

1. `FOLD_VERSION`. A change of the fold raises it. A test pins the hash of the snapshot of seeded logs for each version. Thus the test fails until the change raises the version.
2. The id of the first event of the log, and the count of its `recovered` events. A new log and a salvage give a new key.
3. The hash of the context of the fold: the health options, the retention with its defaults, the link policy and the expectations.

The sources are not in the key (AL-306). The snapshot keeps the fields of each source with a fetch before the mark, or `null` for a source that was not in the configuration:

- A source with the same fields keeps the snapshot.
- A source with a fetch that is not in the configuration now loses its health. The rest of the snapshot stays.
- A source with a fetch that is new in the configuration or has other fields gives a fold of the whole log. The line of the read names it.
- A source with no fetch before the mark gives no change. Thus a new source keeps the snapshot.
- A snapshot with no record of the sources gives a fold of the whole log.
- A property test holds each case against a fold of the whole log.

The snapshot holds only the fields of a source that the fold reads (`HealthSource`: `id`, `interval`, `slowAfter` and `maxQuiet`). Thus a change of the title, the kinds or the origins of a source keeps the snapshot (AL-156). The types hold this rule: `FoldContext` and the health functions take only `HealthSource`.

The upgrade from version 10 finds the old snapshot with the old key, which has the sources. It removes the health of each source with no fetch, and it writes the record of the sources.

The store also checks that the log has the event of the mark at the position of the mark. In each other case, the start folds the whole log:

- The file has no snapshot, or a snapshot of another key or of another log.
- The read of the snapshot throws. Then the output has the name of the error.
- The file is broken. Then it goes into the quarantine folder `snapshot.sqlite.broken-<time>`, and the store starts empty.
- The file does not open. Then the runtime starts with no store.

The snapshot is a copy of a fold of the log. Thus the loss of the file loses no event. After a salvage of the log, the entry clears the snapshot.

The output of each start has one line for the read. The line gives the position of the snapshot and the count of the events that the start folded. It has counts and positions only.

The property test of the cadence also checks the snapshot. It writes the rows of the live state at each position of a random log. Then it starts from the rows at the last position, at the position before it and at the half of the log. Each start gives the state, the size of the entry index and the times of entry of the whole log.

### The host on one computer

The module `host.ts` gives the host of the live instance as data. A boot task starts a supervisor, and the supervisor starts the runtime:

- `node src/install.ts install` installs the boot task, and starts it. A boot task needs an elevated shell one time. `remove` stops the supervisor and removes the task. `status` gives the state of the task, the result of one readiness probe and the times of the outside check. It exits with 1 when the runtime is not ready or the check is too short.
- After each install, and after each change of `config.json` or `secrets.env`, start `status` when the ready wait passed. A runtime that is not ready sends no alert, and only its log tells it.
- The boot task starts the supervisor at the start of the computer, before a logon. It starts the supervisor again 1 minute after a stop.
- On Windows, the boot task starts the supervisor in a headless console (`conhost.exe`). A stop of the task ends only that console. Then the input of the supervisor closes, and the supervisor stops the runtime and itself (AL-141).
- The supervisor starts the runtime with the profile `daemon` on the ports 4750 and 4751. The runtime is ready when `/readiness` passes, in its startup budget plus one readiness interval.
- The supervisor uses `/liveness` each 10 seconds. After 3 failures in sequence, it stops the runtime and starts it again. A stuck loop fails the liveness.
- A failure across a standby of the host does not count, and a failure in the 60 seconds after the wake does not count (`standby.ts`). A closed lid can put a Windows host in a standby. On Windows, a probe that is more than 10 seconds late tells the standby. On the other platforms, a step of the wall clock past the monotonic clock tells it.
- A stop goes as the message `shutdown` on the IPC channel, because a Windows process cannot catch a signal of its parent. Then the runtime drains its pass.
- The stop grace is the sum of the caps of the phases of the runtime, plus 2 seconds. After the grace, the supervisor stops the process tree. The supervisor holds the grace in its phase `tear down dependencies`.
- The host keeps its files in the folder `host` of `ALERTS_HOME`: the task file, the locks, the discovery files and the logs of the runtime.

A lock keeps one runtime on the computer. The live instance runs from a checkout of its own, not from a working copy. Thus a change of branch does not change the code that runs.

#### The memory status file (AL-256)

The runtime with the profile `daemon` writes `host/logs/runtime-memory.json` one time in each minute (`memory-status.ts`). The file is one line of JSON of less than 2 KB. An operator reads it on a small host with little free memory, where a read of the log is not possible. The worker `memory-status` of the service writes it with a write and a rename.

| Field | Value |
| --- | --- |
| `format` | `1`. A change that a reader cannot read gets a new number. |
| `at` | The time of the write on the wall clock. |
| `startedAt` | The start of the process. |
| `readyAt` | The good start: the startup of the service and one pass. A runtime that is not ready has no value. |
| `host` | `MemAvailable`, `MemTotal`, `SwapTotal`, `SwapFree` and `Cached` of `/proc/meminfo` in bytes. `swapInPages` and `swapOutPages` are the change of `pswpin` and `pswpout` of `/proc/vmstat` since the last write. A host with no `/proc` has no value. |
| `child` | `rss`, `heapUsed`, `heapTotal`, `external` and `arrayBuffers` of `process.memoryUsage()`, and `heapLimit` of V8, in bytes. |
| `blocks.least` | The least size of a counted block: 2000 ms. |
| `blocks.counts` | The count of the blocks over `least` of each phase, for the 8 phases with the most blocks. The phase of a block is its longest phase. |
| `blocks.others` | The count of the blocks of the other phases. |
| `blocks.longest` | The 5 longest blocks, each with its phase, its size `ms` and its start `at`. |

`node scripts/block-counts.ts` of `packages/runtime` reads this file one time on the host. It gives the count and the rate of the blocks of each phase since the good start. It also gives a verdict for the steps before the view. The exit code is 0 for a run of 2 h or longer with no block there, 1 for a block there, and 3 for no verdict.

The counts and the longest blocks start at the good start, when the watch of the event loop starts. The file only shows the memory. It changes no setting of the runtime.

### The deploy of new code (AL-89)

The live path of the checkout is a link to one of two checkouts, the slots `<live>-a` and `<live>-b` (`slots.ts`). `deploy.ts` changes the live code through them. Its header tells each command.

- `deploy.ts adopt` makes the checkout at the live path slot `a`, and the live path a link to it. Start it one time.
- `deploy.ts stage <commit>` checks out the commit in the slot that the link does not name. Then it installs and checks the code there.
- A stage checks four things: the install, the file of the outage bundles, the private files and the load of the code.
- On Linux, the heavy steps of a stage operate in a scope of the user manager. The scope has a memory limit and a low weight of the processor.
- `deploy.ts swap <a|b> <commit>` points the link at the staged slot in one step. A swap to the old slot goes back to it.
- The swap is a compare and swap (AL-167). It refuses when the link names the target slot already, or when the target slot has another commit.
- `stage`, `swap`, `relink`, `adopt` and `fold` hold the deploy lock `host/deploy.lock`. A second deploy on the host stops at its start.
- Each start of the runtime writes `host/running.json`: its process, its slot and the commit of the stage of that slot.
- `install.ts restart` and `deploy.ts status` compare that slot with the link. A runtime of the other slot gives exit code 1.
- On Windows the link is a junction. The swap removes it and makes a new one. A start in that short gap fails, and the supervisor starts the runtime again.
- A swap stops no process. The runtime takes the new code at its next start. `node src/install.ts restart` from the live path starts it at once.
- A swap back to older code is a rollback. Do it only when the new code wrote no new kind of event to the log.

The package links of each slot resolve in that slot (AL-144):

- On Windows, pnpm makes junctions with absolute targets. A checkout that moves to slot `a` keeps links to the live path.
- After a swap to slot `b`, those links name slot `b`. Then each start from slot `a` fails with a missing package.
- Thus `adopt` installs slot `a` again at its new path when a link names the old path.
- A swap refuses when a link of either slot resolves outside its slot. `deploy.ts relink [a|b]` installs a slot again at its path.
- For the live slot, stop the boot task before `relink`.

A new fold version gets its snapshot before the next start (AL-153):

- A new `FOLD_VERSION` makes the next start ignore the old snapshot. Then the start folds the whole log.
- On a small host, that fold can take longer than the ready window. The supervisor stops each start in its fold, and the work of the fold is lost.
- The stage and the swap read `FOLD_VERSION` of the two slots. When it changes, they tell the steps.
- `deploy.ts fold` starts `main.ts fold` of the live slot on the live home. The mode folds the log, writes the snapshot and stops.
- The mode has no service, no listener and no window. It does not change the start marker or the last good set.
- The lock of the home folder refuses the fold while a runtime runs. Thus stop the runtime, swap, fold, and then start the runtime.
- A fold version change with an upgrade of the old snapshot needs no fold step. A fold step then only writes a new snapshot.
- A change of a private file can change the snapshot key too (AL-220). A new or changed source is not in the key, but it can give a fold of the whole log (AL-306).
- `deploy.ts files <name> <source>` writes the file. It reads the key before and after the write. It folds before the start when the key changes, or when a source is new or changed.
- A stage tells a new or changed source with the steps of a fold. When no source with a fetch changes, the fold step reads the snapshot, thus it is short.
- New files that give no key get the old text back. Thus do not write `config.json`, `secrets.env`, `copy.json` or a part by hand.

One encrypted source gives the keys and the settings of each copy (`private-source.ts`):

- The source is one JSON file that SOPS encrypts for the age key of each host. It stays out of this repository. SOPS encrypts each value and keeps the names in the clear.
- `shared` has the keys with one value for all copies. `copies.<id>.keys` has the keys that each copy has with its own value.
- `copies.<id>.only` has the keys that only this copy needs. `copies.<id>.settings` is the content of `copy.json`, and it can be absent.
- `deploy.ts keys <source> --check` is the gate. It decrypts nothing. It gives the count of the keys and the names of the gaps, and no value.
- The gate fails when a copy of the source lacks a key of `keys` that another copy has. It also fails when `secrets.env` of the host does not have the names of the source.
- The gate refuses a source with a value that is not encrypted.
- `deploy.ts keys <source>` starts `sops` with no shell and writes `secrets.env` and `copy.json` with the steps of `deploy.ts files`. The decrypted text goes to no other file.
- The write refuses to remove a key of the host. The flag `--drop` permits it. A new host with no `copy.json` names its copy with `--copy <id>`.
- SOPS finds the age key of the host by its own rules, for example with the variable `SOPS_AGE_KEY_FILE`. The host needs the program `sops`.
- `deploy.ts keys <source> --seal --recipient <age>` puts `secrets.env` and `copy.json` of the host into the source. It makes the source when there is none, and it changes no file of the home folder.
- The seal needs `sops` 3.10 or later, because the clear text goes only to its standard input. The recipients of the source stay, and `--recipient` adds one.
- A key with the same value in each copy goes to `shared`. `--only <name>` marks a key that not each copy needs. A gap between the copies stops the seal, and the source stays as it is.
- A second host cannot read a source that is not encrypted for it. Thus the first seal gives the recipient of each host.

The two slots keep each start on the code of one commit:

- A checkout and an install in the live tree do not stop the runtime. The runtime keeps its code until its next start.
- A start during that install loads the files of the tree at that time, some old and some new. Then the runtime can fail, or it can operate with a mix of code.
- Thus a deploy does not check out or install in the live tree. It uses `stage` and `swap`.

The supervisor keeps the code of its own start:

- The supervisor loads its own files only at its start. A swap and a restart of the runtime do not change them.
- The parts of the supervisor are the files of `SUPERVISOR_FILES` (`supervise.ts`, `host.ts`, `standby.ts`, `hold.ts`, `webhook-relay-host.ts`, `webhook-relay.ts`, `exchange-http.ts` and `loop-notice.ts`) and the version of `@mark1russell7/service`.
- `host.ts` gives the ready spec, and `@mark1russell7/service` measures the window. Thus a change of the ready window is a change of the supervisor.
- The supervisor measures each start of the runtime from its spawn to the first pass of `/readiness`. The file `host/runtime.ready.json` keeps the last 20 times (AL-84).
- The window is 120 s until 5 ready starts. Then it is the worst time plus the worst minus the best, from 35 s to 10 minutes.
- A missed start makes the next window at least two times longer, to 10 minutes. A ready start removes the missed starts.
- `install.ts` reads the same file with `hostReadyWindow`, thus it waits for the window of the next start. The supervisor does not read the old file `host/start-times.json`.
- `stage` and `swap` compare these parts in the two slots. Each of them prints the parts that change, or one line that tells no change.
- A change of a part needs a restart of the boot task. On Linux, the boot task is a user unit of systemd.
- The restart of the boot task is a step of the operator. Until that restart, the old supervisor starts each runtime with its old ready window.
- A supervisor older than AL-89 starts each runtime from the real path of its slot, not through the link. Thus it starts the old code until that restart. `stage` and `swap` tell it.

A deploy has these steps, in this order:

1. `deploy.ts stage <commit>`. Read its line about the supervisor.
2. `deploy.ts swap <slot> <commit>`, with the slot and the commit that the stage tells.
3. With no change of the supervisor, `node src/install.ts restart` from the live path.
4. With a change of the supervisor, the operator restarts the boot task. This restart also starts the runtime on the new code.
5. `node src/install.ts status` after the ready wait.

The plan of a deploy names step 4 when the stage tells a change of the supervisor. Without step 4, the new code operates under the old supervisor.

### The outside heartbeat

The runtime cannot tell the person that it stopped. A check of Healthchecks.io tells it. The module `heartbeat.ts` gives the hook `onPass` of the runtime:

- After each pass with no error, the hook pings the check. A ping of the same kind goes once in each 60 seconds. When the pings stop, Healthchecks.io alerts the owner: the process stopped, the computer stopped, or its network is down.
- A pass in which a channel gave `auth`, `refused` or `rate-limited` to a send pings `/fail`, because then the system cannot tell the person.
- A pass with an overdue send pings `/fail`, whatever the kind of its failures. An overdue send is due, and it has no delivery `overdueAfter` after its due time. A reset or a server error that lasts thus also pings `/fail`.
- `overdueLimit` gives `overdueAfter`: one pass limit and two full tries, each to its flight limit and its retry. It is 140 seconds for the instance. The due time comes from the log, thus a restart keeps it.
- A send that a channel gave `reserved`, `consent`, `quiet` or `expired` does not ping `/fail`, and it is not overdue (`REFUSAL_FAULTS`). A `consent` refusal is the choice of the person: a STOP reply.
- A `quiet` refusal is a quiet message on a channel with no silent mode, as a call at night. An `expired` refusal is a message that expired before the send. Neither is a fault of the channel. The channel keeps the last units of its quota for `life-safety`, thus it still tells the person of the highest level.
- The body of each ping also gives the state of the quota of each channel with a quota.
- The fail of a channel holds until a send on the channel goes, or until the pass of the retry has no refusal on it. The delivery step sends a failed call again at the first pass at or after its `retryAt`. Thus the check does not go down and up at each retry.
- The fail of a channel holds across a restart. At its first pass, the hook starts from `heldOf` of the log. It gives each refusal with a retry after that pass and with no later delivery on its channel. The order of the log decides, not the times. Thus a restart does not ping `success` while the channel refuses.
- The body of a success ping gives the state of each source. The body of a fail ping gives the channel and the kind, or the count of the overdue sends and the age of the oldest. No body holds a place, a person or the text of a failure.
- The hook starts the ping and ends at once. One ping is in flight at a time, for 10 seconds or less. A failed ping goes to the log, and its text holds no ping URL. The next pass pings again.
- The key `HEALTHCHECKS_PING_URL` of `secrets.env` gives the ping URL, with `https`. The profile `daemon` does not start without it.
- The optional key `HEALTHCHECKS_LOUD_PING_URL` gives a second check: the loud check. Its integration makes a phone call to the person, and it shares no channel with the instance.
- The heartbeat has one hook for each check. A slow ping to one check does not hold the other. Without the key, nothing changes.
- The first check gets each ping. The loud check gets only the success pings (the option `successOnly` of the hook). After a fail, the first success pings the loud check at once.
- The hook of the loud check does not count a refused or an overdue send on a channel that reaches only a machine (the option `machineChannels` of the hook).
- `pingReach` gives that option to the loud check only, from the field `channelReach` of the configuration. Thus the first check gets the fail of each channel.

The field `channelReach` of `config.json` gives the reach of a channel by its id, for example `{ "webhook": "machine" }`:

- The reach is `person` or `machine`. A channel with no entry is a channel of a person. Thus a configuration with no such field operates as before.
- The load refuses a name that is no channel of the instance.
- The load refuses the reach `machine` for a channel whose facts show a person (`showsPerson`). Such a channel sounds through silent mode, repeats, takes an acknowledgement, holds one call at a time or needs an opt-in.
- The load refuses a machine channel when no contact is on a channel of a person. The loud check then has nothing to tell.
- Add the field only after each copy has the code. An older runtime refuses an unknown field of `config.json`.

The other rules of the two checks:

- The first success ping to the loud check waits for `LOUD_STEADY` after the first pass (the option `steadyAfter` of the hook). The wait counts on the monotonic clock.
- The first check holds its success pings in a group of repeated ends (the option `hold` of the hook). The section "The checks of the copies" tells the rules. A fault of the hold holds nothing.
- The loud check has a longer grace than the first check. Thus a short stop, for example a reboot, does not make a phone call.
- `install.ts status` also reads the loud check, when `secrets.env` has its key. The loud check needs the gap plus `LOUD_STEADY`.
- `heartbeatGap` gives the longest time between two success pings. It adds the period of the pings, two pass limits, the longest wait of the loop and the ping limit. Each failed pass adds a pass limit and a wait. The check lets one failed pass go.
- The period plus the grace of the check must be this gap or more: 430 seconds for the instance. `install.ts status` reads the check with `HEALTHCHECKS_API_KEY`, and fails when it is shorter.
- A new check alerts only after its first ping. Thus the first install checks that the check is up.
- The runtime also reads the flips of the loud check with `HEALTHCHECKS_API_KEY`. The section "System reports" tells the joint report (AL-148).

### The chain of tries

The outage call starts when the instance is down. So the escalation of the runtime cannot start it, and no timer of the instance operates. The module `chain.ts` gives the escalation of one person with no timer: the end of each try starts the next try.

- A `TryChain` is the channel of each try, in order. Each person gets a chain, for example two calls and then a text message.
- The end of a try is `acked`, `unconfirmed`, `failed` or `sent`. A call is `acked` only after a key press, so a voicemail is `unconfirmed`.
- `chainNext(chain, step, end)` gives the next state: the next try, `acked` or `exhausted`. A step that the chain does not have gives `exhausted`, so an old or false step starts no try.
- Thus a function with no state can operate the chain. The callback of each try carries its step, and the next callback gives the step and the end.
- `chainRun` is the fold of `chainNext` over the ends of the tries. A chain makes at most one try for each step. Its transitions replay against `CHAIN_MACHINE`. A gate of `chain.test.ts` holds the two rules.
- `outageAudit(outages, chains, records, within)` compares each outage with the records of the tries of the provider. The tries of an outage start in the time `within` after its down time, and before the next down time.
- Each person of each outage gets `acked`, `exhausted`, `open` or `untried`. `untried` shows a webhook or a start that failed. Each reach that is not `acked` is a fault of the outage call.

The package `@mark1russell7/alerts-channel-twilio` operates the chain on the server of Twilio, in three Functions. Its module `outage.ts` has a pure handler for each Function.

- `outageStart` gets the webhook of the outside check. It starts the first call of each person.
- `outagePress` gets the key of the person. A 1 moves the status callback of the live call to a URL with `acked=1`.
- `outageEnded` gets the status callback at the end of each call. It gives the next call by `chainNext`.
- A chain that ends with no key press sends one SMS message to the person (AL-56). The list must have `textMessage`, and the person must have `text`. A chain with a key press sends no text.
- The URL of each callback holds the outage, the person, the step and the version of the list. A callback of another version starts no call.
- Twilio signs each request to the press and end Functions. Thus a person outside Twilio cannot make a step. The entry is public, and it checks its own token.
- A cap counts the calls of the Twilio number in a time window. A try above the cap makes no call.
- A monthly cap counts the calls of the number from the start of the calendar month. The month starts in the time zone of the spend entry of Twilio.
- The monthly cap is the spend cap of Twilio less its fixed costs, in whole calls of 4 cents, at most 1000. Each call of the number counts, also a call of the instance.
- Each cap counts a text as one call. The recent sends are the calls of `OUTAGE_FROM` and the texts of `OUTAGE_TEXT_FROM`.
- The SMS message has at most `OUTAGE_TEXT_LIMIT` (160) code points. That is at most 3 segments of 1.4 cents, so a text costs no more than a call.
- A failed read of the recent texts goes to the log, with no number. Then the caps count the calls only.
- The setup of the runtime refuses an outage call with no spend entry for Twilio. Each problem of the monthly cap names no count, because the spend cap is private.
- The spend gate of the instance does not count the calls of the Functions as sends. The watch of the spend adds them (AL-57).
- The gate also reads the usage records of Twilio for the local month, in whole UTC days. It uses the larger of that amount and its own count, by the rule of `@mark1russell7/stack-spend`.
- `readTwilioSpend` gives the record `totalprice` less the record `phonenumbers`, from the GMT day of the start of the month. Thus the read has no rent of a number. The cap holds the rent only when the spend entry lists it in `fixed`.
- The first GMT day can hold some hours of the month before. The cap can then stop a send early, but not late.
- `spendWatch` of the runtime reads the spend of the provider each hour, from the start of the month of the cap. It notes the spend in the count of the gates. The count does not become smaller, thus the gate keeps the larger amount.
- A failed read is a note in the body of each ping of the heartbeat, and the watch reads again after 15 minutes. A read that ends in the next month does not change the count.
- The instance makes the watch of Twilio when the configuration has a spend entry for Twilio. Each pass of the runtime checks it.
- Twilio adds its usage after a delay. Thus the count can miss the usage of that delay.
- If the move of the status callback fails, the end has no `acked=1`. Then the chain calls again. That is the safe side.
- Each handler gives the script of the call as data. The Function renders it with the TwiML builders of `@procedures/notify/twilio`.
- `outageListOf` makes the list from the field `outage` of the private configuration and the recipients of `loadConfig`. The number of each person is the contact of the person on `twilio-call`.
- The version of the list is the start of its content hash. Thus each change of the list stops the chains of the old list.
- `outageListProblems` checks the list that the deploy copies from the private configuration. Each problem names no phone number.
- A gate of `outage.test.ts` follows each sequence of call outcomes through the three handlers. The calls of a person stop at the first key press, and each step makes one call.

#### The deploy of the outage call

The module `deploy.ts` of the package puts the three Functions and the list on one service of Twilio Serverless. `twilioServerlessDeploy` of `@procedures/notify/twilio-serverless` sends the requests.

- `outageDeployPlan` gives the plan: the bundles of the Functions, the list as a private asset, the build, and the variables `OUTAGE_TOKEN` and `OUTAGE_FROM`.
- A plan with a sender of texts also sets the variable `OUTAGE_TEXT_FROM`.
- The version of the plan is the start of the content hash of the files and of the build. A second deploy of the same plan reads three lists and changes nothing.
- The variables are not in the version. A new token or a new number changes only the variables.
- `deployOutage` gets the bundles from `outageBundles`, and then it deploys the plan. The module `bundle-file.ts` gives the file of the bundles (AL-112).
- The stage of a slot makes the bundles with esbuild and writes the file `packages/channel-twilio/build/outage-bundles.json`. Git does not keep it.
- The file holds the key of the build and the SHA-256 of each input file: each module of the bundles, the lockfile and the package files of the workspace.
- The key is a hash of the format, the runtime, the dependencies, the sources, the text of `bundle.ts` and the version of esbuild.
- A deploy reads the file and each input file again. It uses the bundles of the file only when the key and each hash are the same.
- A missing or old file makes the bundles with esbuild and writes the file again. A failed write gives a line, and the deploy continues.
- Thus a good file starts no esbuild, and a bundle of old code does not go to Twilio. Only `bundle.ts` imports esbuild, with a dynamic import.
- esbuild works in the folder of the package. Thus the start folder of the process does not change the bundles or the version (AL-44).
- `outageEntryUrl` gives the address of the entry. The webhook of the outside check calls it with the parameter `token`.

The runtime operates the deploy in the worker `outage` of its service (`outage.ts`), beside the worker `passes`.

- `outageSetup` reads the field `outage`, the keys of Twilio and the key `OUTAGE_TOKEN`. A missing key, a token of a bad form or a bad list stops the start.
- The setup of Twilio reads the key `TWILIO_TEXT_FROM` for the outage call and the text channel. A value that is not in E.164 form stops the start.
- With the key, the list has the text `OUTAGE_TEXT_MESSAGE`, and the deploy gives the number to the Functions. Without the key, the outage call sends no text.
- Only a person whose number is on the opt-in list gets the text. The list then has `text` for the person, and the cap counts one text for the person.
- The worker deploys at the steady time of each start: 10 minutes after the good start (`steadyWait`, AL-112). Before that time, it deploys nothing and loads no bundle. Thus esbuild does not compete with the start.
- The entry gives the deploy the file of the bundles of its slot (`fileBundleStore`). An instance with no store makes the bundles at each deploy.
- A start that does not get steady deploys nothing. Then the Functions that Twilio has stay as they are, and the outside check calls them.
- A change of the private files restarts the runtime. Thus a change of the list or of its keys goes live at the steady time of the next start.
- Once in each day, the worker deploys again. Thus a change on the side of Twilio heals in a day.
- A failed deploy goes again after a backoff: one minute, then double, up to one hour. The pass limit bounds one deploy, so the drain of the service holds it.
- `GET /status` gives the state of the last deploy: `pending`, `current` or `failed`, with its stage and its count of failures. The state holds no private value.

### A message of the operator (AL-92)

The runtime takes each message of the operator as an event of the source `tell`. Thus the merge, the routes, the send limit, the quiet window and the quota gate apply to it. The modules `tell-message.ts` and `tell-intake.ts` give its rules.

- The entry `tell` of `config.json` opens the intake: `{ "port": <port>, "dailyCap": <count>, "site": { "local": <origin>, "phone": <origin> } }`. Only `port` is necessary.
- Without the entry, the runtime has no intake. Old code refuses the entry. Thus it goes into a copy only after each copy runs the new code.
- The intake is the procedure `alerts.tell` on the loopback address, at the path `/tell`. Each call needs the token of the file `tell.token` of the home.
- The runtime makes `tell.token` at its first start with the entry, with the mode 0600. The flag `wx` keeps a file that another process made first.
- A message has a class, an item and a text. It can also have a title, a link, the persons `to` and the flag `urgent`.
- The classes are `needs-you`, `done-you-asked` and `live`. Only a message `needs-you` can be urgent.
- With no `to`, the message goes to the operator: the one person who watches each source. With no such person or with two, the intake refuses the message.
- The intake refuses a person of `to` that the configuration does not have. The text of a refusal names no person.
- The report of a message is private: its addresses are its persons. The policies of the persons route it at the level of its class.
- An urgent message is `severe` and `immediate`, thus `urgent`. Each other message is `moderate` and `expected`, thus `notice`.
- A message below `life-safety` is quiet in the quiet window of the person, as each send is. AL-97 asks the owner if an urgent message can sound.
- Each item, class and set of persons has a line of reports. At each fetch, the lines come from the live reports of each copy. They have no state of their own.
- A message with the same facts as its open line gives no report. A message with new facts updates the incident, and the escalation does not send again.
- A message with no open line starts a new incident. Thus it sends one time.
- A message `done-you-asked` also cancels the open line `needs-you` of its item and its persons. Thus the escalation of the request ends.
- A link of the local site (`site.local`), or a path that starts with `/`, goes to the phone form (`site.phone`). The path, the query and the fragment stay.
- The intake refuses each other link on the loopback address, in each form of the address. Thus a loopback link never reaches a channel.
- The intake takes `dailyCap` messages in 24 hours or fewer, by default 20. After the cap, it refuses with the code `TOO_MANY_REQUESTS`.
- Each other refusal has the code `BAD_REQUEST`.
- The command `node src/tell.ts --class <class> --item <item> --message <text>` calls the intake. It also takes `--title`, `--url`, `--to` and `--urgent`.
- The command reads the port from `config.json` and the token from `tell.token`. It reads no secret, and its output holds no person and no token.

These are the limits of the intake:

- The buffer and the count of the day are in memory. A stop of the runtime before the next fetch loses the messages of the buffer.
- A restart sets the count of the day to zero. The send limit of each person still holds the sends of each hour.
- The source `tell` fetches each 15 seconds. Thus a message comes up to 15 seconds after its call, plus the time of the pass.
- The intake is on the loopback address of one copy. Thus a message that needs the operator has no second copy. When that copy or its channel is down, the message does not come.
- The source `tell` skips the observe mode, with a bound of 30 messages in 1 hour (AL-275). Its messages come from the sessions of the operator.
- AL-95 moves the procedure onto the procedures host of the service. AL-96 gives each session of the operator one command for its messages.

### A report of a local producer (AL-242)

A local producer gives one report of the core to the procedure `alerts.report`. The runtime takes it as an observation of the source `report`. The module `report-intake.ts` gives its rules. The core names no topic of a report.

- The procedure is on the listener of `alerts.tell`, at the same port and the same path `/tell`. It opens only with the entry `tell` of `config.json`.
- Each call needs the token of the file `report.token` of the home. The runtime makes the file at its first start with the entry `tell`, with the mode 0600.
- The token of `tell.token` gets no call of `alerts.report`. The token of `report.token` gets only calls of `alerts.report`. The two files have different tokens.
- The call is `POST http://127.0.0.1:<port>/tell/alerts/report`, with the header `Authorization: Bearer <token>` and the header `content-type: application/json`.
- The body is one report in the shape of `reportSchema`, with no field `observation`. The intake gives the observation.
- The field `source` of the report is `report`. The field `id` is `reportId({ source: "report", key, sent })` of the core.
- A report with subjects in `about` and no area goes to each person who watches the system of a subject. The routes need no other rule.
- A private report names its persons in `addresses`. The intake refuses a person that the configuration does not have. The text of a refusal names no person.
- The source `report` skips the observe mode (AL-275). Its reports come from the local producers of the owner, with a token, not from an outside feed.
- Its bound is 30 reports in 1 hour: 5 times the send limit of notices. Over the bound, the cut holds its incidents and the owner gets the cut line.
- The answer is `{ "id": <report id>, "observation": <observation id> }`. The body of the observation is the canonical JSON of the report.
- Thus the same report gives the same observation, and the merge keeps one report for each id. A second call with the same report changes nothing.
- A report with a problem gets the status 400 (`BAD_REQUEST`). A bad token gets the status 401.
- A full buffer of 1000 reports gets the status 429 (`TOO_MANY_REQUESTS`). A full file of 8 MiB also gets the status 429.
- When the runtime is down, the call fails at once. Thus a producer marks a report as sent only after the call passes.
- `reportCall({ port, token })` of the runtime gives this call for a producer in TypeScript.

The file `reports.ndjson` of the home keeps the buffer over a stop or a crash (AL-243):

- Each new report adds one JSON line to the file: `{ "format": "alerts-report-file/1", "taken": <time>, "body": <body of the observation> }`.
- The runtime writes the line to the disk (fsync) before the answer. Thus a report with an answer stays after a crash. A failed write fails the call.
- Each fetch of the source `report` gives each report of the buffer that the log does not have. Thus a failed write of the log loses no report.
- After the log has the observation of a report, the next fetch drops the report from the buffer. Then an atomic write removes its line from the file.
- At the start, the runtime reads the file into the buffer. It drops each report that the log has. A second line of a report adds nothing.
- A broken line gives a problem in the output of the runtime, and the start goes on. The next write of the file drops the broken line.
- The file holds at most 1000 reports and 8 MiB. The file has the mode 0600: only the user of the runtime reads it.
- A report that the log has gets its answer, and the runtime adds no line for it.

These are the limits of the intake:

- The intake is on one copy. When that copy is down, a call fails, and the producer calls again later.
- The source `report` fetches each 15 seconds. Thus a report comes up to 15 seconds after its call, plus the time of the pass.

### Drills

The fakes and the fault cases of CI test the code. Only a drill tests the live path: the provider, the phone and the person (AL-43). The module `drill.ts` of the core gives the drills as data and as pure functions. The functions read no clock.

- A drill (`DrillConfig`) has an id, a person and a path. It also has the least time `every` between two starts, a window of the starts and the time `ackWithin` of the acknowledgment.
- The path is one channel of the life-safety policy of the person. A drill goes as a system report of the level `life-safety`.
- The subject of the report is `alerts.drill` (`DRILL_SUBJECT`), with the id of the drill. Only a person who watches it gets the drill.
- Thus a drill uses the route, the receipts and the escalation of a real warning. Only an acknowledgment on the channel of the path counts.
- An acknowledgment by the link (`via` is `link`) counts when the channel of the path sent the run before it.
- The window is a `TimeWindow` of `@mark1russell7/algebra/clock`, with the days of the week. A drill on one day of each week has `every` of 6 days and a window on that day.
- `copies` gives the copies that start the drill. Without it, only the copy of rank 0 starts it (`drillInCopy`). Thus two copies do not send one drill at once.
- A run (`DrillRun`) is a start, with the first acknowledgment of a delivery on the channel of the path. The log of each copy holds the runs.
- `joinRuns` joins two runs of one start: the earlier acknowledgment counts. The join is idempotent, commutative and associative.
- `nextDrillAt` gives the next start: in the window, and `every` or more after the last start. A timer waits for it.
- The time of the acknowledgment from the start ends before the next quiet window of the person. Thus a drill does not wake the person at night.
- `drillVerdict` gives `pending` until the end of the time of the acknowledgment. Then it gives `passed`, or `failed` with `no-ack` or `late-ack`. A failed send gives no acknowledgment, thus it fails as `no-ack`.
- `drillProblems` finds bad times, a bad window, an unknown channel and a channel with no acknowledgment. Such a drill cannot pass.
- `drillProblems` also finds a drill with no start: its full window is in the quiet window of the person, or too near to it.
- The search for a start runs in January and in July (`DRILL_PROBES`). Two windows in two zones move by an hour at a change of an offset.
- `drillProblems` also finds an empty list of copies and a copy that the list names two times. Such a drill starts in no copy, or the list has a typo.

`loadConfig` gives the channel rules of each drill (`drillRules`, the section The route and the delivery step):

- The person of the drill gets two rules. A run goes only on the channel of the path. A failure goes on each other channel, because the path can be the broken part.
- Each other person who watches the drill gets a rule that removes each step of a run. That person still gets the failure.
- `loadConfig` checks the plans of the person of each drill with the code of the runtime. The system fold makes the reports of a drill and of its failure at the first start in `DRILL_PROBES`.
- The assessment gives the levels of the run and of the failure, and the rules keep the steps.
- A plan with no policy of its level, or with no step after the rules, is a problem. Such a drill sends nothing.

The system fold gives the drill lines (the section of the system reports). The module `drills.ts` of the runtime starts the drills of its copy:

- `copyDrills` gives the drills that the copy starts, each with the quiet window of its person. The instance gives them to `openRuntime`.
- Each pass appends an event `drill` for each due drill before its view. The id has the copy, the drill and the start.
- The fold keeps the last start of each drill. A restart reads it from the log, thus a drill does not start again in its window.
- `drillRunOf` gives the last run, with the first acknowledgment of the person on the path, of a run report after the start.
- An acknowledgment in the user interface or on another channel does not test the path, thus it does not count.
- `drillStep` gives the snapshots of the view and the next wake: the next start, or the end of the time of the acknowledgment.
- A drill with no next start gets `noStart`, and the system fold opens its line `no-start`.
- A drill whose last window ended with no run gets `missed`. A copy that stops for the full window sends this failure at its next pass.
- A stopped copy cannot send. The outage call tells of a stopped copy, and `missed` tells later that the drill did not test the path.
- The event `drill` stays in its copy, because each copy has its own drill lines.

A copy that stops for the full window of a start tells nothing in that time. Thus each other copy watches the starts of that copy:

- The answer of the exchange (`alerts.log.entries`) gives the last start of each drill of the copy. The exchange worker keeps them on the watch of that copy (`CopyWatch.drills`).
- An answer with no starts, or with starts that are not valid, still passes. The health payload does not show the starts.
- `watchedDrills` of the runtime gives the watches. A drill with a list of copies gives a watch of each other copy of the list.
- A drill with no list starts in the copy of rank 0. Each copy of another rank watches it, and the watch reads each peer.
- `watchedDrillMiss` of the core gives the due start: the next start after the last start in the reads. With no start in the reads, it counts from the start of the watch.
- The miss is a fact at the end of the window of the due start, plus `DRILL_WATCH_GRACE` (15 minutes). A start at the due time or later ends it.
- A copy that answers after the end of the window with no starts gives the reason `no-read`, not a pass. A copy of an older build gives no starts.
- The open line keeps its due start in its facts. Thus a restart of this copy does not end the line or move the start.
- The time of the miss is a timer of the view (`drillWatchAt`).
- The exchange gives the missed starts to each copy (`sharedSystemReport`). The first copy that tells of a missed start gives the only notice of it (`drillMissesTold`).
- When the stopped copy comes back, it reads each other copy before its first view, for one time limit or less. Thus it sees the notice of the watch, and it opens no `missed` line.
- When the copy comes back before the grace of the watch, it opens its `missed` line, and the watch opens none.
- With an older build in one copy, the person gets the two notices, as before. A copy that reads no other copy also gives its own notice.

The operator can also start one run of a drill at once. The procedure `alerts.drill.start` takes `{ drill }`, the id of a drill of the configuration:

- It is on the listener of the intake of the operator: `POST /tell/alerts.drill/start`. The function `drillStartCall` of the runtime calls it.
- Only the token of `tell.token` gets it. The tokens of the links and of the reports get a refusal.
- The call writes the event `drill-demand`, and it starts the next pass. That pass makes the report of the run and sends it.
- The run has the report, the receipts, the wait `ackWithin`, the verdict and the lines of a run of the schedule.
- The window of the starts and the time `every` are rules of the schedule. They do not refuse a call.
- The schedule counts only its own starts (`RuntimeState.drills`). Thus a run on demand does not move the next start of the schedule.
- A run on demand after a missed start ends the line `missed`, because the run tests the path.
- The exchange gives only the starts of the schedule. Thus a run on demand does not hide a missed start from the other copies.

A success gives `{ ok: true, at, until }`: the start of the run and the end of its wait. A refusal writes nothing, and it gives a reason:

- `invalid`: the input is not the id of one drill.
- `unknown`: this copy starts no drill with this id.
- `running`: the last run waits for its acknowledgment, or its line is open. Two runs that wait together hide a verdict.
- `quiet`: the start is in the quiet window of the person, or that window opens in the time `ackWithin` (`drillInQuiet`).
- `scheduled`: the schedule starts a run in the time `ackWithin`. That run hides the verdict of the run on demand.

Each call has a span and a log record with the name `alerts.drill.start`. The histogram `rpc.server.call.duration` counts it:

- The attribute `alerts.drill.outcome` tells the result, and `error.type` tells an error.
- The span and the log record have the id of the drill in `alerts.drill.id`, only for a drill that this copy starts.
- The log of the program gets one line with the outcome. No signal holds a token or a person.

The operator can also tell if an incident touched a person. The procedure `alerts.interest.answer` takes `{ person, incident, touched }`. The incident is the id of one of its reports:

- It is on the same listener, and only the token of `tell.token` gets it: `POST /tell/alerts.interest/answer`. The function `interestAnswerCall` calls it.
- The copy has the procedure only when a person of its configuration has an interest graph.
- The call writes the event `touched`. The event changes nothing in the state, and the exchange does not share it.
- The next start of the copy measures the default weights of the person from the answers (`docs/RELEVANCE.md`, the section "The measured weights").

A success gives `{ ok: true }`. A refusal writes nothing, and it gives a reason:

- `invalid`: the input is not one answer of one person on one incident.
- `unknown`: this copy has no such person or no such incident. The state drops an incident some time after its end.
- `unreached`: the incident does not reach the person through an interest.
- `shared`: the incident reaches the person in more than one way.
- `set`: the person or data gave the weight of the interest.

Each call has a span and a log record with the name `alerts.interest.answer`. The histogram `rpc.server.call.duration` counts it, with the result in `alerts.interest.outcome`. No signal holds a token, a person, an incident or the answer.

The procedure `alerts.drill.runs` gives the ledger of the drills: each run of the last days, not only the last run. The module `drill-ledger.ts` of the runtime makes it from the event log:

- It is on the same listener, and only the token of `tell.token` gets it: `POST /tell/alerts.drill/runs`. The function `drillRunsCall` calls it.
- The input is `{ days }`, from 1 to 90. The default is 30.
- The ledger has the runs of this copy, for the drills of its configuration. Each other copy has its own ledger.
- A run has its start, its first send on the channel of the path and its first acknowledgment on the path. It also has the time from the send to the acknowledgment (`answered`).
- The verdict of a run is `drillVerdict`, as in the runtime. A failure has a reason: `no-send`, `no-ack` or `late-ack`.
- The field `paths` has the counts of each drill and the start of its last passed run. A path with no `lastPassed` has no proof in the window.
- The rule of an acknowledgment is `pathAcknowledgment`, the rule of the last run. An acknowledgment on the page of the runtime does not test a path.
- An acknowledgment that another copy took counts only for the last run, because the ledger reads the events of its copy only.
- The read has its own connection to the log, to read only. It uses the index of the event types, thus it does not scan the log.
- The start of a runtime loads only `drill-ledger-call.ts`, which holds the procedure. The first call loads `drill-ledger.ts`.
- The answer holds no person and no address. The span, the log record and the histogram `rpc.server.call.duration` have the outcome in `alerts.drill.runs.outcome`.
- The span and the log record also have the counts `alerts.drill.runs.passed`, `alerts.drill.runs.failed` and `alerts.drill.runs.pending`.

A drill of the call path needs the switch `callAck` (the section The key 1 of an alert call). Without it, a call gives no acknowledgment, and `drillProblems` refuses the drill.

The next steps are these:

- A drill of the outage call.
- Later: a view of the plan of each person on the page. No page shows a plan today. That view also shows the steps that the channel rules remove (`Route.ruled`).

### Check-ins (AL-68)

A person taps one check-in on a schedule. When the person does not check in, the system reminds the person, and then tells the contacts that the person chose (AL-68). The module `checkin.ts` of the core gives the check-ins as data and as pure functions. The functions read no clock and no channel.

The design is not live. A check-in has `live: false` by default, and then the runtime sends nothing for it. The runtime runs check-ins only when the configuration has the entry `checkIns` (the part "The runtime"). The person approved the defaults and the duress check-in on 2026-11-29. Each contact agrees before a live use.

#### The data

- A check-in (`CheckInConfig`) has an id, a person, the name of the person for the contacts, a time zone and a list of contacts. The field `checkIns` of the configuration holds the list (AL-17).
- `live` is `false` by default. Then `checkInPlan` gives a plan with `dry: true`, and the runtime sends nothing for it.
- `schedule` gives the interval at each level of risk. Its default is `DEFAULT_CHECK_IN_SCHEDULE`.
- `ladder` gives the cancel window `grace` and the time `resume` after a down span. Its default is `DEFAULT_CHECK_IN_LADDER`.
- `code` and `duress.code` name secrets. The codes stay in the secret store, and the configuration holds only their names.
- The schema `checkInConfigSchema` checks the form. `checkInProblems` and `loadConfig` check the rest.

#### The levels and the intervals

The risk of a cycle is the highest level of a live incident at the places of the person. The runtime gives the spans of the risk (`RiskSpan`).

| Risk | Default interval | Level of the reminders |
| --- | --- | --- |
| calm (no live incident) | 24 hours | `urgent` |
| `notice` | the interval of calm | `urgent` |
| `urgent` (a warning) | 3 hours | `urgent` |
| `life-safety` (a severe event) | 1 hour | `life-safety` |

- A level with no entry in the schedule takes the interval of the level below it.
- Each interval is from 15 minutes to 7 days. A higher level has an interval that is not longer than the interval of a lower level.
- A cycle starts at the last check-in, or at the start of the check-in. The due time is the earliest of these times: the start plus the calm interval, and for each risk span, the later of the start and the start of the span, plus the interval of its level.
- Below `life-safety`, a due time in the quiet window of the person moves to the end of the window. In a life-safety event, the due time does not move.

#### The ladder of a missed check-in

1. At the due time, the reminders start. The steps come from the policy of the person for the subject `alerts.checkin` with the id of the check-in (`reminderPolicy`). Without such a policy, the policy of the level applies.
2. `escalate` makes the reminders. Thus a reminder uses the rank wait, the rank floors, the ledger and the keys of a usual escalation. A call is a step of the policy.
3. The cancel window starts after the last step. It ends `grace` after the end of the escalation (the last step plus `exhaustedAfter` of the policy), or `grace` after the first accepted reminder, the later of the two. The default `grace` is 15 minutes.
4. At the end of the cancel window, each contact with a valid agreement gets one message: the name of the person, the due time and the time of the last check-in.
5. The reminders continue after the message, until the person checks in.
6. A check-in ends the cycle. The reminder deliveries of the cycle become cancels. Each contact who got the message of the miss gets a second message: the person checked in.

The ladder has two holds. No contact gets a message in a hold:

- No reminder reached the person: no channel accepted a reminder. A down channel of the person is not a missed check-in. The first accepted reminder starts the cancel window again.
- The check-in path is down (the next part).

#### The down-system rule

A down system is a different event from a missed check-in. A check-in that the system did not receive can be lost. Thus a contact gets no message from it.

- The runtime gives the down spans of the check-in path (`DownSpan`): the copy did not run, the intake of the check-ins did not answer, or the copy saw a dark host.
- A span that starts before the contacts got the message moves the due time to the end of the span plus `resume`. The default `resume` is 30 minutes.
- A span that ends before the due time less `resume` changes nothing.
- While the span is open, the cycle is `held`. The plan sends no reminder and no message.
- The reminders from before the span become cancels. The next reminders get new keys (an episode of `messageKey`). The text of a reminder tells the person that the service was down.
- A span after the message to the contacts does not take the message back.

#### The state machine

`CHECK_IN_MACHINE` is the machine document of one cycle, in the format `mark1russell7.machine/1` of `@mark1russell7/algebra`. Each plan gives the transitions of the ended cycle and of the current cycle, and `replay` of algebra checks them.

| From | Event | To |
| --- | --- | --- |
| `waiting` | `timer.due` | `reminding` |
| `reminding` | `timer.last` | `grace` |
| `grace` | `timer.tell` | `told`, or `held` when no reminder reached the person |
| `held` | `app.reached` | `grace` |
| each state | `app.down` | `held` |
| `held` | `app.up` | `waiting` |
| each state | `app.checkin` | `closed` |

#### The messages

- A reminder (`reminderMessage`): "Check in now". The text tells the due time, the end of the cancel window and a down span when it moved the due time.
- A missed check-in (`contactMessage`, kind `missed`): the name of the person, the due time and the time of the last check-in. The text asks the contact to call the person.
- A check-in after a miss (kind `clear`): the time of the check-in.
- A duress check-in (kind `duress`): a silent alarm. The text tells the contact not to reply to the person about it.
- Each message to a contact tells that it is an automatic message, and that the contact agreed to get it.
- The times are in the time zone of the check-in.

#### The duress check-in

The duress check-in is optional data. The person enters the duress code in place of the usual code.

- The answer and the view are those of a usual check-in. The cycle ends, and the reminders stop. The plan shows the same state and the same cycle.
- Each contact of the duress list gets a silent message at once, at the level `life-safety`. Without a list, each contact gets it.
- No message of a later check-in follows a duress check-in.
- A duress code needs a usual code too. Then each check-in asks for a code, and the two check-ins look the same. The two codes are different secrets.

#### The consent of the contacts

- A contact is not a person of the configuration. A contact has an id, a channel, an address and the record of the agreement (`agreed`).
- The record has the time in UTC with seconds, the way (`written` or `spoken`) and the version of the words (`CHECK_IN_WORDS`).
- A contact with no record, a record of a bad form or a record after the time of the plan gets no message. The plan lists the contact in `refused`.
- A record of a bad form is a problem of the load. A live check-in with no agreed contact is a problem, because a miss then tells nobody.
- A channel with an opt-in field (AL-56) also needs the number of the contact on the opt-in list.
- The ledger keeps each contact as the person `checkin:<check-in>:<contact>` (`contactPerson`). Thus a repeat of a message gives no send, also from the other copy.
- Each problem names ids, and no address, no name and no code.

#### The drills of the check-in path

A drill tests the live path of a reminder (AL-43). `checkInDrillGaps` gives the reminder channels of a check-in with no drill of the person. A view shows the gaps. A gap is not a problem of the load.

A check-in with `drill: true` is a drill of the full path. Each reminder and each message to a contact starts with "This is a drill of the check-in service", and its title starts with "Drill:". The message to a contact asks for no action, in place of a call or help.

A drill with `receipt: true` also asks each contact for an acknowledgment. The ledger then holds a proof that a person got the message:

- The message of the miss has the level `life-safety`. On Pushover, that level repeats each minute and gives a receipt.
- The message expires after 5 minutes (`CHECK_IN_RECEIPT_TIME`). Then its repeats stop.
- The runtime reads the receipt each 30 seconds. An acknowledgment writes the event `acknowledgment` with the time of the contact.
- The delivery event holds the time of the accepted send. An accepted send is no proof that a person got the message.
- The acknowledgment of a contact does not end the cycle of the person. The message of the later check-in asks for nothing.
- Only a drill can have the field. One contact or more must use a channel that gives an acknowledgment at `life-safety`.
- Each copy that reads the configuration needs this version, because an older version refuses the field.

The test `checkins.test.ts` of the runtime runs the full path on the test clock of algebra, with fake channels. A drill of the full path on the live channels is the item AL-68-drill: a test check-in that the person misses on purpose, with a test contact who agreed.

#### The runtime

The module `checkins.ts` of the runtime runs the plans (AL-68-runtime). With no entry `checkIns` in the configuration, the runtime has no check-in.

- Each pass makes the plan of each check-in after the delivery step. The first pass writes the event `checkin` of the kind `start`. Its time is the start of the first cycle.
- The risk spans come from the routes of the delivery step: each real incident of the level `urgent` or `life-safety` at the places of the person.
- The down spans come from the dark spans of the copy (`darkSpans`): the gaps of its fetch rounds and the sleeps of its host.
- A plan that is not dry sends its reminders and its messages through the channels of the delivery. Each accepted send writes the event `delivery` with the id `delivery:<key>`. The plan reads that ledger, thus a restart sends no key two times.
- The step cancels the reminders of an ended cycle by their receipts, and it writes the event `cancelled`.
- A failed send goes again after the retry time of the delivery. A send that passes its time limit stays in flight, thus no second send of its key starts.
- The procedure `alerts.checkin` takes a tap on the listener of the intake of the operator, with the token of that intake. Its input is `{ checkIn, code? }`.
- The procedure compares the hash of the code with the hash of each secret in a constant time. A duress tap and a usual tap get the same answer. A refusal tells no code.
- Each tap is the event `checkin` of the kind `tap`. The fold keeps the first start and the last 16 taps of each check-in (fold version 8).
- The copies share the starts and the taps, as they share the ledger (AL-68-runtime-2). The import id has the id of the copy first.
- The fold keeps the check-ins of the other copies apart (`importedCheckIns`, fold version 9). A step of the clock of this copy does not move them.
- The plan reads the two records: the earliest start, and the taps of each copy. Thus a tap on one copy ends the cycle on each copy.
- Each copy with an intake of the operator operates the check-ins. A copy with no intake operates no check-in, because the person cannot check in there.
- A copy of rank 1 waits its rank before each send: the longer rank delay of the levels `urgent` and `life-safety`, or the rank floor of an exclusive channel.
- In that wait, the delivery of the copy of rank 0 comes by the exchange. Then the ledger has it, and no second send goes.
- A channel in the field `leaveChannels` of the copy gets no send and no cancel of its check-ins.
- A broken exchange shows no taps of the other copy. Then a copy of rank 1 can send a message after its rank wait, also after a tap on the other copy.

#### The check-in page

The listener of the intake serves the check-in page at `/checkin` (AL-68-runtime-2). The page has one button and a field for the code.

- The page is one constant text. It holds no token, no check-in id and no value of the configuration.
- The link of the person is `/checkin#token=<token>&checkin=<id>`. A browser does not send the fragment after `#` to the server.
- Thus the request line, the logs of the host and a proxy do not get the token.
- The script of the page reads the fragment. It posts `{ checkIn, code }` to the procedure `alerts.checkin`, with the token in the header `Authorization`.
- The call sends no cookie and no referrer. The browser keeps no copy of the page (`Cache-Control: no-store`).
- A usual tap and a duress tap show the same text. A refusal shows one fixed text, with no code. The page clears the code field after each tap.
- The page has no external script, style, font or image. It works on the width of a phone, in the light and dark modes.
- The policy of its content is `default-src 'none'`, with the hashes of its own script and style, and `connect-src 'self'`.
- The policy also has `frame-ancestors 'none'`, `form-action 'none'` and `base-uri 'none'`.

#### The check-in link of a reminder

Each reminder of a check-in can hold the link of the check-in page (AL-273). The person taps it on the phone, also away from home.

- The field `phoneIntake` of `copy.json` gives the origin that a phone opens, for example `https://intake.example.net`. It has `https`, a host name and no path.
- A proxy of the private network takes that origin to the loopback listener of the intake. The runtime does not open a public port.
- The face of the intake permits this origin and its host name in its browser checks. A page of another origin gets no tap.
- Each copy has its own origin, thus the sync of the configuration does not give it. The shared configuration refuses the field.
- The runtime makes the file `checkin.token` of the home at its first start with check-ins, with the mode 0600.
- The token of `checkin.token` gets only the procedure `alerts.checkin`. A link in a push thus holds no token of the operator.
- The host refuses a token of `checkin.token` that is the token of `tell.token` or of `report.token`.
- The link is `<phoneIntake>/checkin#token=<token>&checkin=<id>`. A Pushover message shows it as a button with the title `Check in`.
- A message to a contact holds no link. Without `phoneIntake`, the reminders hold no link, and the log of the start tells it.

#### The acknowledgment link of a life-safety message

Pushover repeats a message of priority 2 until an acknowledgment. Each such message holds a link to a page with one button, `Acknowledge`. Thus a person who finds no such control in the app can stop the message.

The link and its message:

- The link is `<phoneIntake>/ack#token=<token>&key=<key>&title=<headline>`. The key is the delivery key: the first tag of the Pushover message.
- The runtime puts the link in the field `ackLink` of each `life-safety` message of the delivery step. The field `url` does not change.
- The Pushover channel uses the link only at priority 2: `url` is the link, and `url_title` is `Acknowledge`. The URL of the message goes to the end of the body.
- Pushover permits 512 characters in a URL. The runtime cuts the headline to this limit. The channel does not use a longer link.
- Each other channel ignores `ackLink`. Thus no webhook, text message or call gets the token.
- A reminder of a check-in keeps its button `Check in`. A check-in stops that message.

The token:

- The runtime makes the file `ack.token` of the home at its first start with the entry `tell`, with the mode 0600.
- The token of `ack.token` gets only the procedure `alerts.ack`. The host refuses a token that another part of the intake has.
- Without `phoneIntake` or the token, the messages hold no link. One line of the log of the start tells it.

The page `/ack`:

- The page is one constant text with the same content policy as the check-in page. It reads the token and the key from the fragment only.
- It shows the headline as text and one large button. An open of the page calls nothing: only a push of the button calls `alerts.ack`.
- A second link in the same tab loads the page again. Thus the button is for the message of the new link.
- It has one text for each result: taken, refused, ended, not reached and a bad link.

The procedure `alerts.ack` takes `{ key }` and writes one acknowledgment with the incident, the person and the level of the delivery:

- The way of the acknowledgment is `link`. It goes on the path of an acknowledgment from a Pushover receipt.
- Thus the escalation stops, and the next step cancels the Pushover receipt by its tag.
- The exchange shares the acknowledgment. Thus each other copy also stops its delivery.
- A second push for one message gives success, and the runtime writes nothing.
- The refusal `unknown` tells that the copy has no delivery with the key. The refusal `ended` tells that the incident or its message ended.
- An acknowledgment before the delivery can be of an earlier episode. It does not cover the delivery, thus a push then writes a new one.

Each call has a span `alerts.ack`, and the histogram `rpc.server.call.duration` counts it. The attribute `alerts.ack.outcome` tells the result, and `error.type` tells an error. The log of the program gets one line with the outcome. No signal holds the token or the key.

#### The key 1 of an alert call

An alert call can ask for the key 1. The press is the acknowledgment of the person, as the button of a push is. The switch `callAck: true` of the configuration turns it on for each copy.

- A channel with `ackKey` in its descriptor can take the key. The Twilio call channel has it. With the switch, its `ack` is `poll`. Without the switch, its `ack` is `none`, as before.
- The switch needs the entry `outage`, because the press Function is on the service of the outage call. `loadConfig` refuses the switch without the entry, or with no channel that has `ackKey`.
- The message of the call gets the field `press` with the text `ACK_PRESS_TEXT` (`ackPress`). A message to a contact gets it only when the message asks for a receipt.
- The call says this text in place of its last sentence. Before a good deploy of the Functions, the call asks for no key and says its last sentence.
- The address of the press holds only `ack=1`. The key of the Sync item is `ack:<call SID>`, and the item expires after 1 day.
- The copy reads the press with the state of the call (`readAckPress`). Thus a restart loses no press, and each poll of the call can find it.
- A press gives the state `acknowledged` with the time of the press. The delivery step writes the acknowledgment, and the next step of the escalation does not go.
- The press Function can write a press up to 8 seconds after the end of the call (`CHECK_IN_PRESS_TIMEOUT_MS`). A read after that time with no press keeps the state of the call in the channel. Then the call gets no more requests (`CALL_ENDED_LIMIT`).
- A failed read of the press does not change the state of the call. The read of the press goes at the same time as the read of the call, and it has half of the time limit. Thus a Sync that fails or hangs does not open the line of a channel that is down.

Each read has a span `alerts.ack_press.read`, and the histogram `alerts.ack_press.read.duration` counts it. The attribute `alerts.ack_press.outcome` is `pressed`, `none`, `failed` or `no-service`. A press gives a log record, and so does the first failure after a good read. No signal holds a SID, a key or a phone number.

The cost: each poll of an open call makes one more request, and each press is one write.

#### The press of the key 1 in a reminder call

Each reminder call of a check-in can ask for the key 1 (AL-273). The Function of the press writes each press to Twilio Sync. The copy reads it (AL-278).

- A reminder gets the field `press` of `Message`: the text `Press 1 to check in.` and the check-in that it is about.
- A check-in with a code or a duress code gets no press. The person checks in with the link.
- With `keypad: true`, the reminder call of such a check-in asks for the code. See "The code by the keys of the phone".
- The Twilio call channel asks for one key only when its option `press` gives an address. Without it, the call has no `<Gather>`.
- The address is the protected Function `/checkin` of the service of the outage call. Twilio signs each request to it.
- The address holds only the id of the check-in and the id of the copy. It holds no token.

The Function writes the press:

- Only the key 1 counts. The Function writes one item to the map `presses` of the Sync service `alerts-checkin`, in 8 seconds or less.
- The key of the item is `<copy>.<check-in>.<call SID>`. Its data is `{checkIn, copy, at}`. The item expires after 1 hour.
- A second press in the same call has the same key. Twilio refuses the second item, and the Function takes this refusal as a success.
- The call says that the check-in is recorded. When the write fails, the call tells the person to open the link.
- No reply and no log line of the Function holds a SID of the account or a message of Twilio.

The deploy makes the map:

- Each deploy of the outage call finds or makes the Sync service and its map. The REST API of Sync does not set a unique name of a service, thus the deploy finds it by its friendly name.
- The deploy gives the SID of the service to the Function in the variable `CHECKIN_SYNC_SERVICE`.
- A failure of this step does not stop the deploy. The log tells it, and the press stays off until a deploy that passes.
- The runtime gives the press address only after a good deploy with a Sync service in the same process.

The copy reads the map:

- The copy reads the map only while a reminder call is open. A window opens when the call channel builds a call that asks for the key 1.
- The window ends 10 minutes after the call, or at the end of the cancel window when that is later.
- In a window, the copy reads the map each 20 seconds. Outside a window, the copy does not read.
- The copy takes each press of its own id as a tap with no duress. A press counts one time, and it closes its window.
- A press from more than 1 minute before its window does not count.
- After a restart the copy has no window. The press of an earlier call does not count, but the link of the push message still works.
- The heartbeat tells a failed read. No log line, health field or note holds a key, a SID or a message of Twilio.

The cost: a window of 10 minutes gives about 30 reads. A missed check-in with a cancel window of 45 minutes gives about 135 reads. Each page of 100 items is one read. A press is one write. A deploy makes 2 to 4 requests.

The security gain:

- The bearer token of `checkin.token` stays on the copy. No variable of Twilio holds it, and no request of Twilio carries it.
- Thus a leak of the variables of the Twilio service gives no token of a copy. Before AL-278, each copy deployed its token to Twilio.
- The servers of Twilio do not need a route to the copy. A copy behind a proxy of only the private network gets each press.
- The old variables `CHECKIN_URL_<COPY>` and `CHECKIN_TOKEN_<COPY>` stay on Twilio, because a deploy removes no variable. Remove them by hand.

#### The code by the keys of the phone

A check-in with a code can take it by the keys of the phone. The field `keypad` of the check-in turns it on. The default is off.

- The call says `Enter your code and press the hash key to check in.` The text is the same with a duress code and without one.
- Each code is 4 to 10 digits. The configuration check refuses another code. It names the secret, not the code.
- The address of the press has `code=1`. The Function takes 1 to 10 digits and writes them to the field `code` of the item.
- The Function does not know the code. After each code the call says the same text: the code is received.
- The copy checks the code with the check of the check-in page. The usual code is a tap, and the duress code is a duress tap.
- The log line of the copy is the same for the two codes. A code that is not correct does not close the window of the reads.
- No log line, health field, note or reply holds a digit of a code.

The risk: the code goes through Twilio. The Sync item holds it for 1 hour, and the record of the call can keep the digits. A person
who reads the Twilio account can then find a duress code. Leave `keypad` off when that is not acceptable. The link of the push message sends no code to Twilio.

#### The fault cases

The tests of `checkin.test.ts` cover these cases:

- The person checks in during the cancel window: no message to a contact.
- No reminder reached the person: a hold, with no message.
- A down span before and during the ladder: a new due time, cancels and no message.
- An open down span: a hold, with no reminder and no message.
- A copy of rank 1: the same end of the cancel window, and a send after the rank wait.
- A message that another copy sent: the ledger has it, thus this copy does not send it.
- A contact with no agreement: no message.
- A run on the test clock of algebra: the reminders, the message of the miss and the message of the check-in, each at its time.

The tests of `checkins.test.ts` of the runtime also cover two copies that share the taps (AL-68-runtime-2):

- A tap on copy A ends the cycle on copy B.
- Copy B of rank 1 sends only after its rank wait, and it sends nothing when copy A of rank 0 sent.
- A duress tap that copy A shares with copy B gives no later message from the two copies.

#### The next steps

- AL-68-drill: a drill of the full check-in path on the live channels, and the drill gaps of each check-in in the view. It waits for the contacts, who agree first.
- AL-68-runtime-3, decided on 2026-11-29: with a broken exchange, the copy of rank 1 sends the message of a miss after its rank wait. A false miss is the less bad failure, because a hold can delay a true miss.
  The check-in page and the shared taps are done. The drill is the open rest of the item.

## People and places

The contracts carry only ids: `PersonId` and `PlaceId`. The runtime gets people, places, addresses and the night rule of each person from the private configuration.

### The private configuration

The core gives the format of the private configuration, `AlertConfig` (`alerts-config/1`). The repository holds no configuration. Each copy of the system loads the same configuration.

- `places`: the id, a label, a position, the region codes and the buffer of each place. The field `sharePosition` names the sources that get the position.
- `people`: the `PersonWatch` of each person, a label, and the escalation policies of the person. The field `defaults` gives the inputs of the default layers of the interest graph (`docs/RELEVANCE.md`). The field `status` turns on the status messages.
- `contacts`: the address of a person on a channel. A value of an address is a text, or a reference `{ secret: "NAME" }` to a key of the secret store.
- `policies`: the escalation policies of each person with no policies of their own.
- `spend`: the money rules of each paid provider account. An entry has the monthly cap and its reserve in US dollars, the floors of the balance and the time zone of the month.
- `link`: the policy of the link rule of the merge (rule 3). Without it, the instance uses `DEFAULT_LINK_POLICY`.
- `outage`: the people of the outage call, each with a `TryChain`. Without it, an outage of the instance calls no person.
- `assess`: the policy of the assessment, `AssessPolicy`. It replaces the full default policy of the core. With no field, the default policy applies.
- `drills`: the drills of the live paths (the section Drills). Without them, the instance starts no drill.

The times of the delivery and the rank of a copy are not in `AlertConfig`. They are settings of each copy.

The schema `alertConfigSchema` checks the JSON of the configuration first. Then the function `loadConfig` checks the references and makes the recipient of each person. The caller gives the secret store, so the core reads no file. The runtime does not start when the load gives a problem. The load finds:

- two places or two people with one id, and a place with no region code
- a place of a person or of a rule that the configuration or the person does not have
- a contact of an unknown person, two contacts of a person on one channel, and a secret with no value
- each problem of `optInProblems`, a record whose secret has no value, and a value of an opt-in field with no record
- two spend entries of one provider, and a provider that no channel depends on
- a reserve of a spend entry that is not below its cap, and a time zone that is not an IANA name
- an unknown person of the outage call, and a person two times in the call
- a chain of the call with no step, and a step on a channel with no contact of the person
- two drills with one id, a drill of an unknown person, and a drill on a channel with no contact of the person
- a drill of a person who does not watch `alerts.drill`
- a drill whose run or failure sends nothing to its person: no policy of its level, or no step after the rules
- each problem of `drillProblems`
- an interest graph of another person, and a place of the graph that the person does not watch
- a rule of the life-safety warnings at a place that the person does not watch, and rules with no interest graph
- each problem of `recipientProblems`

A problem names ids, fields and the names of secrets. It does not hold the value of a secret, a label or a position.

The function `parseConfig` reads the JSON text of the configuration. It checks the JSON, then the schema, then the references. Its result is a `Result` of `@mark1russell7/optional`: the configuration, the recipients and the opt-in list with the value of each number, or the problems. The runtime starts only with an `ok` result. A problem of the JSON does not quote the text, because the text can hold a private value.

#### The parts of the configuration

Two writers of one file overwrite each other. Thus each writer of places, people and contacts can keep its own part, `ConfigPart` (`alerts-config-part/1`). A part has only the fields `places`, `people` and `contacts`. The root configuration keeps the other fields.

- The name of a part has small letters, digits and hyphens, with a letter first. It has 40 characters or fewer.
- The function `mergeParts` puts the entries of the root first. The entries of the parts come after them, in the order of the names.
- Thus the order of the reads does not change the merge or its hash. Each copy gets the same hash from the same files.
- The merge finds a bad name and two parts with one name. It also finds an entry in two files: a place, a person, or a contact of a person on one channel.
- A problem of a bad name gives the index of the part, not the name, because the name can hold any text.

`parseConfig` takes the texts of the parts as its fourth argument. It checks the JSON and the schema of the root and of each part, and gives all their problems together. Then it merges the parts and checks the references of the merge with `loadConfig`. A problem of a part starts with the name of the part. With no parts, the result is the same as before.

The runtime reads its private files in the folder `ALERTS_HOME`, or in `~/.alerts` with no variable. The files are the configuration `config.json`, the keys `secrets.env` and the folder `parts`. A procedure that gives the configuration replaces the files later.

- The folder `parts` holds one file `<name>.json` for each part. The name of the file without `.json` is the name of the part.
- The runtime reads only the files whose names end with `.json`, in the order of the names. It ignores each other file.
- A missing folder gives a configuration with no parts. A read error of the folder or of a part gives its code, and the check refuses the files.

The function `checkTexts` checks the texts of the private files, as the start does. It reads no file. The keys go through `parseEnvFile` of `@mark1russell7/service/host`, and `envSecrets` gives them as the secret store. The keys do not go into `process.env`, because each child process gets that environment. A read error gives only its code, because the path can hold a user name.

The start keeps the last good set of the private files, and a change of the files restarts the runtime (`reload.ts`). The private files of a start are `config.json`, `secrets.env`, `copy.json` and the parts.

- When the private files pass the check, the start uses them. A ready runtime writes them as the last good set `start.good.json`. The write is atomic, with the permissions 0600, because the set holds the keys.
- The last good set is a second copy of `secrets.env`. On Windows, the permissions do nothing, and the file gets the access list of the folder, as `secrets.env` does.
- After a change of a key, the old key stays in the set until the next ready start. A start on the set uses the old keys.
- The runtime is ready when its service operates and one pass ended. Thus a start that throws, or a startup that fails, does not write the set.
- When the files have problems, the start uses the last good set and gives the problems. Thus a bad edit does not stop the alerts.
- Before a start uses the files, it writes the start marker `start.pending`. The marker holds the key of the start: the SHA-256 of the texts and of the restart request. A ready runtime removes the marker.
- The marker counts the starts with its key that stopped before they were ready. One stop, for example a reboot or a power loss in the first pass, gives a second try of the files, with a note.
- After `STOP_LIMIT` (2) stops in a row with one key, the start uses the last good set, and it keeps the marker. Thus each later start with the same files uses the set at once, and a crash loop stops.
- A new restart request or a change of a file gives a new key. Then the next start uses the private files again.
- When the last good set has the same texts as the files, the start uses the files again. Its note tells that the fault is not in the private files, for example new code that stops at each start.
- When the files and the last good set both have problems, `startConfig` throws `ConfigRefused`, and the process does not start.
- The marker does not find a stop after the runtime is ready. A runtime that stops later gives no way back to an older set.
- `GET /status` gives the files of the start: `start.use` is `files` or `good`, with the count of the reasons. The reasons are in the output of the runtime.
- With no parts, the keys and the last good set are the same as before the parts. Thus an update of the code does not restart a runtime or change its set.
- `install.ts status` reads the marker and checks the private files. A runtime on the last good set, or files with problems, give the code 1.
- In the profile `daemon`, the hook of each pass reads the private files again. A change that passes the check stops the runtime, and the supervisor starts it again.
- A change with problems gives its problems one time, and the runtime keeps the files of its start.
- A new text of the restart request `restart.request` in the folder stops the runtime with no check. Then the supervisor starts it again.
- A read error of the request gives no restart. The start reads the request too, thus the new runtime does not restart for the same request.

A deploy of new code does not change the live checkout (AL-89). The live path of the checkout is a link to one of two slots: the checkouts `<live>-a` and `<live>-b` next to it. The module `slots.ts` gives the rules, and `deploy.ts` gives the commands. Start each command through the live path, thus with the code of the live slot.

- `node src/deploy.ts adopt` moves the checkout to slot `a`, and makes the live path a link to it. Start it one time on each copy.
- On Linux, `adopt` operates while the runtime runs. On Windows, a folder in use cannot move, thus stop the boot task first.
- `node src/deploy.ts stage <commit>` clones the live slot into the other slot when it does not exist, and checks out the commit there.
- Then the stage installs the dependencies with the lockfile (`--frozen-lockfile`). `--page` also installs each package and builds the local page.
- Then the stage starts `outage-bundles.ts`. It writes the file of the outage bundles and checks it as a deploy checks it (AL-112).
- Then the stage starts `check.ts` and `main.ts load` with the new code. The mode `load` loads each module, also the ledgers that load at a first call, and starts no service.
- `check.ts` reads the live private files. `main.ts load` gets an empty temporary home, thus it cannot change the live home.
- `loadStep` gives the load its empty home. `runStep` puts the variables of a step over the environment of the stage.
- The stage and each of its programs run at the lowest priority of the processor.
- On Linux, the install, the page, the bundles, the check and the load run in a scope of the user manager (`systemd-run --user --scope`).
- The scope gives each step the processor weight 10. Next to a live runtime, it caps the memory of the step at a quarter of the memory of the host.
- When `deploy` stopped the runtime before the stage, the cap is the free memory less the reserve of the host. The cap is the quarter or more.
- A nice value does not count against another `cgroup`. The scope is next to the runtime, thus its weight counts against the runtime.
- A host with no scope runs the stage with only the low priority.
- When each step passes, the stage writes its mark in `host/deploy.json`: the commit, the time and the checks.
- The stage removes the old mark first. Thus a stage that stops in its middle leaves no mark.
- A first deploy has a live slot with no `deploy.ts`. Then the other slot starts its own `deploy.ts` with `ALERTS_LIVE`.
- `ALERTS_LIVE` names the live path in place of the path of the entry file (`liveRoot`). `install.ts` reads it too.
- `node src/deploy.ts swap` points the live path at the staged slot in one step. It refuses a slot with no mark of its commit, a missing check or a change in its tree.
- On Linux, the swap renames a new symbolic link over the old link. On Windows, it removes the junction and makes a new one. A start in that short gap fails, and the supervisor starts the runtime again.
- The old slot stays as it is. A swap to it goes back to it. Do not go back after the new code wrote a new kind of event to the log.
- `node src/deploy.ts status` gives the live slot, the commit and the mark of each slot, and the slot of the running runtime.

The supervisor and `install.ts` take the folder of the package from the path of the command line (`entryRoot`), not from the URL of the module. Node resolves the links in the URL of a module, but not in the path of the command line. Thus each start of the runtime goes through the link, and takes the slot that the link names at that time.

The supervisor loads its own files only at its own start. The stage and the swap tell when a file of `SUPERVISOR_FILES` or the version of `@mark1russell7/service` changes. Such a change needs a restart of the boot task.

The environment variable `PNPM` gives the program of pnpm. A path that ends in `.cjs` starts with Node. On Windows the variable is necessary, because Node cannot start `pnpm.cmd` with no shell.

After a swap, a deploy of new code to the live checkout does these steps, with no elevated shell:

1. The swap puts the new code at the live path. The runtime takes it at its next start.
2. Start `node src/install.ts restart` in the runtime package, through the live path. It checks the private files with the new code. A problem stops it before the request.
3. The command writes a new request. Then it waits for a new process ID in `host/runtime.json`, for the readiness of the new runtime, and for the end of its start marker.
4. Code 0 tells that the new runtime is ready with the private files. Code 1 gives the problem, for example a new runtime on the last good set. Code 2 gives a wrong command.

The check of the profile `daemon` also needs the key `HEALTHCHECKS_PING_URL`, because the live instance needs its outside heartbeat.

A writer of the configuration does these steps, thus the live instance does not use a bad file:

1. Write the new file in the folder `ALERTS_HOME`, next to `config.json`.
2. Start `node src/check.ts <file>` in the runtime package. The check uses `checkConfig`, with the keys, the channels and the check of the profile `daemon`.
3. Rename the file to `config.json` only when the exit code is 0. Code 1 gives the problems, and code 2 gives a wrong command.

The output of the check gives the count of the places, the people, the contacts and the policies, or the problems. It holds no value and no path.

The check also refuses a file in which a system of `OPERATOR_SYSTEMS` has no watch (AL-121). A report of such a system reaches no person, thus nobody reads the check of that part of the system. The start of the runtime accepts such a file, because a start with one report that nobody reads is better than no start. A watch of an unknown system `alerts.*` is also a problem, because it matches no report.

A writer of a part does these steps. The check reads `config.json` and the other parts, thus it finds an entry that is in two files.

1. Write the new part in the folder `ALERTS_HOME`, not in the folder `parts`.
2. Start `node src/check.ts --part <name> <file>` in the runtime package. The check uses the file in place of the part `<name>`.
3. Rename the file to `parts/<name>.json` only when the exit code is 0. A bad name of a part gives the code 2.

The runtime adds the codes of the zones near each place with a position (`withZoneCodes`). Thus a writer gives a position and one code of the state of the place. A `same` code of the county is better, because the IPAWS and radio alerts use it.

- At the start, the store of shapes gives the outlines of the zones of each state of the codes of the place. No request names the position.
- The function `zoneCodesNear` gives the codes of each county and forecast zone in the buffer of the place. The codes are the UGC codes, the `same` code of each county and the `state` code.
- The codes of the file stay first. The runtime only adds codes. It does not write `config.json`.
- The added codes hold the `state` code. Thus the NWS API source asks by state, not by zone.
- After a refresh with requests, when no task is due, the instance compares the codes again. A change starts `onPlaceCodes` one time. The profile `daemon` then stops, and the supervisor starts it again with the new codes.
- A place near the line of a state gets the zones of the states of its codes only. To watch a zone of the next state, give a code of that state too.
- The first start with a new state has no outlines of that state. The place uses the codes of the file until the store has the outlines and the runtime starts again.

The function `sourcePlaces` gives the places for one source, with no label, and with a position only when the place shares it with that source. The function `localPlaces` gives each position for the matching on the machine of the instance.

A person also watches subjects, other than places, in `PersonWatch.subjects`: a source of the system, a service or a cloud region. A watch with no id matches each subject of its system. A rule with places does not apply to a subject. The person who operates the system watches `{ system: "alerts.source" }` and `{ system: "alerts.channel" }`, and gets the health reports, the quota reports and the balance reports. A person with an interest graph (`PersonWatch.interests`) gets the routing by the relevance of [`RELEVANCE.md`](RELEVANCE.md).

The positions of the places do not go to a source. A source fetches by area, for example all the alerts of a state, and the core matches the places on the machine of the instance. So a `WatchedPlace` gives an adapter region codes and a buffer, and no name, no address and no position. A source that needs a position gets it only when the owner lets that source get it.

The core matches the area of a report to a place with one rule for each source. An area block is a group of areas that tell one area together. The adapter writes the key of the block in the field `block` of each area. The key is unique in the report. The merge puts the report id before the key, so the blocks of two reports stay apart.

- A block with a shape decides by its shapes for a place with a position. The place matches when the great-circle distance from its position to the nearest polygon or circle of the block is not more than its buffer. The codes of that block do not decide for that place.
- A block with no shape decides by its codes. A place matches when the codes of the block cover one of its codes.
- A place with no position matches by the codes of each block.
- `@mark1russell7/geo` can refuse a shape, for example a ring with fewer than 4 positions. When it refuses each shape of a block, the codes of that block decide. This error is on the safe side. The match has `shapeRefused: true`, and the view tells it.
- A fire zone code (`ugc-fire`) covers only a fire zone code of a place. A place with no fire zone code of a state uses its forecast zone code (`ugc`) with the same code. This is on the safe side. The match has `zoneFallback: true`, and the view tells it.
- In a block with zone codes of a state, the county codes of that state do not widen the match (AL-69). The county codes are the UGC county codes, the SAME codes and the FIPS codes of a county.
  - A county code of a place does not decide when the place has a zone code of the same kind and state as a zone code of the block. Then the zone codes decide for that place.
  - A place with no zone code of that kind and that state keeps the match of its county. Thus no place loses an alert that it got without a zone code.
  - For example, a Red Flag Warning names 2 to 26 counties and no shape. A place with a fire zone code matches only when the warning names that fire zone.
- One block that matches is enough.
- The areas with no block key keep the union rule. Their codes are the floor of the match, and a shape adds a place in its buffer. A shape that geo refuses adds no place.
- A position in a shape has the distance 0. The reason `place` of the assessment has `distanceKm` when the distance is in the buffer. A match by a shape only has no codes.
- `@mark1russell7/geo` gives the distances. An edge of a polygon is a straight line in longitude and latitude, as in GeoJSON (RFC 7946).

### A moving place (AL-40)

A watched place has a fixed position. A moving place gets its position from the phone of its person. Thus the relevance and the rule of the life-safety warnings also cover the place where the person is at that time.

The format:

- A moving place is a place of the configuration with the field `moving`: `{ "device": <id>, "maxAgeMinutes": <minutes> }`. It has no `at`.
- The field `maxAccuracyKm` of `moving` is optional. The default is `DEFAULT_MAX_ACCURACY_KM`, 2 km.
- Its `codes` give the states and the country where the person can be. The runtime adds the zone codes near each fix.
- A moving place has no `sharePosition`. The load refuses the field on a moving place. Thus no source gets the position.
- A source gets the codes of a moving place with no position. Thus the sources fetch the states where the person can be.
- `localPlaces` does not give a moving place. A moving place goes into a pass only from a fix.
- A fix is one reading: `PositionFix` `{ place, at, accuracyKm, observedAt }`. The core gives the type and its pure rules.
- The function `movingPlace(place, fix, now, codes)` of the core gives the `WatchedPlace` at the fix, or `undefined`.
- It gives `undefined` with no fix, with a fix older than `maxAgeMinutes`, and with a fix in the future by more than one minute.
- The buffer of the place at a fix is `bufferKm` plus `accuracyKm`. Thus an imprecise fix widens the match, on the safe side.
- `nextFix` keeps the last good fix after a fix with a problem, a doubt over `maxAccuracyKm` or an older time.
- `passPlaces(config, fixes, now, codesAt)` gives the places of a pass: the fixed places, then each moving place at a fresh fix.
- `staleMovingPlaces` gives the moving places with no fresh fix.
- A person watches a moving place as a fixed place: by its id in `places`, in the interest graph and in a rule of `mandatory`.

The runtime:

- The intake is the procedure `alerts.position` on the listener of the intake of the operator (`runtimeHost`, AL-95). It needs the entry `tell`.
- Give this URL to the phone: `http://<host>:<port>/tell/alerts/position`. A proxy of the private network takes the calls to the loopback listener.
- The phone sends the token of `tell.token` as the password of HTTP Basic auth. A call with the Bearer token also passes.
- The intake reads the JSON of OwnTracks, an open phone app: `_type` `location`, `lat`, `lon`, `acc` in meters and `tst` in seconds.
- The intake ignores each other `_type`. It answers `[]`, the empty list of messages that OwnTracks reads.
- The tracker id `tid` of OwnTracks is the `device` of the moving place. The intake refuses an unknown device with `BAD_REQUEST`.
- Each call has a span, a log record and an entry of the histogram `rpc.server.call.duration`, with the outcome in `alerts.position.outcome`. They hold no position, no place and no device.
- The text of a refusal holds no position.
- `nextFix` decides if the intake keeps a fix. The intake records the cause of the last refused fix of each place.
- The file `fixes.json` of the home keeps the last fix of each moving place. The runtime writes it atomically with the mode 0600.
- The runtime reads `fixes.json` at the start. It drops the fix of each place that is not a moving place of the configuration.
- At the start of each pass, `passPlaces` gives the places of the pass. The coverage, the threats, the admission, the observe mode and the delivery read them.
- The store of shapes, the choice of the transit feeds and the watch of each source get only the fixed places. Thus a fix changes no fetch.
- A fix in or near an outline of the states of the file gives the zone codes near it. The search buffer is `bufferKm` plus `accuracyKm`.
- A fix with no outline, or outside each outline, keeps the codes of the file.
- The health route has a read for each moving place. It has the time of the last fix, `failed` for a stale place, and the cause of a refused fix.
- The read holds no position.
- A moving place with no fix in its age limit is not in the places of the pass.
- A stale moving place is the private system report `system.place.stale` for the persons of the place. It has the label of the place and no position.
- Only a copy that took a fix of the place gives this report. Thus a copy with no phone tells nothing.

The holds at the edge of an area:

- A fix at the edge of an area goes out and back in. Without a hold, each return starts a new episode with new message keys.
- Thus a hold keeps the match of a moving place. The function `holdPlaces` of the core gives the holds after each pass.
- A moving place that the area of a live incident covers holds that incident at its fix of that pass.
- A later fix in the area moves the hold to that fix. A fix out of the area or a stale place keeps the hold.
- The `route` reads the places of each incident with its holds (`heldPlaces`). A fix in the area wins over the hold.
- Thus the route stays until the incident ends or the person acknowledges it. An acknowledgment stops the sends of the route.
- The hold stays after the acknowledgment until the incident ends. Thus a flap after an acknowledgment starts no new episode.
- The end of the incident ends its holds. A change of the area that leaves the held fix and the fix of the pass ends the route.
- A fixed place has no hold. Its route ends when the area no longer covers it, as before.
- The dispatcher keeps the holds in memory only. No log, no file and no payload gets a hold, because a hold has a position.

The privacy rules:

- The fix stays on the copy that takes it. It is in memory and in the file `fixes.json` of the home of that copy only.
- The exchange, the sync of the configuration and the map payload do not carry a fix. A mirror and the cloud copy do not get it.
- No log, no problem text and no why line holds a position of a fix. A why line names the place by its label.
- The phone sends the fix over the private network of its person, to a copy on a machine of that person.

The limits:

- A restart loses the holds. After a restart, the first fix out of the area ends the route. A later return sends again.
- A person who leaves the area for real keeps the route until the incident ends or the person acknowledges it.
- Only the copy that takes the fixes watches a moving place. When that copy is down, no copy watches it.
- A stop of the runtime loses the last fix when the home store does not have it. The next fix of the phone gives it again.
- The phone app decides the time between two fixes. A long time between fixes makes the place stale.

To set up a phone:

1. Add the entry `tell` to `config.json` of the home, if the home does not have it. The runtime then makes `tell.token`.
2. Add a moving place to `config.json`. Give it the states where the person can be. A sample:

   ```json
   { "id": "phone", "label": "Phone", "codes": [{ "system": "state", "code": "KS" }, { "system": "iso3166", "code": "US" }], "bufferKm": 5, "moving": { "device": "ph", "maxAgeMinutes": 60 } }
   ```

3. Add the id of the place to `places` of the person, and to each rule of `mandatory` that must cover the person.
4. Make a proxy of the private network to the loopback listener of `tell`. Only the machines of the person can reach it.
5. Install OwnTracks on the phone. Set the mode HTTP, and set the URL `https://<host of the proxy>/tell/alerts/position`.
6. In OwnTracks, set the tracker ID to the `device` of the place. Set the password to the text of `tell.token`. The user name is free.
7. Set the monitoring mode `Move` while the person travels. The mode `Significant` sends a fix only after a large movement.
8. Make `maxAgeMinutes` longer than the longest time between two fixes of the phone. Else the place becomes stale between fixes.
9. Examine the health route. The read `fixes of the moving place <id>` gives the time of the last fix, and the cause of a refused fix.

Do not put the token, a fix or the address of the proxy in a file of the repository, a log or a message.

### The fire zones of the NWS (AL-33)

The NWS has three kinds of UGC zones in a state: the counties (`KSC173`), the forecast zones and the fire weather zones. A forecast zone and a fire zone can have one code (`KSZ083`) and different outlines. Thus the two kinds have two region systems: `ugc` for the counties and the forecast zones, and `ugc-fire` for the fire zones.

- The products of the fire zones are the Fire Weather Watch (`FW.A`) and the Red Flag Warning (`FW.W`). The function `ugcRegionCodes` of format-nws gives `ugc-fire` for a zone code of an alert with the phenomenon `FW`.
- The NWS API names the kind of each zone in `affectedZones`, for example `/zones/fire/<code>`. The NWS API adapter reads it first.
- A place gets its fire zone codes from the fire zone outlines in memory, as it gets its forecast zones. No request names its position.
- The shape store gets the list of the fire zones of each state, and the outline of each fire zone. The fire zones are not in the basemap.
- The function `fireZones` of the store gives the fire zones of a state only when it has the outline of each zone of the list. Otherwise it gives none, and the place keeps the fallback to its forecast zone.

The keys of the sources:

- An alert of the NWS API is one block with the key `feature`. Its geometry is the warned area, and its codes name each county or zone that the geometry touches.
- For a message of the NWS, the IPAWS adapter gives each CAP `area` element its path as the key, for example `info[0].area[1]`.
- In CAP, the area of an `area` element is the union of its polygons, circles and geocodes. Only the NWS is known to write the warned area as the polygon. Another sender on IPAWS can mean the union, so its areas have no key. They keep the union rule, on the safe side.
- The IEM rows have only codes, so they have no key.

A known effect of the blocks: the NWS API and IPAWS copies of one warning are two reports, so each copy has its own blocks. When one copy has only codes, those codes match a place out of the polygon of the other copy. The error is on the safe side.

Two codes match when their systems and their values are equal, or when two SAME codes name regions that meet (`regionCovers`). A SAME code `PSSCCC` has the part `P`, the state `SS` and the county `CCC`. The part `0` is the full county, the county `000` is the full state, and `000000` is the full country (47 CFR 11.31).

- A part matches the full county, and the full county matches each part. Two different parts do not match.
- A code of a state matches each county of that state. `000000` matches each SAME code.
- The rule errs on the safe side: an alert for a full state goes to each place of that state.

The area `{ type: "place" }` covers that watched place only. Only the reports of the core use it. When the areas have no code and no place, and no place of the person has a position, the assessment gives the reason `no-codes`. The first sources, the NWS and IPAWS, give codes with each area.

## The map

The function `mapView` of the core gives the view of the map from the state of one pass. It takes the incidents, the assessments, the places, the coverage and a `ShapeLookup`. The view is a pure calculation, and the order of its inputs does not change it.

- Incidents: each live incident, from the highest level, then the highest severity, then the anchor. The level is the highest level over each person.
- Status: each incident keeps its status: `actual`, `exercise`, `system`, `test` or `draft`. A renderer gives each status other than `actual` a look and a legend entry of its own. Thus a test does not look like a real alert.
- Shapes: each polygon and circle of an incident, and the shapes of each region code from the store. A code with no shape goes to `unshaped`, and the renderer lists it as text.
- Places: the label, the position and the shapes of the smallest region with a shape. Each place also has its highest level, its live incidents and its gaps of coverage.

The level of a place is an upper bound. An assessment keeps only the highest level of its places. Thus a rule that lowers the level at one place does not show on the map.

The store of shapes fetches each zone and county of a state, not one code. A fetch of the code of a place names the place to the server. The map has no tiles from an outside server, because the tiles around a place also name the place. The renderer draws the outlines of the states, the counties and the zones.

The view holds labels and positions. Only a route on the loopback address gives it, and `GET /status` does not hold it.

The route `GET /map` of the runtime gives the `MapPayload` of `mapPayload`:

- `format`: `alerts-map/1` (`MAP_FORMAT`). A change that breaks a reader gets a new name.
- `at`: the time of the last pass, or `null` before the first pass.
- `view`: the view of the last pass. The payload assesses each live incident for each person, with the policy of the delivery. With the priors, each incident that reaches a person has its shadow score (`shadow`). The score does not change the level.
- `basemap`: the regions under the view, simplified for the view box of the page.
- `breadth`: the breadth of the indicator signals of the last pass, in the world and at each place. A runtime with no store of the readings has no field. The field is optional, thus the format keeps its name.

Thus the level on the map is the level that the delivery gives. A mute with the effect `absent` gives `none`, as in `route` (`reachedAssessment`).

The API also serves the built local page (`packages/site/dist`) on the same address. The path `/` gives `local.html`, and the page reads `GET /map` on its own origin.

- The files come after the routes. A path of no file gets 404.
- Each file gets the policy of the folder: no inline script, no inline style and no connection to another origin.
- The theme before the first paint is the classic script `theme.js`, not an inline script. The plugin `themeFile` of `packages/site/theme-file.ts` adds it to the build and to the head of each page.
- Build the page before the start of the runtime: `pnpm --filter ./packages/site build`. Without the build, the path `/` gives 404.
- After each move of the checkout to a new commit, build the page again. The build needs no restart of the runtime.
- The start line, `install.ts status` and `install.ts restart` tell if the page is not built, or older than its source files (`readPageState`).
- The page is stale when a source file of a package is newer than `local.html`. The source files are `PAGE_SOURCES`.
- An install with `--prod` has no `vite`, thus a copy on that install serves no page. The warning does not change the exit code of `status`.

#### The atlas

The page `atlas.html` shows the whole system on one page. The runtime serves it next to `local.html`. It names no person and no place, thus a person can show it to others.

- The milestones: one bar for each milestone of [`ROADMAP.md`](ROADMAP.md). The plugin `milestonesFile` counts the items at the build and writes the bars into the page. A status that the plugin does not know stops the build.
- The live public incidents: a globe, and a flat map in a browser with no WebGL 2. `publicMap` keeps only the incidents of the feed (`GET /feed`). Thus a private report and a report of the system are not on the page. It also removes each place and the basemap.
- The calculation of one priority (`prioritySteps`): the reports, the merge, the facts, the standard table, the level of the copy and the shadow score.
- The setup (`setupGraph`): the counts of the sources, the watched kinds, the copies, the places, the channels and the people. A part with no read has no count.
- The risk of the present (`riskPanel`): the band of the CAP certainty for each kind with a live incident at a watched place. The page holds each security chance, because the area of such an alert is much larger than the reach of one event.
- The sources: the health panel of the local page.

The map comes first in each refresh, and the other routes only after a good map. Each read of a refresh sends one `traceparent`. A failed read of the map shows the shared error view. The public site also has the page, with the bars and the error view only.

### The health route

The route `GET /health` of the runtime gives the `HealthPayload` of `healthPayload`. The page reads it on its own origin, next to the map. `healthPayloadSchema` checks it.

- `format`: `alerts-health/8` (`HEALTH_FORMAT`). A change that breaks a reader gets a new name. The second format added `reads`.
- The third format gives the list `floors` of each balance in place of one `floor` (AL-61).
- The fourth format adds `channels` (AL-65). The schema refuses an unknown field, thus an added field breaks a reader too.
- The fifth format adds the `message` of the last failure of each source (AL-182).
- The sixth format adds `longDown` (AL-287).
- The seventh format adds `lastHold`.
- The eighth format adds the `reach` and the `overdue` sends of each channel.
- `at`: the time of the last pass, or `null` before the first pass. The sources, the lateness and the coverage come from that pass.
- `now`: the time of the read. The stages of the copies and of the balances are at this time.
- `sources`: the health of each source. The last failure keeps its time, its kind and its redacted message (`failureMessage`). The redaction removes each value of `secrets.env`, each token of a known shape (`SECRET_SHAPES`, `CONTEXT_SHAPES` of `@mark1russell7/text/redact`), the user part of each URL (`URL_USER_SHAPE`) and the path, the query and the fragment of each URL (`URL_PATH_SHAPE`), because they can hold a key or a place. The message keeps the scheme and the host, and at most `FAILURE_MESSAGE_LIMIT` (300) code units. A failure with an empty message has no `message`.
- `longDown`: each source in `DOWN_STATES` with no good fetch for `LONG_DOWN_AFTER` (7 days) or more, from the oldest last good fetch. Each entry has the time of the last good fetch, its age and the kind of the last failure. A source with no good fetch counts from the start of its state. A short fault ends by itself, but a long fault needs a change of the source. The local page tells these sources in a sentence of their own. The option `longDownAfter` of `healthPayload` changes the limit.
- `lateness` and `coverage`: the lists of the view of the last pass.
- `copies`, `quotas` and `balances`: each watch with its stages. The stages come from `copyStages`, `quotaStages` and `balanceStages`, thus the page and the system reports agree.
- `reads`: each read on a schedule other than the balances, for example the replies of the texts and the spend of Twilio. Each read has the end of its last read that passed, a `failed` flag and the time of its next read. It holds no message and no value of the read.
- `channels`: each channel of this copy at the time of the read (`Runtime.channels`). Each channel has its endpoints, the time of its last good call and its run of failed calls. The run keeps the kind of each failure, and not its message. The flag `down` is `runOpens` of the run under the policy `channelDown` of the configuration. A probe that passes gives a new time in `good` and ends the run.
- The `reach` of a channel is `person` or `machine`, from the field `channelReach` of the configuration.
- The field `overdue` of a channel tells its overdue sends at the last pass: their count, the due time of the oldest and a `text`.
- An example of the text is `2 sends are overdue. The oldest is 39 hours after its due time.` It holds no message, no person and no place.
- A stuck channel can have overdue sends with `down` false, because the kinds `refused` and `rate-limited` do not count in the run. The panel "Sources" shows such a channel with a warning.
- `lastHold`: the last hold of the runtime before its start: its token, its start, its end, and a flag for an end at the time limit. The supervisor writes it into `host/runtime.hold.last.json`. The start of the runtime also writes it to the log. A copy with no hold so far has no `lastHold`.

The coverage holds the ids of the places. Thus only the loopback address gives the route, as for the map.

The local page shows the payload in the panel "Sources" (`packages/site/src/health-read.ts`, `health-view.ts`).

The panel "Indicators" of the local page shows the field `breadth` of the live map (`packages/site/src/indicators-view.ts`).

- The first row is the world, and each other row is a watched place. Each row tells the dimensions out of their normal level and the dimensions with a read.
- Each row has one line for each dimension with a series: the series out of the normal level, and the series with no read.
- The panel tells the counts, and no decision. The threat level (AL-24) reads the same counts.
- The panel is of the present, also when the map shows a past time. The history keeps no breadth.
- A runtime with no store of the readings gives no field, and the panel tells it. A breadth with no series tells that no source gives indicator readings yet.

- The page reads the route after each good read of the map. A runtime with no `health` option gives 404, and the panel tells that it has no health.
- Two sentences sum the payload: the sources, and the quotas and balances that stop or limit a message. A link at the top of the page has the same sentences.
- Each source has a row with its state, the time since its last good read and the kinds that it covers. The source that needs attention is first.
- A source that is down or late needs attention. A source is late when an entry of `lateness` has the state `late` and names it in `to`.
- A quota, a balance or a copy gets a row only when it has a stage. A read gets a row only when its last read failed. A channel gets a row only when it has a run of failed calls. A down channel stops each message on it.
- The health is of the present. For a past time of the scrubber, the panel tells that it stays at the present.
- After a failed read, the panel keeps the last rows. One sentence tells the time of that read in place of the two sentences.

### The read feed

The function `feedPayload` gives the `FeedPayload` of the route `GET /feed` (AL-293). Other products read the alert data from it. `feedPayloadSchema` checks a read.

The feed is the history with no person and no place. The route reads the query `since` as the history route does.

- `format`: `alerts-feed/1` (`FEED_FORMAT`). A change that breaks a reader gets a new name.
- `incidents`: the incidents of the public reports, each with its changes. A change has no level and no place.
- `reports`: the facts of each report that its source published. A report has no address, no parameter and no key of the merge.
- `at`, `since`, `next` and `regions`: the fields of the history.

The feed drops each incident with a report of the system (`SYSTEM_SOURCE`). These reports tell the state of the copies, the channels and the accounts.

The first reader is the page of the public feed (`public-feed.html` of the site). The API serves it next to the local page, on the loopback address. The page reads no other route.

- The page reads `GET /feed` on its own origin every 30 seconds, and it keeps the feed with `addFeed`. Every 10 minutes it reads the whole feed. Only that read drops an incident that the runtime retired.
- It shows the live incidents on the globe or on the flat map, and in a list. The buttons above the map keep one category.
- The color is the severity that the source gives. The feed has no level, thus the page shows none. The atlas (`atlas.html`) also reads the feed. It gets the level of each incident from `GET /map`.
- After a failed read, the page keeps the last feed with its time, and it shows the shared error view.

A reader that keeps the feed in a storage uses `syncFeed` of the package `feed-store`. Its option `whole` reads the whole feed. Use it at intervals, for the same reason.

### The history

The function `historyPayload` gives the `HistoryPayload` of the route `GET /history`. A time scrubber of a page replays how each incident grew. `historyPayloadSchema` checks the payload. The runtime gives the route on the loopback address only.

The query `since` is one whole number of milliseconds since the epoch, with no sign. With no query, the route gives each incident. A bad query, or two values, get the status 400 with a `problem`.

- `format`: `alerts-history/1` (`HISTORY_FORMAT`). A change that breaks a reader gets a new name.
- `at`: the time of the last pass, or `null` before the first pass.
- `since`: the payload has each incident with a change at this time or later. The value `null` gives each incident.
- `next`: the newest time of a change or of a time edge of the merge state, or `null` with no change.
- `incidents`: the history of each incident, in the order of the anchors. Each incident has each of its changes, from the oldest.
- `regions`: the shapes of each region code of the changes, one time each. A change names its codes, and the shapes stay out of each change.

A change comes at each time of entry of a report of the incident on this copy. An end mark of a known report also gives a change.

A time edge gives a change when the view of the incident changes at that time with no new fact. The time edges are the expiry of a report, the end of the window `pastWithin` of a table and the end of a mute. They count up to `at`, or up to the newest time of entry when it is later. An import can come after the last pass. Thus the view at a time is the last change at or before that time. A reader needs no rule of its own for an expiry.

The change has the parts of the incident that the copy knew at that time:

- The change has the live parts, as the map has only live incidents. With no live part, it has each part, and `live` is false.
- The level is the highest level over each person at that time, with the policy of the delivery and the mutes.
- Two parts of an incident before their merge give one change. The change has the higher level and severity, and the areas of the two parts.
- `certainty` is the highest CAP certainty of the parts of the change, from `observed` to `unknown`. A reader tells an observed event from a forecast with it. A payload of an older copy has no `certainty`, and a reader then uses `unknown`.
- `places` has each watched place in the areas, in the order of the input places. The level of a place is the highest level of the assessments with the place. A matched place with no assessment has the level `none`. The map uses the same rule.
- The time of entry comes from the clock of this copy. Thus a late import of a report of another copy comes after the `since` of a reader.

The input `entered` gives the time of entry of each report and each end mark (`EntryTimes`). Without it, the history uses `OWN_ENTRY_TIMES`: the time of receipt of each report and the time of each end mark. The runtime keeps an index of the times of entry next to its state:

- An import gets the time of the exchange event of its read. The runtime writes that event after the imports of the read, with the time of this copy.
- The first time stays. A later read of the same part changes nothing.
- An own part keeps its own time. A part of the two sides gets the earlier time.
- A step of the clock moves each time of the index, as it moves the own parts. A retired report loses its times.
- The index is a fold of the log. Thus a restart gives the same times. A write that fails changes no time.

A reader keeps its histories by anchor:

1. Read with no `since`. Keep `next`.
2. Read again with `since` set to the last `next`. The payload gives the incident of the newest change again, because one time can get a later report.
3. Replace the history of each incident of the payload. Drop each history whose anchor is a report of an incident of the payload, because these incidents merged.
4. When `next` is below `since`, a step of the clock moved the times back. Read again with no `since`.
5. Read with no `since` at intervals. Only this read removes the history of an incident that the runtime retired.

The module `history-reader.ts` of the core is this reader as a pure calculation:

- `addHistory` adds one answer to the histories of a reader (`Histories`). It does the steps 3 and 4, and it gives the `since` of the next read.
- `historyTimes` gives the times of the changes. A time scrubber shows a tick at each time.
- `historyView` gives the view of the map at a time. It has the last change of each incident at or before that time, when that change is live.

The reader has no rule of its own for an expiry, because a time edge gives a change. The view has the type of the view of the map route (`MapView`), so one renderer draws the two. The level of a place is the highest level of the place in the changes of the view. A place of the view has no gap, because the history has no coverage. The test `history-replay.test.ts` holds this view equal to the view of the map at each time.

The work for an incident with no change and no time edge at `since` or later is only the read of its times. The levels come from the watches of the people, thus only the loopback address gives the route.

### The interests

The function `interestsPayload` gives the `InterestsPayload` of the route `GET /interests`. The panel Interests of the local page shows it. `interestsPayloadSchema` checks the payload. The runtime gives the route on the loopback address only.

- `format`: `alerts-interests/1` (`INTERESTS_FORMAT`). A change that breaks a reader gets a new name.
- `people`: one entry for each person of the configuration, in the order of the configuration.

Each entry has these fields:

- `person` and `label`: the id and the label of the person.
- `routing`: `graph` when the interest graph decides, or `places` when the watched places decide. A graph of another person gives `places`.
- `rows`: the rows of `composeInterests` for a person with the field `defaults`. Otherwise each edge of the graph of the person is one row.
- `mutes`: the mutes of the graph.
- `labels`: the label of each node of the rows, from the places, the labels of the graph and the taxonomy.
- `problem`: the problem of the join, when the load refused the defaults. Then the rows are of the graph that the person keeps.
- `plan`: the plan of the person (`personPlan`). It is absent when the caller gives no recipients.

The plan has the policies of the person and a list of cases. Each case is one kind, one subject and one level, and it has the steps that the channel rules remove. The functions `policyFor` and `ruleSteps` make each case, as they do for a real incident. A rule changes only the statuses `system`, `test` and `exercise`. The plan holds no address. The panel Alert plans of the local page shows it.

The configuration does not change in a process. Thus the runtime makes the payload one time, at its start.

## Relevance

The relevance of an incident for one person is a calculation over the interest graph of the person (AL-35). The types are in the section "Relevance" of `contracts.ts`.

`RELEVANCE.md` describes the model, the defaults, the three kinds of opt-out, the why record and the gates.

The why line is live for the match by places:

- `route` gives each route of a live incident the `WhyRecord` of the matched place with the first id (`placeWhy`). Thus the order of the configuration does not change it. A match by subjects alone gives no why at this time.
- The runtime makes the line of each channel with `whyLine`, from the record and the labels of `placeLabels`. The labels stay in the runtime. No record and no event of the log holds them.
- A label goes into a line only when it is plain words. A line holds no digit, no code in capitals and no colon after its prefix. Thus it holds no address, point or region code.
- The gate test "The why fits each channel" holds each limit of `WHY_LIMITS` over seeded records and labels.

The calculation over the graph is in `relevance.ts`. The routing does not read it at this time. `RELEVANCE.md` tells its functions and its gates.

## The schemas

The file `schemas.ts` of the core has one zod 4 schema for each data type of the contracts and of the configuration. A schema checks data at a trust boundary. The boundaries are the output of a map function, the event log, the private configuration and the procedure tools.

- The types stay the source of truth. The type check fails when a schema and its type are different. This includes each optional key and each readonly key.
- Each object is strict, so an unknown key fails. An optional key with the value `undefined` also fails.
- No schema has a transform, so `z.toJSONSchema` converts each one for the procedure tools.
- A refinement holds each rule of a value that a type cannot hold, for example the anchor of an incident or a known kind code.
- The function `checkWith` checks a value with a schema at a boundary. Each problem names the path and the rule, for example `places[0].bufferKm`. It does not hold the value.

## Open points

- The threat level does not read the breadth of the signals yet. No source gives the table of the zones yet.
- A new store gives no base rate for 30 hours: the history of the units starts empty. A restart keeps the history.
- The reads of one unit in near hours are not independent. A signal of one day gives 24 reads with a signal. Thus the Wilson interval of a history is too narrow.
- The calculation of the level (AL-31) does not read the weighted surprise or the pairs yet.
- The atlas has no table of the regions of each zone yet. Until then, each series of a zone is in `unplaced`.
- A fault of the store of the readings goes only to the output. The health payload does not show it yet.
- The season of a baseline is in UTC. A change of the clock moves a local rush hour by 1 h in UTC. A season in the local time of the area, with the civil time of `@mark1russell7/algebra`, replaces it.
- Some currencies are not in the grammar of `@mark1russell7/quantity` 0.4.2, for example `AUD`. A measure in such a unit fails its schema until the package adds the unit.
- The procedure tools take the schema of each input and output from `schemas.ts`.
- The link rule has two families, the earthquakes and the geomagnetic storms. Each other kind with two sources of different ids gets its family with its second source.
- The calculation of the level from probabilities and costs (AL-31), with the base rates from the event log.
- The count of misses that ends a report of a snapshot source is 2 (`SNAPSHOT_MISSES`). This value is a shortcut. A measure of the flap rate of the IEM list replaces it (AL-8).
- A copy can read the log of another copy more than 6 hours late. Then it can retire a quiet incident that the other copy sent. The tombstone keeps out the late delivery.
- The log has no index by time. Thus `/history` gives a quiet incident only for its quiet horizon of 6 hours.
- The frame clock does not see a step while the process is down, because the first frame starts with the process. Then a time of the log can be after the first pass.
- The park times of the hosts in `polite-crawler` do not move at a step of the wall clock.
- The quota gates read the wall clock with no frame. Their windows are civil times, thus a step changes them as it changes the calendar.
- A system report does not name its copy. With two copies, the owner cannot tell which copy has the fault.
- The sync of the configuration does not copy `secrets.env` and `copy.json`, because they hold the keys and the settings of each copy. `deploy.ts keys` writes them from one encrypted source. Until a host has its age key and the source, a person copies the files over the tailnet.
