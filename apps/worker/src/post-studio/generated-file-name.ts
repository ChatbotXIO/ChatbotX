const MAX_NAME_CHARS = 48
/** What a file system or a download may refuse in a name, and line breaks. */
const UNSAFE = /[\\/:*?"<>|\p{Cc}]+/gu

const TRAILING_PUNCTUATION = /[\s.,;!-]+$/

/**
 * The library name of a file AI made: the first words of what it was made
 * from, so the seller can tell one version from another and search for it.
 * `fallback` names a file made from a text with no usable words.
 */
export const generatedFileName = (
  text: string | null | undefined,
  fallback: string,
  extension: string,
): string => {
  const clean = (text ?? "").replace(UNSAFE, " ").replace(/\s+/g, " ").trim()
  const cut = clean.slice(0, MAX_NAME_CHARS)
  const lastSpace = cut.lastIndexOf(" ")
  const words =
    clean.length > MAX_NAME_CHARS && lastSpace > 0
      ? cut.slice(0, lastSpace)
      : cut
  return `${words.replace(TRAILING_PUNCTUATION, "") || fallback}.${extension}`
}
