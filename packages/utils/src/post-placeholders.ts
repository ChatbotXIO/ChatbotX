/**
 * Post text keeps `[NAME OF THE MISSING FACT]` where the AI was not given a
 * price, date, address or phone number (it never invents one). These helpers
 * find those gaps again so the post is not published with them.
 */

// A bracket pair on one line that is not the text of a markdown link `[x](url)`.
const PLACEHOLDER = /\[([^[\]\n]+)\](?!\()/g

/** The names inside `[...]`, each once, in order of first appearance. */
export function findPlaceholders(text: string): string[] {
  const names = new Set<string>()
  for (const match of text.matchAll(PLACEHOLDER)) {
    const name = match[1]?.trim()
    if (name) {
      names.add(name)
    }
  }
  return [...names]
}
