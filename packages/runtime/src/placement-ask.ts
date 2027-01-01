/**
 * The ask to the owner for the next copy, from the front of `placement-plan.ts`. A front names a provider, and only the owner
 * opens an account. This module gives one ask with the provider, the steps, the limit of cost of a month and the narrow key.
 *
 * It holds the ask when the front does not carry it. Each shared need, each site, the live copies together and each shared
 * part of the choice must have a measured input. Each price read must be good. The front must be new, and it must have a limit of
 * cost. The list `open` of the ask names what stays open. Examples are an assumed chance of the new host and a limit that the
 * provider does not hold. This module opens no account, and it calls no provider.
 */
import { readFile } from "node:fs/promises";
import { listOf } from "@mark1russell7/text/english";
import * as z from "zod";
import { ACCOUNT_FACTS, LIMIT_MARK, type AccountFacts, type AccountSource } from "./placement-accounts.ts";
import { FRONT_FORMAT } from "./placement-front.ts";

/** The most age of a front for an ask, in ms: 7 days. An older front has old prices and an old window of the measures. */
export const ASK_FRONT_AGE_MS: number = 7 * 86_400_000;

/** The causes that hold an ask. */
export const ASK_HOLDS: readonly ["no-front", "old-front", "no-copies", "no-base", "assumed-need", "no-joint", "assumed-joint", "no-limit", "failed-read", "no-measured-front", "no-choice", "assumed-part", "no-facts"] = [
  "no-front",
  "old-front",
  "no-copies",
  "no-base",
  "assumed-need",
  "no-joint",
  "assumed-joint",
  "no-limit",
  "failed-read",
  "no-measured-front",
  "no-choice",
  "assumed-part",
  "no-facts",
];

/** A cause that holds an ask. */
export type AskHoldCode = (typeof ASK_HOLDS)[number];

/** One cause that holds an ask, with its text. */
export interface AskHold {
  readonly code: AskHoldCode;
  readonly text: string;
}

/** The ask for one next copy. */
export interface PlacementAsk {
  readonly ok: true;
  /** The id and the name of the provider of the next copy. */
  readonly provider: string;
  readonly name: string;
  readonly region: string;
  /** The country of the region, when an offer tells it. */
  readonly country: string | null;
  /** The id of the offer of the next copy. */
  readonly offer: string;
  /** The expected cost of a month in USD, and the limit of a month. */
  readonly cost: number;
  readonly limit: { readonly usdMonth: number; readonly hard: boolean; readonly text: string };
  /** The chance that some copy works: with the live copies only, and with the next copy. */
  readonly chance: { readonly now: number; readonly next: number };
  /** The steps of the owner, in sequence. */
  readonly steps: readonly string[];
  readonly key: AccountFacts["key"];
  /** What the ask does not settle, one sentence for each point. The owner reads them before the answer. */
  readonly open: readonly string[];
  readonly sources: readonly AccountSource[];
  /** The time of the front. */
  readonly at: string;
}

/** The answer: the ask, or each cause that holds it. */
export type AskAnswer = PlacementAsk | { readonly ok: false; readonly holds: readonly AskHold[] };

/** One choice of a level of the front, by the id of each slot. */
export interface FrontChoice {
  /** The key of the copy in each slot, or `null` for an empty slot. */
  readonly choice: Readonly<Record<string, string | null>>;
  /** The id of the offer of each slot. */
  readonly sources: Readonly<Record<string, string>>;
  /** The shared parts of the choice with an assumed input. */
  readonly assumedInputs: readonly string[];
}

/** The fields of a front file that the ask reads. `placement-plan.ts` checks its front against this type. */
export interface FrontFields {
  readonly format: typeof FRONT_FORMAT;
  readonly at: string;
  readonly inputs: {
    readonly fixed: readonly { readonly kind: "site" | "cloud"; readonly provider?: string | undefined; readonly region?: string | undefined; readonly country?: string | undefined }[];
    readonly base: { readonly assumed: readonly string[]; readonly layered: readonly string[]; readonly missing: readonly string[] } | null;
    readonly chances: { readonly joint?: { readonly works: readonly FrontInput[]; readonly anyWorks: FrontInput } | undefined };
    readonly costLimit: number | null;
    /** The spend entry that gives the limit of cost, or `null`. */
    readonly spend: string | null;
  };
  /** Each price read, with its problems. */
  readonly reads: readonly { readonly source: string; readonly problems: readonly string[] }[];
  /** Each provider with no measured input. */
  readonly gaps: readonly { readonly provider: string }[];
  readonly host: FrontInput["kind"];
  /** The country of each provider and region. A front of an older plan has none. */
  readonly countries?: Readonly<Record<string, string>> | undefined;
  readonly measured: { readonly levels: readonly { readonly cost: number; readonly chance: number; readonly choices: readonly FrontChoice[] }[] } | null;
}

/** The kind of one chance input of a front. */
export interface FrontInput {
  readonly kind: "measured" | "assumed";
}

const inputSchema = z.object({ kind: z.enum(["measured", "assumed"]) });
const names = z.array(z.string());
const choiceSchema = z.object({ choice: z.record(z.string(), z.string().nullable()), sources: z.record(z.string(), z.string()), assumedInputs: names });
const frontSchema: z.ZodType<FrontFields> = z.object({
  format: z.literal(FRONT_FORMAT),
  at: z.iso.datetime(),
  inputs: z.object({
    fixed: z.array(z.object({ kind: z.enum(["site", "cloud"]), provider: z.string().optional(), region: z.string().optional(), country: z.string().optional() })),
    base: z.object({ assumed: names, layered: names, missing: names }).nullable(),
    chances: z.object({ joint: z.object({ works: z.array(inputSchema), anyWorks: inputSchema }).optional() }),
    costLimit: z.number().positive().nullable(),
    spend: z.string().nullable(),
  }),
  reads: z.array(z.object({ source: z.string(), problems: names })),
  gaps: z.array(z.object({ provider: z.string() })),
  host: z.enum(["measured", "assumed"]),
  countries: z.record(z.string(), z.string()).optional(),
  measured: z.object({ levels: z.array(z.object({ cost: z.number(), chance: z.number(), choices: z.array(choiceSchema) })) }).nullable(),
});

/** One choice of the front with one new copy. */
interface NextCopy {
  readonly key: string;
  readonly cost: number;
  readonly chance: number;
  readonly offer: string;
  readonly assumed: readonly string[];
}

// The country of each live copy, from the command or from the offers of its region. It is undefined when neither tells it.
function liveCountries(front: FrontFields): ReadonlySet<string | undefined> {
  return new Set(front.inputs.fixed.map((copy) => copy.country ?? front.countries?.[`${copy.provider ?? ""}/${copy.region ?? ""}`]));
}

// The slots and the keys of the new copies of one choice. A live copy has a slot `live-<n>`, and an empty slot has the value null.
function newCopies(choice: Readonly<Record<string, string | null>>): readonly (readonly [slot: string, key: string])[] {
  return Object.entries(choice).flatMap(([slot, key]) => (key === null || slot.startsWith("live-") ? [] : [[slot, key] as const]));
}

function providerOf(key: string): string {
  return key.slice(0, key.indexOf("/"));
}

// The chance with no new copy, and the cheapest next copy that adds to it at a provider of no live copy. In one level, a country
// of no live copy comes first: the costs and the chances are equal there. This needs the country of each live copy.
function nextCopyOf(front: FrontFields, levels: NonNullable<FrontFields["measured"]>["levels"]): { readonly now: number; readonly next: NextCopy } | undefined {
  const now = levels.find((level) => level.choices.some((item) => newCopies(item.choice).length === 0))?.chance;
  if (now === undefined) return undefined;
  const places = front.countries ?? {};
  const providers = new Set(front.inputs.fixed.map((copy) => copy.provider));
  const countries = liveCountries(front);
  const abroad = (key: string): boolean => places[key] !== undefined && !countries.has(undefined) && !countries.has(places[key]);
  for (const level of [...levels].sort((a, b) => a.cost - b.cost)) {
    if (!(level.chance > now)) continue;
    const found = level.choices.flatMap((item): readonly NextCopy[] => {
      const [copy, ...more] = newCopies(item.choice);
      if (copy === undefined || more.length > 0) return [];
      const [slot, key] = copy;
      return providers.has(providerOf(key)) ? [] : [{ key, cost: level.cost, chance: level.chance, offer: item.sources[slot] ?? key, assumed: item.assumedInputs }];
    });
    const next = found.find((item) => abroad(item.key)) ?? found[0];
    if (next !== undefined) return { now, next };
  }
  return undefined;
}

/**
 * This function gives the ask for the next copy from the JSON value of a front file, or each cause that holds it. The next
 * copy comes from the front of measured inputs. It is the cheapest single copy that adds to the chance, and its provider has no
 * live copy. Between equal choices, a country of no live copy comes first. `now` is the time of the ask in ms.
 */
export function placementAsk(value: unknown, now: number, accounts: readonly AccountFacts[] = ACCOUNT_FACTS): AskAnswer {
  const parsed = frontSchema.safeParse(value);
  if (!parsed.success) return { ok: false, holds: [{ code: "no-front", text: `The private folder has no good front of the format ${FRONT_FORMAT}. Run \`placement-plan.ts\`.` }] };
  const front = parsed.data;
  const { base, chances, costLimit, fixed, spend } = front.inputs;
  const holds: AskHold[] = [];
  const hold = (code: AskHoldCode, text: string): void => {
    holds.push({ code, text });
  };
  // A time after the clock is a fault too: its age is not known.
  const age = now - Date.parse(front.at);
  if (age < 0 || age > ASK_FRONT_AGE_MS) hold("old-front", `The front is of ${front.at}. An ask needs a front of the last 7 days.`);
  if (fixed.length === 0) hold("no-copies", "The front has no live copy. Name the live copies with `--fixed`.");
  if (base === null) hold("no-base", "The front leaves out the needs that all copies share. Name them with `--base`.");
  else {
    const open = [...base.assumed, ...base.layered, ...base.missing];
    if (open.length > 0) hold("assumed-need", `These shared needs have no measured input: ${listOf(open)}.`);
  }
  const { joint } = chances;
  if (joint === undefined) hold("no-joint", "The front counts the live copies as independent. Give their joint measure with `--joint`.");
  else if ([...joint.works, joint.anyWorks].some((input) => input.kind !== "measured")) hold("assumed-joint", "The joint measure of the live copies has an assumed input.");
  if (costLimit === null) hold("no-limit", "The front has no limit of cost of a month. Give it with `--cost-limit`.");
  const failed = front.reads.filter((read) => read.problems.length > 0).map((read) => read.source);
  if (failed.length > 0) hold("failed-read", `These price reads failed: ${listOf(failed)}. A cheaper copy can be there. Run \`placement-plan.ts\` again.`);
  if (front.measured === null) {
    hold("no-measured-front", "No candidate has measured inputs only. The inputs of `--assume-country` and `--assume-metro` are always assumed: leave them out for an ask.");
    return { ok: false, holds };
  }
  const found = nextCopyOf(front, front.measured.levels);
  if (found === undefined) {
    const within = costLimit === null ? "" : ` and a cost of ${String(costLimit)} USD a month or less`;
    hold("no-choice", `No single new copy at a provider of no live copy adds to the chance with measured inputs${within}.`);
    return { ok: false, holds };
  }
  const { next } = found;
  if (next.assumed.length > 0) hold("assumed-part", `These shared parts of the choice have an assumed input: ${listOf(next.assumed)}.`);
  const provider = providerOf(next.key);
  // The cap of a channel provider is for its messages. It is not a limit for a host.
  if (costLimit !== null && spend !== null && spend !== provider) hold("no-limit", `The limit of cost is the spend entry of ${spend}, and the next copy is at ${provider}. Give the limit with \`--cost-limit\`.`);
  const facts = accounts.find((item) => item.provider === provider);
  if (facts === undefined) hold("no-facts", `The steps, the limit and the key of the provider ${provider} are not known.`);
  if (holds.length > 0 || facts === undefined || costLimit === null) return { ok: false, holds };
  const gaps = [...new Set(front.gaps.map((gap) => gap.provider))];
  const open = [
    ...(front.host === "assumed" ? ["The chance of the new host is assumed."] : []),
    ...(facts.limit.hard ? [] : [`${facts.name} does not stop the cost at the limit.`]),
    ...(gaps.length === 0 ? [] : [`These providers have no measured chance, and the ask does not compare them: ${listOf(gaps)}.`]),
    ...(liveCountries(front).has(undefined) ? ["The country of a live copy is not known. The ask does not compare the countries."] : []),
  ];
  return {
    ok: true,
    provider,
    name: facts.name,
    region: next.key.slice(provider.length + 1),
    country: front.countries?.[next.key] ?? null,
    offer: next.offer,
    cost: next.cost,
    limit: { usdMonth: costLimit, hard: facts.limit.hard, text: facts.limit.text },
    chance: { now: found.now, next: next.chance },
    steps: facts.steps.map((step) => step.replaceAll(LIMIT_MARK, String(costLimit))),
    key: facts.key,
    open,
    sources: facts.sources,
    at: front.at,
  };
}

/**
 * This function reads a front file and gives the ask or its holds. A missing file and a file that is not JSON hold the ask. The
 * promise rejects for another fault of the read.
 */
export async function readPlacementAsk(path: string, now: number): Promise<AskAnswer> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return placementAsk(value, now);
}

/** This function gives the lines of an answer for a person: the full ask, or each cause that holds it. */
export function askLines(answer: AskAnswer): readonly string[] {
  if (!answer.ok) return ["No ask to the owner is ready:", ...answer.holds.map((hold) => `- ${hold.text}`)];
  return [
    `Open an account at ${answer.name} for the next copy, in ${answer.region}${answer.country === null ? "" : ` (${answer.country})`}?`,
    `The cost is ${answer.cost.toFixed(2)} USD a month. The chance that some copy works goes from ${answer.chance.now.toFixed(6)} to ${answer.chance.next.toFixed(6)}.`,
    ...answer.steps.map((step, index) => `${String(index + 1)}. ${step}`),
    `The limit is ${String(answer.limit.usdMonth)} USD a month. ${answer.limit.text}`,
    `${answer.key.narrow ? "The key has only these rights" : "The provider has no narrower key than this one"}: ${answer.key.rights.join(", ")}.`,
    ...answer.open.map((point) => `Open: ${point}`),
    "No account and no cost exists before the answer of the owner.",
  ];
}
