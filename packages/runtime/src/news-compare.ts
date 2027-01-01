/**
 * This module makes the paid comparison of the news reader with the real language models. It compares the default ladder with
 * one model at low effort, on the labelled items. The comparison tells if the ladder is worth its cost.
 *
 * - The models need the federation rule of the copy (`news-ask.ts`). Thus the comparison operates only on a host with that rule.
 * - The cap is the most that the whole comparison costs. Each of the two readers gets one half of it.
 * - An item that a model did not read gives no verdict. Without this rule, a model that always fails scores a hit for each
 *   item with no event.
 * - The record has the code of each failure of a call. Thus a run with no verdict names its cause also with no export of the signals.
 * - The comparison has one span, one log record and one entry of the histogram of the calls. Each request to a model has its own span in it.
 *   No signal and no record holds a text of an item or an id of the rule.
 * - It is not a procedure on a listener, because each call costs money outside the monthly cap. Only the operator starts it, with the script.
 */
import type { Instant, SecretLookup } from "@mark1russell7/alerts";
import { compareDefaultLadder, LABELLED_ITEMS, type Ask, type LabelledItem, type ReaderScore } from "@mark1russell7/alerts-news-reader";
import { NEWS_KINDS } from "@mark1russell7/alerts-source-news";
import { err, ok, type Result } from "@mark1russell7/optional";
import type { FetchFunction } from "@procedures/llm";
import { askFailure, NEWS_MODEL_KEYS, newsModelAsk, newsModelRule, tracedAsk } from "./news-ask.ts";
import { asyncProcedureSignals, type CallSignals, type SignalSources } from "./procedure-signals.ts";

/** The name of the comparison in its signals. */
export const NEWS_COMPARE_KEY = "alerts.news.compare";

/** The attribute of the span, the log record and the histogram with the verdict, or `refused` when no request went to a model. */
export const NEWS_COMPARE_OUTCOME_ATTRIBUTE = "alerts.news.compare.outcome";

/** The attribute of the span and the log record with the cost of the two readers, in US dollars. */
export const NEWS_COMPARE_COST_ATTRIBUTE = "alerts.news.compare.cost";

/** The format of the record of a comparison. */
export const NEWS_COMPARE_FORMAT = "news-compare/1";

/**
 * The verdict of a comparison:
 *
 * - `worth`: the ladder costs less, and the Wilson intervals of the two hit rates overlap or the ladder has the higher rate.
 * - `not-worth`: the ladder does not cost less, or its interval is below the interval of the one model.
 * - `unread`: a model did not read one item or more. The scores and `failures` have the causes.
 */
export type NewsCompareVerdict = "worth" | "not-worth" | "unread";

/** The record of one comparison. */
export interface NewsComparison {
  readonly format: typeof NEWS_COMPARE_FORMAT;
  /** The time of the start, in ISO 8601. */
  readonly at: string;
  /** The most that the comparison can cost, in US dollars. */
  readonly cap: number;
  readonly verdict: NewsCompareVerdict;
  readonly ladder: ReaderScore;
  /** The score of the one model at low effort. */
  readonly base: ReaderScore;
  /** The count of the failed calls for each code of `askFailure`. */
  readonly failures: Readonly<Record<string, number>>;
}

/** The options of `compareNewsModels`. */
export interface NewsCompareOptions extends SignalSources {
  /** The keys of the copy. Only the ids of the federation rule are read. */
  readonly secret: SecretLookup;
  /** The fetch of the metadata server, of the token exchange and of the models. */
  readonly fetch: FetchFunction;
  readonly now: () => Instant;
  /** The most that the comparison can cost, in US dollars. */
  readonly cap: number;
  /** The items with their labels. The default is `LABELLED_ITEMS`. */
  readonly items?: readonly LabelledItem[];
}

/** This function gives the verdict of the two scores. */
export function newsCompareVerdict(ladder: ReaderScore, base: ReaderScore): NewsCompareVerdict {
  if (ladder.unread > 0 || base.unread > 0) return "unread";
  return ladder.cost < base.cost && ladder.high >= base.low ? "worth" : "not-worth";
}

/**
 * This function compares the two readers with the real models. A cap that is not above 0, or a copy with no federation rule,
 * gives a problem and sends no request.
 */
export function compareNewsModels(options: NewsCompareOptions): Promise<Result<NewsComparison, string>> {
  const { cap, fetch, items = LABELLED_ITEMS, meter, now, secret } = options;
  const refuse = (problem: string): readonly [Result<NewsComparison, string>, CallSignals] => [
    err(problem),
    { severity: "WARN", body: `The comparison of the news reader asked no model. ${problem}`, counted: { [NEWS_COMPARE_OUTCOME_ATTRIBUTE]: "refused" } },
  ];
  return asyncProcedureSignals(NEWS_COMPARE_KEY, "The comparison of the news reader failed.", options)(async (): Promise<readonly [Result<NewsComparison, string>, CallSignals]> => {
    if (!(Number.isFinite(cap) && cap > 0)) return refuse("The cap is not a finite number above 0.");
    const rule = newsModelRule(secret);
    if (rule.tag === "err") return refuse(rule.error.join(" "));
    if (rule.value === undefined) return refuse(`The copy has no value for ${NEWS_MODEL_KEYS.federationRuleId}.`);
    const started = now();
    const failures: Record<string, number> = {};
    const model = newsModelAsk(rule.value, { fetch, now });
    const counted: Ask = async (request, signal) => {
      try {
        return await model(request, signal);
      } catch (error) {
        const code = askFailure(error);
        failures[code] = (failures[code] ?? 0) + 1;
        throw error;
      }
    };
    const ask = tracedAsk(counted, meter === undefined ? {} : { meter });
    // The store counts the spend of a calendar month. With one time for all the reads, the end of a month in the run gives no second cap.
    const [ladder, base] = await compareDefaultLadder({ ask, items, cap: cap / 2, now: () => started, kinds: NEWS_KINDS });
    if (ladder === undefined || base === undefined) throw new Error("The comparison has no score of a reader.");
    const verdict = newsCompareVerdict(ladder, base);
    return [
      ok({ format: NEWS_COMPARE_FORMAT, at: new Date(started).toISOString(), cap, verdict, ladder, base, failures }),
      {
        severity: verdict === "unread" ? "WARN" : "INFO",
        body: `The comparison of the news reader ended with the verdict ${verdict}.`,
        counted: { [NEWS_COMPARE_OUTCOME_ATTRIBUTE]: verdict },
        named: { [NEWS_COMPARE_COST_ATTRIBUTE]: ladder.cost + base.cost },
      },
    ];
  });
}

const VERDICTS: Readonly<Record<NewsCompareVerdict, string>> = {
  worth: "The ladder is worth its cost: it costs less, and its hit rate is not clearly lower.",
  "not-worth": "The ladder is not worth its cost.",
  unread: "There is no verdict: a model did not read each item.",
};

/** This function gives the lines of a comparison for a person. */
export function newsComparisonLines(comparison: NewsComparison): readonly string[] {
  const percent = (rate: number): string => (100 * rate).toFixed(1);
  const line = (score: ReaderScore): string =>
    `${score.name}: ${String(score.hits)} of ${String(score.n)} right, ${percent(score.rate)} percent (${percent(score.low)} to ${percent(score.high)}), ${score.cost.toFixed(4)} USD, ${String(score.unread)} not read.`;
  const causes = [comparison.ladder, comparison.base].flatMap((score) => Object.entries(score.causes).map(([cause, count]) => `${score.name}, not read, ${cause}: ${String(count)}.`));
  const failures = Object.entries(comparison.failures).map(([code, count]) => `Failed calls, ${code}: ${String(count)}.`);
  return [line(comparison.ladder), line(comparison.base), ...causes, ...failures, VERDICTS[comparison.verdict]];
}
