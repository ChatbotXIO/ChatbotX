/**
 * The key of a lead webhook endpoint: random, shown once, kept as a SHA-256 hash and compared
 * in constant time. Web Crypto only, so it stays out of the Node-only import graph.
 */

const KEY_BYTES = 32
const KEY_HINT_LENGTH = 4

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")

export const generateEndpointSecret = (): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(KEY_BYTES)))

export const hashEndpointKey = async (key: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  )
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")
}

export const endpointKeyHint = (key: string): string =>
  key.slice(-KEY_HINT_LENGTH)

/** Equal-length hex hashes compared without an early exit. */
export const hashesEqual = (left: string, right: string): boolean => {
  if (left.length !== right.length) {
    return false
  }
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    // biome-ignore lint/suspicious/noBitwiseOperators: constant-time compare, no early exit
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  }
  return difference === 0
}

/** Whether a delivered key matches the current key, or a previous one while its own grace lasts. */
export const endpointKeyMatches = async (
  endpoint: {
    keyHash: string
    previousKeys: { hash: string; until: string }[]
  },
  delivered: string,
  now: Date = new Date(),
): Promise<boolean> => {
  const deliveredHash = await hashEndpointKey(delivered)
  // Every hash is compared: the answer time does not tell which key matched.
  const matches = [
    hashesEqual(deliveredHash, endpoint.keyHash),
    ...endpoint.previousKeys.map(
      (previous) =>
        new Date(previous.until).getTime() > now.getTime() &&
        hashesEqual(deliveredHash, previous.hash),
    ),
  ]
  return matches.includes(true)
}
