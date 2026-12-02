/**
 * The read of the joint down time in a fixed window, with spans that do not count (AL-148).
 *
 * The watch of `joint.ts` reads the 7 days before each read. A measure of a change reads a fixed window after the change,
 * and cuts out the spans of each later deploy. This module gives that read.
 *
 * - The counted time is the window [`from`, `to`) less the spans of `exclude`. A down span counts only in the counted time.
 * - The down spans of each check have the rules of `jointDownTime`: a span starts at its down flip less the lag.
 * - The shared check gives the joint down share. The checks of the copies give their own down shares.
 * - Copies that fail with no shared cause have a joint down share equal to the product of their down shares. The excess
 *   is the joint down share less that product. An excess above 0 tells of a shared cause.
 * - The interval of each share comes from a bootstrap of blocks of the counted time (one day by default). A block keeps the
 *   spans of one day together, because the down hours of one day are not independent.
 */
import type { Duration, Instant } from "@mark1russell7/alerts";
import { intersectRanges, normalizeRanges, rangeLength, subtractRanges, type IntegerRange, type RangeSet } from "@mark1russell7/collections";
import { bootstrap, type Interval } from "@mark1russell7/rigor-statistics";
import { downSpanList, type Flip } from "./joint.ts";

const DAY = 24 * 60 * 60_000;

/** The flips of one check, with its name, its state at the read and its lag (the period plus the grace). */
export interface CheckFlips {
  readonly name: string;
  readonly flips: readonly Flip[];
  readonly status: string;
  readonly lag: Duration;
}

/** A fixed window of a read, with the spans that do not count. */
export interface FixedWindow {
  readonly from: Instant;
  readonly to: Instant;
  /** The spans that do not count, for example the deploy spans of a copy. Their order and overlaps do not matter. */
  readonly exclude?: readonly IntegerRange[];
  /** The size of a block of the bootstrap. The default is one day. */
  readonly block?: Duration;
}

/** The down time of one check in the counted time. */
export interface CheckShare {
  readonly name: string;
  readonly down: Duration;
  /** The count of the down spans in the counted time. Two spans that touch count as one. */
  readonly spans: number;
  /** The share of the counted time with the check down, from 0 to 1. */
  readonly downShare: number;
}

/** One block of the counted time: its start, its counted time and the down time of each check in it. */
export interface WindowBlock {
  readonly start: Instant;
  readonly counted: Duration;
  /** The down time of the shared check. */
  readonly joint: Duration;
  /** The down time of each copy, in the order of the copies. */
  readonly copies: readonly Duration[];
}

/** The read of a fixed window. */
export interface JointWindowRead {
  readonly from: Instant;
  readonly to: Instant;
  /** The counted time: the window less the excluded spans. */
  readonly counted: Duration;
  readonly joint: CheckShare & { readonly interval: Interval };
  readonly copies: readonly CheckShare[];
  /** The product of the down shares of the copies, with its interval. With no copy, there is no product. */
  readonly product?: Interval;
  /** The joint down share less the product. A low end above 0 tells of a shared cause. */
  readonly excess?: Interval;
  readonly blocks: readonly WindowBlock[];
}

/** The options of the bootstrap of `jointWindowRead`. */
export interface WindowReadOptions {
  readonly runs?: number;
  readonly level?: number;
  readonly seed?: number | string;
}

/** This function gives the counted time of a window: [`from`, `to`) less the excluded spans. */
export function countedTime(window: FixedWindow): RangeSet {
  if (!Number.isSafeInteger(window.from) || !Number.isSafeInteger(window.to) || window.from >= window.to) {
    throw new RangeError("The window needs two whole times in milliseconds with from before to.");
  }
  return subtractRanges([{ start: window.from, end: window.to }], window.exclude ?? []);
}

/** This function gives the down spans of one check in the counted time of the window. */
export function countedDown(check: CheckFlips, window: FixedWindow): RangeSet {
  // The state of the check at the read tells the state in the window only for a check with no flip. A check with flips
  // only after the window is newer than the window, thus it was not down.
  const status = check.flips.length === 0 ? check.status : "up";
  const spans = downSpanList({ flips: check.flips, status, lag: check.lag, at: window.to, window: window.to - window.from });
  return intersectRanges(normalizeRanges(spans), countedTime(window));
}

/** This function gives the blocks of the window, from `from`. A block with no counted time is not in the list. */
function blocksOf(window: FixedWindow, counted: RangeSet, joint: RangeSet, copies: readonly RangeSet[]): WindowBlock[] {
  const size = window.block ?? DAY;
  if (!Number.isSafeInteger(size) || size < 1) throw new RangeError("The block of the bootstrap needs a whole count of milliseconds above 0.");
  const blocks: WindowBlock[] = [];
  for (let start = window.from; start < window.to; start += size) {
    const cell = [{ start, end: Math.min(window.to, start + size) }];
    const time = rangeLength(intersectRanges(counted, cell));
    if (time === 0) continue;
    const down = (set: RangeSet): Duration => rangeLength(intersectRanges(set, cell));
    blocks.push({ start, counted: time, joint: down(joint), copies: copies.map(down) });
  }
  return blocks;
}

const share = (blocks: readonly WindowBlock[], down: (block: WindowBlock) => Duration): number => {
  const counted = blocks.reduce((total, block) => total + block.counted, 0);
  return counted === 0 ? Number.NaN : blocks.reduce((total, block) => total + down(block), 0) / counted;
};

const productOf = (blocks: readonly WindowBlock[], copies: number): number => {
  let product = 1;
  for (let index = 0; index < copies; index += 1) product *= share(blocks, (block) => block.copies[index]!);
  return product;
};

/**
 * This function gives the read of a fixed window. The read has the joint down share, the down share of each copy, the
 * product of the copy shares and the excess. Each has a bootstrap interval over the blocks of the counted time.
 */
export function jointWindowRead(joint: CheckFlips, copies: readonly CheckFlips[], window: FixedWindow, options: WindowReadOptions = {}): JointWindowRead {
  const counted = countedTime(window);
  const time = rangeLength(counted);
  if (time === 0) throw new RangeError("The excluded spans cover the whole window: no time counts.");
  const jointDown = countedDown(joint, window);
  const copyDown = copies.map((copy) => countedDown(copy, window));
  const blocks = blocksOf(window, counted, jointDown, copyDown);
  const shareOf = (name: string, set: RangeSet): CheckShare => ({ name, down: rangeLength(set), spans: set.length, downShare: rangeLength(set) / time });
  const boot = { runs: options.runs ?? 10_000, level: options.level ?? 0.95, seed: options.seed ?? "AL-148" };
  const jointShare = (sample: readonly WindowBlock[]): number => share(sample, (block) => block.joint);
  const product = copies.length === 0 ? undefined : bootstrap(blocks, (sample) => productOf(sample, copies.length), boot);
  const excess = copies.length === 0 ? undefined : bootstrap(blocks, (sample) => jointShare(sample) - productOf(sample, copies.length), boot);
  return {
    from: window.from,
    to: window.to,
    counted: time,
    joint: { ...shareOf(joint.name, jointDown), interval: bootstrap(blocks, jointShare, boot) },
    copies: copies.map((copy, index) => shareOf(copy.name, copyDown[index]!)),
    ...(product === undefined ? {} : { product }),
    ...(excess === undefined ? {} : { excess }),
    blocks,
  };
}
