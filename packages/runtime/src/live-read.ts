/**
 * The read of the live chances (`live-chances/1`, item M3-risk-now of the prep roadmap). The script `live-read.ts` gives
 * the open incidents of a copy of the log, and this module gives the watched places of the private configuration. Then
 * `liveChancesFile` of the core gives the file. A query of the risk in a window reads it.
 *
 * The places come from the JSON of `config.json` and of its parts, with no secret. The read checks the schema of each
 * text and merges the parts as the start does (`mergeParts`). A problem quotes no value of the configuration.
 */

import { alertConfigSchema, checkWith, configPartSchema, localPlaces, mergeParts, type LinkPolicy, type NamedPart, type PartText, type WatchedPlace } from "@mark1russell7/alerts";
import { err, tryCatch, type Result } from "@mark1russell7/optional";

/** The parts of the private configuration that the read of the live chances uses. */
export interface LiveConfig {
  /** The watched places: `localPlaces` of the configuration. */
  readonly places: readonly WatchedPlace[];
  /** The policy of the link rule of the merge, or `undefined` for the default policy. */
  readonly link: LinkPolicy | undefined;
}

/**
 * This function gives the watched places and the link policy of the private configuration. The places are `localPlaces`
 * of the merge of the configuration and its parts. It reads no secret.
 *
 * @param config - The JSON text of `config.json`
 * @param parts - The JSON texts of the parts, with the name of each part
 */
export function configPlaces(config: string, parts: readonly PartText[] = []): Result<LiveConfig, readonly string[]> {
  const problems: string[] = [];
  const root = tryCatch((): unknown => JSON.parse(config), () => ["The configuration is not valid JSON."]);
  const checked = root.tag === "err" ? root : checkWith(alertConfigSchema, root.value);
  if (checked.tag === "err") problems.push(...checked.error);
  const named: NamedPart[] = [];
  for (const { name, text } of parts) {
    const json = tryCatch((): unknown => JSON.parse(text), () => ["It is not valid JSON."]);
    const part = json.tag === "err" ? json : checkWith(configPartSchema, json.value);
    if (part.tag === "err") problems.push(...part.error.map((problem) => `The part ${name}: ${problem}`));
    else named.push({ name, part: part.value });
  }
  if (checked.tag === "err" || problems.length > 0) return err(problems);
  const merged = mergeParts(checked.value, named);
  return merged.tag === "err" ? merged : { tag: "ok", value: { places: localPlaces(merged.value), link: merged.value.link } };
}
