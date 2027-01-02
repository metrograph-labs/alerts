# @mark1russell7/alerts

## 0.14.3

### Patch Changes

- a166951: The answers of a person measure the default weights of their interest graph. An answer tells if one incident touched the person. New: `answerNode`, `answeredWeight`, `measuredEdges`, `answeredWatch` and `answeredInterests`, with the types `TouchAnswer`, `AnswerNode` and `AnswerRefusal`. `interestsPayload` takes the answers as an optional last parameter. A measured weight has the exact interval of Clopper and Pearson in place of the full interval. No count of answers stops an alert or changes its level.
- 82e8b4a: The settings of a copy have two new optional fields for a webhook receiver on one computer. `relayListen` is the address of the relay of the supervisor, and `relayUrl` of a copy in `peers` is the URL of that relay. `copyProblems` checks the two fields.

## 0.14.2

### Patch Changes

- 74b4dd6: A notice of the system itself goes to the daily digest first. It goes to the phone when its fault holds for the time of its rule, or when a warning cannot go out. The rules are data: `DEFAULT_SYSTEM_HOLDS`, the type `SystemHold`, the schema `systemHoldSchema` and the function `systemHoldOf`. The configuration has the new optional field `systemHolds`. The snapshot of `systemReports` takes the rules in the new optional field `holds`, and without it each report stays as before. New optional fields: `down` and `candidates` of the snapshot and `holdAt` of the step. New constants: `HOLD_PARAMETER`, `SYSTEM_HOLD`, `FUNCTION_HOLD` and `BLOCKED_HOLD`. A digest also tells each fault that ended in its hold time.
- afe696f: The coverage of the shown paths of a relevance comes from one shared function, `setsReliability` of `@mark1russell7/rigor-statistics`. The range of `@mark1russell7/collections` goes to `^0.14.0` for it. The last digits of `why.coverage` can differ, because the function multiplies the chances in a different order. PATCH: the public API does not change.
- 1e246f6: One function gives the state of a region code. New: `stateOfCode`. It reads the systems `state`, `ugc`, `ugc-fire`, `same`, `fips` and `iso3166`. The states of a watch and the county rule of an assessment use it, so a state code that is not a state is no state of a watch. `STATE_FIPS` and `STATE_POSTAL` now have the three countries of the free association: `FM` (64), `MH` (68) and `PW` (70).

## 0.14.1

### Patch Changes

- 633b317: One function has the age rule of a canary. New: `ageCanary`, its input `CanaryAge`, the constant `CANARY_CLOCK_SHARE` and the functions `newestAt` and `newestObserved`. They give the newest record at or before a fetch, from the records or from the observations. An item older than its limit fails as late. An item with a time after the fetch now fails too, when the difference is more than a tenth of the limit: a clock is wrong, and the check cannot tell the age.

## 0.14.0

### Minor Changes

- 0a0344d: A source can claim exact codes, and the coverage examines each kind of danger to life. New: the optional field `SourceDescriptor.exact`, the list `DANGER_TO_LIFE_CODES`, the function `coverageKinds` and the kind `system.coverage.life-safety` (`LIFE_COVERAGE_KIND`). With `coverageGroups` and `losses`, `systemReports` puts the gaps of danger to life of one place and one grade in one line. A source with no `exact` has prefixes as before.
  
  The function `coverageStops` and the field `SystemSnapshot.stops` give a new line to the loss of the last source of such a kind, also when a line of a smaller gap is open.
  
  Change a rule that names one kind of danger to life. With `coverageGroups` and `losses`, the gaps of two or more kinds of danger to life have the kind `system.coverage.life-safety`. Thus a rule or a mute for `system.coverage.met.tornado` does not match such a line. Name `system.coverage.life-safety` or `system.coverage` in it too.

### Patch Changes

- 0a0344d: An alert with an area that no map can read, a number that two senders share, or no end time does the safe thing. New: the area system `source-region` (`sourceRegion`, `isSourceRegion`), the function `elementAreas`, the mark of the sender of a CAP message (`capSenderMark`, with the parameters `cap.sender` and `cap.referenceSenders`) and the optional field `sender` of the input of `reportId`. The merge compares the senders of two marked reports. A stored report with no mark joins the reports of its key as before.
  
  A copy of the same message with a good area removes the region of the source from the incident. A cancel of each code that the map read ends the whole alert.

## 0.13.3

### Patch Changes

- 996140a: A loss of the coverage with no active threat has a hold time before it is severe. Before that, its report is `minor`, and it sends no push. The snapshot of `systemReports` takes the starts of the losses in the new optional field `losses`, and without it each report stays as before. The configuration has the new optional field `coverageHold`, and its default is 5 minutes (`DEFAULT_COVERAGE_HOLD`). New exports: `coverageLosses`, `CoverageLoss`, `CoverageLossInput`, `coverageHoldAt` and `downSince`. `gapGrade` has the new optional parameter `held`.

## 0.13.2

### Patch Changes

- 3ac9f38: `createSource` makes the procedures of a source from its descriptor, its fetch and its map function, with an optional canary check, lookup and close. `guardMap` makes a map function total: an error gives one fatal problem. `mapOfProvider` gives the map function of each provider of a source package, and `withValues` removes each parameter with no value.

## 0.13.1

### Patch Changes

- 14a74be: An alert call can ask for the key 1 as the acknowledgment. The new switch `callAck` of the configuration turns it on for each channel with the new field `ackKey`. New exports: `ackPress`, `ackChannels`, `takesAckPress`, `ACK_PRESS_SYSTEM` and `ACK_PRESS_TEXT`.
- ae275f7: The work of the routes, of the throttle and of the digest grows with the count of persons, not with its square, when a burst gives one private message to each person. The public API does not change.

## 0.13.0

### Minor Changes

- 94ce77e: A use report tells that the token of the reads ends in 14 days or less. `LimitUseRead` can hold the key and the end of the token (`UseToken`), and `UseStage` has the new stage `token`. `useTokenNoticeAt` gives the time of the notice.

### Patch Changes

- 6959d20: The daily status lists the open alerts of one level in the order of their relevance for the person. An event about a service that the person needs comes before a near event of less interest.
- cd1a42e: `routerOf` gives the routes of some of the persons, and `compareRoutes` gives their order. Thus a caller can make the routes in parts and drop each part. `route` gives the same routes as before.
- 9b57bb2: One record tells the start of an escalation for many persons. `EscalationStart` has the new optional field `others`, `groupStarts` makes the records and `personsOfStart` reads them. `route` reads both forms.

## 0.12.0

### Minor Changes

- 6f6c0c8: The configuration has the new optional field `channelReach`: `person` or `machine` for each channel. A channel with no entry counts as a channel of a person. A stuck channel that reaches only a machine does not stop the success pings to the check that the copies share. The health payload `alerts-health/8` adds the `reach` of each channel and its `overdue` sends, with the age of the oldest in words. The new exports are `channelReach`, `machineChannels`, `showsPerson`, `channelReachProblems`, `CHANNEL_REACHES`, `ChannelReach`, `ChannelReachConfig`, `ChannelOverdue`, `channelReachConfigSchema` and `channelOverdueSchema`.

## 0.11.1

### Patch Changes

- 8af34ec: The new function `drillInQuiet` tells if a run of a drill reaches the quiet window of its person. The new function `drillLine` gives the name of the line of a run. A caller can thus decide a start of a drill on demand with the rules of the schedule.
- 199278b: The new layer `base` of the interest graph (`baseLayer`, `BASE_DEFAULTS`) holds the few events that matter to each person wherever they occur. The switch `base: true` of the defaults of a person turns it on. An edge of an interest graph can have a test of the size of the event (`atLeast`), and `graphForSize` gives the graph for one severity.
- c7cdb08: A check-in has the new option `keypad`. With it, a reminder call asks for the code by the keys of the phone. The field `press` of a message has the new option `code`, and the constants `CHECK_IN_CODE_TEXT` and `CHECK_IN_KEYPAD_CODE` are new. The default keeps the old behavior.
- de7ae44: A missed start of a drill gives one notice, also when a stopped copy comes back and finds its own miss. The new functions `sharedSystemReport` and `drillMissesTold` tell which system reports go to the other copies and which missed starts a copy told.
- 64a7eec: One record tells the hold of the send limit for each person of the same incident, level, episode and time: the new optional field `EscalationHold.others`, with `personsOfHold`, `groupHolds` and `HOLD_PERSONS`. `limitRoutes` gives such records, and `limitRoutes`, `heldPersons` and `planDigests` read them. A burst of 1,000 incidents for 1,000 persons gives 994 records, not 994,000.
- f391062: The new function `personPlan` gives the escalation of a person and the steps that the channel rules remove. `interestsPayload` takes the recipients of the load, and each person then has the optional field `plan`.
- ca45b81: `graphForSize` gives a graph with no test of the size back at once, and it keeps no entry for that graph.
- c1c3691: A person can get a status message each day at a local time, and a message at each change of the threat level of a place (`statusStep`). The new field `status` of a person in the configuration turns them on.
- 9a8014d: The payload of the health has the optional field `traceView`: the address of the view of one trace, a template with `{traceId}`.
- 92fe74d: The settings of a copy have the optional field `weatherRadio`: the channel and the counties of the weather radio that its host hears.

## 0.11.0

### Minor Changes

- 2258283: The health payload `alerts-health/7` adds the optional field `lastHold`: the token, the start and the end of the last hold of the runtime. The new exports are `LastHold`, `lastHoldSchema` and `HOLD_TOKEN_LIMIT`.
- da291f0: The opt-in list takes email records: a record has a `number` or an `email`, and the consent words `email-consent/1` need an email address (`OPT_IN_KINDS`). `optInKey` and `optInValue` give the key of a value, with an email address in lower case. Breaking: the field `number` of `OptInRecord` and `OptInConfig` is optional now.

### Patch Changes

- 2f648a4: A check-in drill can ask its contacts for an acknowledgment. The new field `receipt` of `CheckInConfig` gives the message to a contact the level `life-safety` and an expiry after 5 minutes (`CHECK_IN_RECEIPT_TIME`). `checkInProblems` refuses the field on a check-in that is not a drill.
- 2f3994a: A `CopySettings` has the new optional field `attention` (`CopyAttention`): the reader of the edits of Wikipedia of one copy, with the most megabytes of its stream in one day. The new schema `copyAttentionSchema` checks it. A copy with no field does not open the stream, as before.
- cc6108a: A `CopySettings` has the new optional field `news` (`CopyNews`): the news reader of one copy, with its monthly cap in US dollars and its geocoder. The new schema `copyNewsSchema` checks it. A copy with no field reads no news, as before.
- 6a2d1a4: A `PersonConfig` has the new optional field `holdings` (`HoldingsConfig`): the securities, the banks, the currencies and the price series of a person. The load adds each one to the watched subjects (`watchWithHoldings`), in the systems of `HOLDING_SYSTEMS`. The new schema `holdingsConfigSchema` checks the names. A person with no field keeps the same watch as before.

## 0.10.3

### Patch Changes

- 4858348: A `Message` has the new optional field `ackLink`: the link of a page with the button Acknowledge, for a `life-safety` message. An `Acknowledgment` has the new way `link` in `via`. The instructions of a drill tell the person to push the button Acknowledge under the message.

## 0.10.2

### Patch Changes

- 4f7f125: The message of a drill run expires at the end of its wait. Thus a channel that repeats it, for example Pushover at priority 2, stops at that time, also when the cancel does not go. Before, the repeats went on for 3 hours. The text of the message tells where the button Acknowledge is: in the app, not on the lock screen.

## 0.10.1

### Patch Changes

- 9425aa6: The new function `historyRanges` gives the ranges of time that hold the history of a read. Thus a store reads only these ranges of a series, not each reading.

## 0.10.0

### Minor Changes

- 584597b: A copy watch has the new stage `memory` (AL-312). `CopyWatch` has the optional fields `memory` and `memoryLowSince`. The stage starts `MEMORY_LOW_LIMIT` (5 minutes) after the first read under the floor of the free memory of the host of the other copy. `copyMemoryAt` gives its time. The union `CopyStage` has a new member, thus an exhaustive record of the stages needs a new key.

### Patch Changes

- 4add468: The quiet rule of the retirement has the optional field `dormant` (`DormantRule`). With it, a live incident that no person knows retires at the dormant horizon after its last sent, receipt or end mark time. An example is a record of a catalog with a set life and no place. The default retires no live incident.
- f3fd724: The core has the reader of the read feed: `addFeed`, `NO_FEEDS` and the type `Feeds`. A reader adds each read of the feed to its kept feed, with the rule of the history reader.
- 0d92fc0: `matchPlaces` keeps the match of each area list and place object, and it gives the kept match again. A route pass does not calculate the polygon distances again for an incident that does not change (AL-300).
- 5671543: The core has the read feed of the alert data (`feed.ts`, format `alerts-feed/1`). `feedPayload` and `feedSteps` give the public incidents with their changes, and the public facts of each report. The feed has no person, no place, no level of a person and no report of the system. `feedPayloadSchema` checks a read.
- 0daa015: The relevance keeps the result of each graph, policy and input key, so a route does not calculate the same sums again (AL-300).

## 0.9.1

### Patch Changes

- 9c15670: A person with no policies of their own gets only the steps of the policies of the configuration on the channels of their contacts. The first step that stays moves to the time 0. The new function `reachablePolicies` gives these policies.
- 1bffea4: The check of a configuration keeps a place with a position and no region code. Such a place gets its zone codes from the outlines of the runtime at the start. A place with no region code and no position is still a problem.
- 806de8e: Each live chance has `areaKm2`: the area of the smallest shape of the incident that reaches the place. `riskNow` of stack-endurance 0.8.41 scales the band by the share of this area that one event reaches. `shapeAreaKm2` gives the area of a circle or a polygon.

## 0.9.0

### Minor Changes

- cb171c9: The health payload `alerts-health/6` adds `longDown`: each source that is down with no good fetch for 7 days or more (AL-287).

### Patch Changes

- d689c7b: The health machine has the knob `late_after` (`HealthOptions.lateAfter`, default `DEFAULT_LATE_AFTER`, 2). A source is `silent` for old data only after `lateAfter` canary checks in a row find old data. `HealthTrack.lates` holds the count. One late check thus sends no notice (AL-207).
- dc54948: The system reports have a memory watch of the host of each copy (AL-285). A free memory below the floor for the hold time gives the line `memory/low`, and each new out-of-memory stop gives the line `memory/kill`. The field `memory` of the copy settings sets the floor and the hold time.
- fa22435: The notice of the send limit has the count of the held alerts in its headline (`heldHeadline`). The first line of its text has the count and the first names (`heldText`). The notice has no instruction. A receiver that shows only the title and the first line of a body thus shows the count and the names (AL-286).
- 4cdf3c7: `liveChances` gives the live chance of each hazard case at each place from the open incidents. The band of each CAP certainty is `CERTAINTY_CHANCE`.
- 1dbca0b: The file of the live chances (`live-chances/1`): `liveChancesFile` writes it and `parseLiveChances` reads it. A query of the risk in a window reads the file.
- c7d5613: The types and the values that two modules shared in an import cycle moved to leaf modules (AL-265). The old modules re-export them. Thus the public entries do not change.

## 0.8.7

### Patch Changes

- b649938: The doc comment of `IndicatorAreaKind` names `iso3166`, the system of the place codes, for a country and a subdivision.
- bd1fb93: `ScorePriors` has the optional field `causeRates`: the national deaths of one person in one year from each cause (`CauseRate`, `RateRead`, `causeRateSchema`, `rateReadSchema`). The committed priors have the rate of unintentional CO poisoning, 1.5 per million persons in one year (CDC, MMWR 56(50), 2007). A planner uses it as a bound: no step of one person averts more deaths of a cause than this rate.
- 79a46cf: A source can skip the observe mode only with a reason and a volume bound (`observeSkip`, `observeSkipOf`, `overBound`). A source over its bound observes again until its count falls. `observeCut` gives the held incidents that reach a person (`missed`). `observeConditions` gives a cut line for their source, with the count and the short ids. The digest tells an updated system line again (AL-275).
- c0581ff: `PersonPrior` has the optional field `people`: the mean people of one area with a read. The committed priors have it for each kind with a read of the people. The deaths of one person times `people` give the deaths of one area with a read.

## 0.8.6

### Patch Changes

- e7277a4: The priors of the shadow score come from the base rates of the rates run 46733268306.

## 0.8.5

### Patch Changes

- 574fd66: Each step of `historySteps` is short at each size of the merge state (AL-266). The loops over all the reports, the end marks and the regions end a step after each `HISTORY_STEP_ITEMS` items. The groups come from the incidents of the full state, which a pass of the same state keeps. New: `reportLookup`, and `foreignIncidents` also takes a lookup by id.
- 0659839: A reminder of a check-in can hold the check-in link of the copy, with the title `Check in` (AL-273). The settings of a copy get the field `phoneIntake`.
- 6b433df: A message can hold a press: the call asks for the key 1, and the key checks in (AL-273).

## 0.8.4

### Patch Changes

- b06c979: The digest plan reads the deliveries and the holds of each incident from an index (AL-222). Before, each incident read each delivery of the person. The plans do not change.
- 600df6d: The alert `system.joint.over` gives the up share of its window in its headline and in the parameter `share` (AL-261).
- 77b60ab: The new function `historySteps` gives the work of `historyPayload` as short steps. A caller does the steps in slices, thus one read of a long history does not hold the event loop (AL-266).
- d907339: A check-in with the new optional field `drill` marks each reminder and each message to a contact as a drill, and the message to a contact asks for no action.
- f162fd3: The harm prior under an alert (`UnderPrior`) has an optional field `perPerson` (`PersonPrior`). It gives the deaths and the injuries of one person in one area under one alert, with the year and the sources of the people. The schema `personPriorSchema` checks it.

## 0.8.3

### Patch Changes

- b2d42a1: The committed priors give the share of CO poisoning in the deaths of a flood: 0 of the 104 deaths of three floods that the CDC counted, with an upper bound of 0.036 (AL-20).
- 9189f15: The class of each kind comes from one search of the list of classes (AL-222).
- e0bdae4: The live canary limit adds the step of the measured ages, thus a fetch late in a gap of the canary does not fail (AL-250).

## 0.8.2

### Patch Changes

- 58488e8: The breadth of an indicator of a country (ISO 3166-1) includes each place with an ISO 3166-2 code of that country.
- de9695b: The taxonomy has the kind `market.listing`: a new offer for sale passes the rules of the watch of a person.
- f548145: `packMap` keeps the canonical text of each shape object that it read. A second pack of the same shapes thus makes no text again (AL-225).
- 2a461ca: The new snapshot option `coverageGroups` puts the coverage gaps of one place and one grade in one line. The option is off by default (AL-241).
- 850640b: The atlas has round 58: the insolvency of insurers and the rail message, with two new codes in the taxonomy.
- 762a928: The core has check-ins (AL-68): a schedule rule, a ladder of reminders and a state machine, off by default, with the consent of each contact.
- 9cf1555: The result of `parseConfig` has the field `checkIns`: the address of each contact of each check-in (AL-68). The runtime sends the messages of the check-ins to these addresses.
- 7e09b23: The core exports `longestPrefixOf(kinds, kind, pick)`, which gives the value of the longest prefix of a kind that has a value, with its key.
