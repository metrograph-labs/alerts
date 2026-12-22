/**
 * The rule of a sharp move of a price, and the episode that a series of prices gives. An episode is the run of consecutive points that
 * pass the rule in one direction and that reach the newest point. Its first day does not change when a new point comes, so it is the key of the report.
 */

/** One price: the day, as YYYY-MM-DD, and the value. */
export type Point = readonly [day: string, value: number];

/** The rule of a sharp move. */
export interface MoveRule {
  /** The count of points between the two values that the rule compares. */
  readonly back: number;
  /** The smallest change that is sharp, as a part of the earlier value: 0.03 is 3%. Two times this change is strong. */
  readonly change: number;
  /** The direction of a sharp move. */
  readonly moves: "rise" | "both";
  /** A value at `sharp` or above is a sharp move with no change. A value at `strong` or above is strong. */
  readonly level?: { readonly sharp: number; readonly strong: number };
}

/** The run of points that pass the rule. */
export interface Episode {
  /** The first day of the run. */
  readonly first: string;
  /** The change of the newest point, as a part of the earlier value. */
  readonly change: number;
  /** True when one point of the run is strong. A run that was strong one time stays strong. */
  readonly strong: boolean;
}

/** The result of the rule: no move, a move with no start in the history, or an episode. */
export type EpisodeRead = "none" | "no-start" | Episode;

/** The pass of one point: its direction, and `strong` for a strong pass. */
interface Pass {
  readonly rise: boolean;
  readonly strong: boolean;
}

/** This function gives the change of a point from the point `back` places before it. An earlier value that is not above 0 gives `undefined`. */
export function changeAt(points: readonly Point[], index: number, back: number): number | undefined {
  const [value, before] = [points[index]?.[1], points[index - back]?.[1]];
  return value === undefined || before === undefined || before <= 0 ? undefined : value / before - 1;
}

/** This function gives the pass of one point, or `undefined` for a point that does not pass. */
function passAt(points: readonly Point[], index: number, rule: MoveRule): Pass | undefined {
  const value = points[index]?.[1];
  const change = changeAt(points, index, rule.back);
  if (value === undefined || change === undefined) return undefined;
  const high = rule.level !== undefined && value >= rule.level.sharp;
  const size = rule.moves === "rise" ? change : Math.abs(change);
  if (!high && size < rule.change) return undefined;
  return { rise: high || change > 0, strong: size >= 2 * rule.change || (rule.level !== undefined && value >= rule.level.strong) };
}

/** This function gives the episode at the newest point. The points are in the order of their days. */
export function episodeOf(points: readonly Point[], rule: MoveRule): EpisodeRead {
  const newest = points.length - 1;
  const last = passAt(points, newest, rule);
  const change = changeAt(points, newest, rule.back);
  if (last === undefined || change === undefined) return "none";
  let first = newest;
  let strong = last.strong;
  for (let index = newest - 1; index >= rule.back; index -= 1) {
    const pass = passAt(points, index, rule);
    if (pass?.rise !== last.rise) break;
    first = index;
    strong ||= pass.strong;
  }
  // No point before the first one can tell that the run starts there. The key would then change with each new point.
  if (first === rule.back) return "no-start";
  return { first: (points[first] as Point)[0], change, strong };
}
