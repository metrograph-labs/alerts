import { truncate } from "@mark1russell7/text/length";

/** The longest part of a text of the sender in a problem, in characters. */
export const QUOTED_LENGTH = 200;

/**
 * This function quotes a value of a message in a problem. The sender writes the value, so a long one is cut, and the quote then tells
 * its full length. Each problem of the package uses this function.
 */
export function quoted(value: unknown): string {
  const text = JSON.stringify(value) ?? String(value);
  return text.length <= QUOTED_LENGTH ? text : `${truncate(text, QUOTED_LENGTH)} (${String(text.length)} characters)`;
}
