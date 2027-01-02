/**
 * The scripted Twilio API of the fault cases. It has one account, the routes for the calls of a phone, and a ledger of
 * the calls that it accepted. The keys and the numbers are test values. The country code +999 has no country.
 */
import type { ChannelId, EscalationPolicy, Recipient } from "@mark1russell7/alerts";
import { CHANNEL_ID as TWILIO, type TwilioCallChannelOptions, type TwilioFetch } from "@mark1russell7/alerts-channel-twilio";
import type { ScriptedRequest, ScriptedRoute } from "@mark1russell7/rigor-testkit/http";

/** The account, the number of the system and the number of the person. */
export const TWILIO_FAKE: Pick<TwilioCallChannelOptions, "credentials" | "from"> & { readonly to: string } = {
  credentials: { accountSid: `AC${"0".repeat(32)}`, keySid: `SK${"1".repeat(32)}`, secret: "s".repeat(32) },
  from: "+99900000001",
  to: "+99900000002",
};

/** The origin of the Twilio API. The fetch of a case puts the address of its proxy in its place. */
const TWILIO_ORIGIN = "https://api.twilio.com";

/** The path of the calls of the account. */
const CALLS = `/2010-04-01/Accounts/${TWILIO_FAKE.credentials.accountSid}/Calls`;

/** The field of a request with the run id of its sender. The real API does not have it. The ledger reads it. */
export const TWILIO_RUN_FIELD = "x-case-run";

/** This function gives the SID of call `index` of the scripted API. */
export const twilioCallSid = (index: number): string => `CA${String(index).padStart(32, "0")}`;

/** This function gives a fetch that sends each request of the Twilio API to `base`, with the run id of its sender. */
export function twilioFetchTo(base: string, run: string): TwilioFetch {
  return (url, init) => {
    if (!url.startsWith(`${TWILIO_ORIGIN}/`)) throw new Error("The request is not a request of the Twilio API.");
    return fetch(`${base}${url.slice(TWILIO_ORIGIN.length)}`, { ...init, headers: { ...init.headers, [TWILIO_RUN_FIELD]: run } });
  };
}

/**
 * This function gives the routes of the scripted API. It accepts `calls` calls. Two reads of a call give the state
 * `in-progress`, and each later read gives `completed`. An end request completes the call.
 */
export function twilioApi(calls: number): ScriptedRoute[] {
  const json = (status: number, body: object) => ({ status, fields: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const sids = Array.from({ length: calls }, (_, index) => twilioCallSid(index));
  return [
    { method: "POST", path: `${CALLS}.json`, replies: sids.map((sid) => json(201, { sid, status: "queued" })) },
    ...sids.flatMap((sid): ScriptedRoute[] => {
      const live = json(200, { sid, status: "in-progress", answered_by: "human" });
      const over = json(200, { sid, status: "completed", answered_by: "human" });
      return [
        { method: "GET", path: `${CALLS}/${sid}.json`, replies: [live, live, over] },
        { method: "POST", path: `${CALLS}/${sid}.json`, replies: [over] },
      ];
    }),
  ];
}

/** One call that the scripted API accepted. */
export interface TwilioCallRecord {
  readonly sid: string;
  /** The run id of the sender. */
  readonly run: string;
  /** The number of the phone. */
  readonly to: string;
  /** The position of the request in the requests of the API. */
  readonly at: number;
  /** The position of the first end request of the call, or no value. */
  readonly endedAt?: number;
}

/** This function gives the calls that the scripted API accepted, in their order. */
export function twilioLedgerOf(requests: readonly ScriptedRequest[]): TwilioCallRecord[] {
  const ends = new Map<string, number>();
  const calls: { sid: string; run: string; to: string; at: number }[] = [];
  requests.forEach((request, at) => {
    if (request.method !== "POST") return;
    if (request.target === `${CALLS}.json`) {
      if (request.reply < 0) return;
      calls.push({ sid: twilioCallSid(request.reply), run: request.fields[TWILIO_RUN_FIELD] ?? "", to: new URLSearchParams(request.body).get("To") ?? "", at });
      return;
    }
    const sid = /\/Calls\/(CA[0-9]{32})\.json$/u.exec(request.target)?.[1];
    if (sid !== undefined && !ends.has(sid)) ends.set(sid, at);
  });
  return calls.map((call) => {
    const endedAt = ends.get(call.sid);
    return { ...call, ...(endedAt === undefined ? {} : { endedAt }) };
  });
}

/** This function gives the person of a fixture with one step for `life-safety`: a phone call at once. */
export function twilioRecipientOf(recipient: Recipient): Recipient {
  const policies = recipient.policies.map((policy): EscalationPolicy => ({ ...policy, steps: [{ channel: TWILIO as ChannelId, at: 0 }] }));
  return { ...recipient, policies, addresses: { [TWILIO]: { to: TWILIO_FAKE.to } } };
}
