# @mark1russell7/alerts-fetch

This package has the fetch parts that the sources of the alert system share. A source gives its paths and its parsers. The package sends each request through [`polite-crawler`](https://www.npmjs.com/package/polite-crawler).

Only this repository uses the package. It is not on npm.

## The entries

| Entry | What it has |
| --- | --- |
| `@mark1russell7/alerts-fetch` | The requester, the reader of a document, the map of failures, the measured limits and the `Accept` helpers. |
| `@mark1russell7/alerts-fetch/events` | The bounded read of a stream of server-sent events. |
| `@mark1russell7/alerts-fetch/testing` | The pace of a test. Its clock moves at once, so no test waits. |

## One full source

This source reads one document. A source with more work has the same parts. The test `src/readme.test.ts` runs this code.

```ts
import type { FetchOutcome, FetchSignal, SourceId } from "@mark1russell7/alerts";
import { createDocumentReader, createRequester, parsedOr, type RequestPace } from "@mark1russell7/alerts-fetch";
import type { Transport } from "polite-crawler/api";

const SOURCE = "river-levels" as SourceId;

interface RiverOptions {
  readonly pace: RequestPace;
  readonly transport: Transport;
  readonly userAgent: string;
}

function levelsOf(body: string): readonly unknown[] | undefined {
  try {
    const value: unknown = JSON.parse(body);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function createRiverFetch({ pace, transport, userAgent }: RiverOptions): (signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: SOURCE,
    pace,
    transport,
    baseUrl: "https://rivers.example",
    headers: { accept: "application/json", "user-agent": userAgent },
  });
  const reader = createDocumentReader<readonly unknown[]>(requester, { keep: "value" });
  return async (signal) => {
    const document = await reader.get({ path: "/levels.json", what: "the river levels", parse: ({ body }) => parsedOr(levelsOf(body)) }, signal);
    if (!document.ok) return document;
    const observations = document.value.map((level) => document.observation({ contentType: "application/json", body: JSON.stringify(level) }));
    return { ok: true, observations, complete: true };
  };
}
```

## The rules of a request

- The path is empty, or it starts with `/` or `?`. The requester does not send a different path.
- A request with no `body` is a GET. A request with a `body` is a POST.
- The requester gives each failure as data. It throws only when the signal of the caller aborts.
- A host that fails rests. During the rest, each request to it fails at once with the cause of the rest.
- Give each key in `secrets`. The requester removes it from each message and from the trace.
- A request with `optional: true` is one that the fetch can pass without. Its time does not change the measured limit.

## The signals

The pace can have an observer. It gets the end of each request in `onRequest`, and each fault of a caller function in `onFault`. A fault of the observer does not stop a request.

The function `hostRests` gives the hosts that rest, with the end and the cause of each rest. Give it the hosts of your direct requests as the last argument. The runtime serves them at `GET /hosts`.

## A test of a source

```ts
import { testPace } from "@mark1russell7/alerts-fetch/testing";

const { pace, now, move } = testPace(Date.parse("2026-11-15T00:00:00Z"));
```

Give `pace` to the source, and give a transport that returns fixed answers. Call `move` to let time pass.
