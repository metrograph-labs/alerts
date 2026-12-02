/**
 * The shape of the software of a stack and of a match of an advisory, with no function.
 *
 * This module is a leaf: it imports nothing. `software.ts` has the match, and it re-exports these types.
 * Thus the contracts name the software with no import cycle (AL-265).
 */

/** One model number of a vendor: the hardware of a part, as its advisories name it. */
export interface ModelNumber {
  /** The name of the vendor, as the advisories give it. The match ignores its case. */
  readonly vendor: string;
  /** The model number, for example `6ES7212-1AE40-0XB0`. The match keeps its case. */
  readonly number: string;
}

/** One installed package of a part: its purl with no version, in the canonical form, and its version. */
export interface InstalledPackage {
  /** The purl of the package with no version, qualifiers or subpath, for example `pkg:npm/lodash`. */
  readonly purl: string;
  readonly version: string;
  /** The CPE name of the package, for a product of a vendor that its advisories name by CPE. The match uses its product. */
  readonly cpe?: string;
  /** The model number of the hardware, for a device that its advisories name by model number. */
  readonly model?: ModelNumber;
}

/** The software of one part of a stack. */
export interface SoftwarePart {
  /** The id of the part in the stack, for example `web-1`. */
  readonly part: string;
  readonly label?: string;
  readonly packages: readonly InstalledPackage[];
}

/** The software of a stack: the installed packages of each part. The private configuration gives it. */
export interface SoftwareStack {
  readonly parts: readonly SoftwarePart[];
}

/**
 * The verdict of a match. `affected`: a range holds the installed version. `unknown`: no range gives a decision, because
 * the advisory gives no range or the order of a version is not known.
 */
export type MatchVerdict = "affected" | "unknown";

/** One match of an advisory: a part with an installed package that the advisory names. */
export interface SoftwareMatch {
  readonly part: string;
  readonly label?: string;
  /** The purl of the package with no version. */
  readonly purl: string;
  /** The installed version. */
  readonly installed: string;
  readonly verdict: MatchVerdict;
  /** The first fixed version above the installed version, when a range gives it. */
  readonly fixed?: string;
}
