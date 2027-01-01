/**
 * This module finds a copy of the shared functions of the sources in the source of a package. The core has one home for
 * them: `createSource`, `guardMap`, `mapOfProvider`, `withValues` and `ageCanary`. Before that home, each source package had its own
 * copy, and a change of the guard was a change of each package.
 *
 * The scan reads the text with no comments. It finds the form of a function, not its name, thus a copy with another name
 * is also a copy. It does not parse the language: the test holds the forms that it finds and the forms that it lets go.
 */

/** The shared functions of the core that a source package does not define again. */
export type SharedSourceFunction = "createSource" | "guardMap" | "mapOfProvider" | "withValues" | "ageCanary";

/** A copy of a shared function in a file. */
export interface SourceCopy {
  /** The function of the core that has the work of the copy. */
  readonly of: SharedSourceFunction;
  /** The line of the copy, from 1. */
  readonly line: number;
}

const BLANK = (text: string): string => text.replace(/[^\n]/g, " ");

/** This function puts blanks in place of each comment. The strings stay, and each line keeps its number. */
export function withoutComments(text: string): string {
  return text.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\*[\s\S]*?\*\/|(?<![:\\/])\/\/[^\n]*/g, (part) => (part.startsWith("/") ? BLANK(part) : part));
}

/** This function gives the text of the block that starts at the brace `{` at `open`, or `undefined` for a block with no end. */
function blockAt(text: string, open: number): string | undefined {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    if (text[at] === "{") depth += 1;
    else if (text[at] === "}" && (depth -= 1) === 0) return text.slice(open, at + 1);
  }
  return undefined;
}

/** A member `describe` of an object: `describe: () =>`, `describe() {` or the shorthand `describe,`. A call `.describe()` is not a member. */
const DESCRIBE_MEMBER = /(?<=[{,]\s*(?:async\s+)?)describe\s*(?::|\([^)]*\)\s*(?::[^{]+)?\{|[,}])/g;

/** An import or an export list is not an object. The scan blanks it, thus a name `describe` in it is not a member. */
const NAME_LIST = /\b(?:import|export)\s+(?:type\s+)?(?:\w+\s*,\s*)?\{[^}]*\}/g;

/** The block of a `try`, up to its brace. */
const TRY = /\btry\s*\{/g;

/** A map function that takes its provider first: `=> (observation) => map(provider, observation)`. */
const CURRIED_MAP = /=>\s*\(?\s*(\w+)(?:\s*:\s*Observation)?\s*\)?(?:\s*:\s*\w+)?\s*=>\s*(?:\{\s*return\s+)?\w+\(\s*\w+\s*,\s*\1\s*\)/g;

/** The filter of the parameters with no value: `.filter(([, values]) => values.length > 0)` on the entries of an object. */
const VALUES_FILTER = /\.filter\(\s*\(\s*\[\s*\w*\s*,\s*(\w+)\s*\]\s*\)\s*=>\s*\1\.length\s*(?:>\s*0|!==?\s*0|>=\s*1)\s*\)/g;

/** This function gives the position after the template text that starts at `open`, or `undefined` for a text with no end. */
function templateEnd(text: string, open: number): number | undefined {
  // The depth of the braces of each open part `${…}`. A template in a part adds its own parts.
  const parts: number[] = [];
  let quotes = 1;
  const inText = (): boolean => quotes > parts.length;
  for (let at = open + 1; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "\\") at += 1;
    else if (char === "`") {
      quotes += inText() ? -1 : 1;
      if (quotes === 0) return at + 1;
    } else if (inText()) {
      if (char === "$" && text[at + 1] === "{") {
        parts.push(0);
        at += 1;
      }
    } else if (char === "{") parts[parts.length - 1]! += 1;
    else if (char === "}") {
      if (parts.at(-1) === 0) parts.pop();
      else parts[parts.length - 1]! -= 1;
    }
  }
  return undefined;
}

/**
 * This function puts blanks in place of each template text. The parts of a template have braces, and the scan for an
 * object must not see them. It reads each character one time, and the lines keep their numbers.
 */
export function withoutTemplates(text: string): string {
  const pieces: string[] = [];
  let from = 0;
  for (let open = text.indexOf("`"); open !== -1; open = text.indexOf("`", from)) {
    const end = templateEnd(text, open);
    if (end === undefined) break;
    pieces.push(text.slice(from, open), BLANK(text.slice(open, end)));
    from = end;
  }
  return pieces.join("") + text.slice(from);
}

/** An object with no object in it. */
const FLAT_OBJECT = /\{[^{}]*\}/g;

/** The member `pass` and a member of an age check (`age` or `limit`) in one object: the result of a canary that a package makes by hand. */
const PASS_MEMBER = /[{,]\s*pass\s*[:,]/;
const AGE_MEMBER = /[{,]\s*(?:age|limit)\s*[:,}]/;

/** A member `pass` that compares an age with a limit, and a fetch time minus a time that the code compares at once. */
const PASS_COMPARE = /\bpass\s*:\s*[^,{}]*(?:<=?|>=?)/g;
const FETCH_COMPARE = /\bfetched\s*-\s*[\w.]+(?:\([^()]*\))?\s*\)?\s*(?:<=?|>=?)/g;

/** A time that the code compares with a fetch time minus a limit. The arrow of a function is no comparison. */
const COMPARE_FETCH = /(?<!=)(?:<=?|>=?)\s*\(?\s*[\w.]*\bfetched\s*-/g;

/** A name that gets a fetch time minus a time: an age. The name can have a type. */
const AGE_NAME = /\b(\w+)(?:\s*:\s*\w+)?\s*=\s*[\w.]*\bfetched\s*-/g;

/** A `try` that only reads the body as JSON has a problem of its own about the format of the body. It is not a guard of a map. */
const JSON_READ = /^\{\s*(?:(?:const|let)\s+)?(?:\w+(?:\s*:\s*[^=;]+)?\s*=\s*|return\s+)?JSON\.parse\([^()]*(?:\([^()]*\)[^()]*)*\)(?:\s+as\s+[^;]+)?;?\s*\}$/;

/** This function gives each copy of a shared function in the text of a source file, in the order of the lines. */
export function sourceCopies(source: string): readonly SourceCopy[] {
  const text = withoutComments(source);
  const copies: SourceCopy[] = [];
  const note = (of: SharedSourceFunction, at: number): void => void copies.push({ of, line: text.slice(0, at).split("\n").length });

  for (const match of text.replace(NAME_LIST, BLANK).matchAll(DESCRIBE_MEMBER)) note("createSource", match.index);
  for (const match of text.matchAll(CURRIED_MAP)) note("mapOfProvider", match.index);
  for (const match of text.matchAll(VALUES_FILTER)) note("withValues", match.index);
  const plain = withoutTemplates(text);
  for (const match of plain.matchAll(FLAT_OBJECT)) if (PASS_MEMBER.test(match[0]) && AGE_MEMBER.test(match[0])) note("ageCanary", match.index);
  for (const match of plain.matchAll(PASS_COMPARE)) note("ageCanary", match.index);
  // A fetch also compares an age, to leave out an old entry. Only a file with the result of a canary has the age rule: the
  // name of its type, or the member `pass` of a result with no named type.
  if (/\bCanaryResult\b/.test(plain) || PASS_MEMBER.test(plain)) {
    for (const form of [FETCH_COMPARE, COMPARE_FETCH]) for (const match of plain.matchAll(form)) note("ageCanary", match.index);
    for (const [, name] of plain.matchAll(AGE_NAME)) for (const match of plain.matchAll(new RegExp(`\\b${name}\\s*(?:<=?|>=?)|(?:<=?|>=?)\\s*${name}\\b`, "g"))) note("ageCanary", match.index);
  }
  for (const match of text.matchAll(TRY)) {
    const open = match.index + match[0].length - 1;
    const tried = blockAt(text, open);
    if (tried === undefined || JSON_READ.test(tried)) continue;
    const handler = /^\s*catch\s*(?:\([^)]*\)\s*)?\{/.exec(text.slice(open + tried.length));
    if (handler === null) continue;
    const caught = blockAt(text, open + tried.length + handler[0].length - 1) ?? "";
    // The guard gives a fatal problem: the field `fatal: true`, or a function with `fatal` in its name.
    if (/\bfatal\s*:\s*true\b|\b\w*fatal\w*\s*\(/i.test(caught)) note("guardMap", match.index);
  }
  return copies.sort((a, b) => a.line - b.line);
}

/** The text of the finding of a copy: the package, the file, the line and the function of the core. */
export const copyLine = (file: string, copy: SourceCopy): string => `${file}:${copy.line} defines ${copy.of} again. Import ${copy.of} from @mark1russell7/alerts.`;
