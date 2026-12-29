const MASK = "•••"
const LEADING_GRAPHEMES = 2
const TRAILING_GRAPHEMES = 1
/** Short names keep only their first grapheme: showing both ends would reveal them. */
const MIN_GRAPHEMES_FOR_TWO_ENDS = LEADING_GRAPHEMES + TRAILING_GRAPHEMES + 1

const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
})

/**
 * "Klee Studio" -> "Kl•••o". The hosted page is public, so account names are
 * masked on the server. Cuts fall on grapheme clusters, never inside a
 * surrogate pair, a ZWJ emoji sequence or a combining mark.
 */
export const maskDisplayName = (displayName: string): string => {
  const graphemes = Array.from(
    graphemeSegmenter.segment(displayName.trim()),
    (part) => part.segment,
  )
  const [first] = graphemes
  if (first === undefined) {
    return MASK
  }
  if (graphemes.length < MIN_GRAPHEMES_FOR_TWO_ENDS) {
    return `${first}${MASK}`
  }
  return `${graphemes.slice(0, LEADING_GRAPHEMES).join("")}${MASK}${graphemes.slice(-TRAILING_GRAPHEMES).join("")}`
}
