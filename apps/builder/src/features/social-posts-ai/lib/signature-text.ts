/** How a post stores a signature: on lines of its own after the text. */
const SIGNATURE_SEPARATOR = "\n\n"

/** A new text ended with the workspace's default signature, if it has one. */
export const appendSignature = (
  text: string,
  signature: string | undefined,
): string =>
  signature ? `${text.trimEnd()}${SIGNATURE_SEPARATOR}${signature}` : text

/**
 * A saved post's text holds its signature. The AI rewrites the words only, so
 * the signature is taken off before and put back after (`sign`).
 */
export const splitSignature = (
  text: string,
  signatures: readonly string[],
): { sign: (rewritten: string) => string; words: string } => {
  const trimmed = text.trim()
  const ending = signatures
    .map((signature) => `${SIGNATURE_SEPARATOR}${signature.trim()}`)
    .find((candidate) => trimmed.endsWith(candidate))
  return ending
    ? {
        sign: (rewritten) => `${rewritten.trimEnd()}${ending}`,
        words: trimmed.slice(0, -ending.length).trimEnd(),
      }
    : { sign: (rewritten) => rewritten, words: trimmed }
}
