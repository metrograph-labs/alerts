# @mark1russell7/alerts-format-cap

The reader and the map of CAP messages for the sources of the alert system. CAP is the Common Alerting Protocol of OASIS. The package reads CAP 1.2 and CAP 1.1.

## The order of the calls

1. A source fetches a feed. `splitFeed` gives the text of each alert, and tells if the feed is whole. For a feed of links, `readCapIndex` gives the link of each message.
2. The source makes one observation of each text.
3. `mapCap` gives the reports of one observation: one report for each info block in the chosen language.

`mapCap` calls `readCap` and then `capReports`. A source calls these two functions itself only when it needs the message between them. For example, a source looks at the sender first.

```ts
import { mapCap, readCap, splitFeed } from "@mark1russell7/alerts-format-cap";

const feed = splitFeed(xml);
const read = readCap(feed.alerts[0]);
const sender = read.ok ? read.alert.sender : read.reason;
const observation = { id: "example", source: "example", fetched: 0, contentType: "application/cap+xml", body: feed.alerts[0] };
const result = mapCap(observation, { source: "example", origin: "example", keyed: false, region: ["US"] });
```

## The levels of a problem

The functions do not throw for bad input. They tell of each fault in a list of problems, and a problem has one of four levels:

| Level | What it means |
| --- | --- |
| `note` | The message has something that is not usual, and the report lost nothing. |
| `lossy` | A value of the message is not in the report. This is the default level. |
| `skip` | The message is no alert, so the map gives no report. An acknowledgment is an example. |
| `fatal` | The map cannot make a report of the message. |

## What the package does not do

The package does not check the XML signature of a message. The transport of a source is the only proof of its sender. A caller that needs more proof checks the bytes of the alert before it calls `readCap`.

## The profile of an authority

A `CapProfile` gives the names of the event codes, the geocodes and the parameters of one authority. `NWS_PROFILE` is the profile of the US warning system. With no profile, the map reads only the facts that CAP gives.

## The notice of the event terms

The kind of an event comes from the Event Terms List of OASIS. The file `NOTICE.md` of the repository has the notice of its owner.
