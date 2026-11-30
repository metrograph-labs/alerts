// The one rule of the prefixes of the kinds. It is a leaf module, so the assessment and the relevance both import it with no cycle.

/**
 * This function tells if a kind has one of the prefixes. A prefix ends at a dot: `met.flood` has
 * `met.flood.flash`, but `met.fl` does not have `met.flood`. The adapters and the core use this one rule.
 */
export function hasKind(prefixes: readonly string[], kind: string): boolean {
  // The check makes no string: the prefix starts the kind, and a dot (code 46) comes after it (AL-222).
  return prefixes.some((prefix) => kind === prefix || (kind.length > prefix.length && kind.charCodeAt(prefix.length) === 46 && kind.startsWith(prefix)));
}
