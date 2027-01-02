/** The checks of the numbers that a source gives. A bad number is a fault of the code, so it throws before the first request. */

/** The longest time of one timer of Node.js, in milliseconds. A longer timer fires at once. */
export const MAX_TIMER_MS = 2_147_483_647;

/** This function gives a time for a timer, in whole milliseconds, rounded up. */
export function timerMs(name: string, value: number): number {
  if (!(value > 0 && value <= MAX_TIMER_MS)) throw new RangeError(`${name} is ${String(value)}, not a time from 0 to ${String(MAX_TIMER_MS)} ms`);
  return Math.ceil(value);
}

/** This function gives a count of 1 or more. */
export function countOf(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} is ${String(value)}, not a whole number of 1 or more`);
  return value;
}
