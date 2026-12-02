/**
 * The examination of a model answer. A model answer is an unknown value. This module gives a valid answer or an
 * error, and it does not throw. The ladder records a bad answer in its trace.
 */
import { knownKind } from "@mark1russell7/alerts";
import { err, ok, type Result } from "@mark1russell7/optional";
import { decodeFields, decodeNumber, decodeOptional, decodeText, type DecodeError } from "@mark1russell7/optional/read";

/** A valid model answer. */
export interface ModelAnswer {
  /** The kind code. It is in the core taxonomy and in the kinds of the prompt. */
  readonly kind: string;
  /** The place as free text. An answer with an empty place has no value. */
  readonly place?: string;
  /** The point of the place: longitude, then latitude. */
  readonly point?: readonly [lon: number, lat: number];
  /** The probability from 0 to 1. */
  readonly probability: number;
  /** The short reason. */
  readonly reason: string;
}

/** The error of a bad model answer. */
export type AnswerError =
  | { readonly code: "shape"; readonly decode: DecodeError }
  | { readonly code: "kind"; readonly kind: string }
  | { readonly code: "probability"; readonly value: number }
  | { readonly code: "point"; readonly lat: number; readonly lon: number };

// The place and the reason can be empty texts, so a text reader that refuses an empty text is not good for them.
const decodeAnyText = (value: unknown): Result<string, DecodeError> =>
  typeof value === "string" ? ok(value.trim()) : decodeText(value);

const decodePoint = decodeFields({ lat: decodeNumber, lon: decodeNumber });

const decodeAnswer = decodeFields({
  kind: decodeText,
  place: decodeOptional(decodeAnyText),
  point: decodeOptional(decodePoint),
  probability: decodeNumber,
  reason: decodeAnyText,
});

/**
 * This function examines a model answer. The kind must be in the core taxonomy and in `kinds`. The probability must be
 * from 0 to 1. The latitude must be from -90 to 90 and the longitude from -180 to 180.
 */
export function parseAnswer(answer: unknown, kinds: ReadonlySet<string>): Result<ModelAnswer, AnswerError> {
  const decoded = decodeAnswer(answer);
  if (decoded.tag === "err") return err({ code: "shape", decode: decoded.error });
  const { kind, place, point, probability, reason } = decoded.value;
  if (!kinds.has(kind) || !knownKind(kind)) return err({ code: "kind", kind });
  if (probability < 0 || probability > 1) return err({ code: "probability", value: probability });
  if (point !== undefined && (Math.abs(point.lat) > 90 || Math.abs(point.lon) > 180)) {
    return err({ code: "point", lat: point.lat, lon: point.lon });
  }
  return ok({
    kind,
    ...(place === undefined || place === "" ? {} : { place }),
    ...(point === undefined ? {} : { point: [point.lon, point.lat] as const }),
    probability,
    reason,
  });
}
