/**
 * A storage key reaches S3 through a URL, and the WHATWG URL parser collapses
 * `..` path segments (also when spelled `%2e%2e`, `%2E.`, `.%2e`). A key that
 * is interpolated into a URL can therefore address a different object than the
 * one that was validated.
 *
 * Two rules keep that impossible:
 * - validate client-supplied paths with `isSafeStoragePath`;
 * - build every presigned URL from `encodeStorageKey`, which encodes each
 *   segment so nothing in a key can be read as a path operator.
 */

const hasSegment = (path: string, bad: readonly string[]) =>
  path.split("/").some((segment) => bad.includes(segment))

/**
 * Validates a client-supplied storage path. Upload clients build paths from a
 * prefix and a random name, so a path never needs `%` or `\\`: rejecting
 * them means the stored path, the signed key and every public URL built from
 * the path all name the same object. No empty, `.` or `..` segment is allowed
 * (which also rejects a leading `/`).
 */
export const isSafeStoragePath = (path: string): boolean =>
  !(
    path.includes("%") ||
    path.includes("\\") ||
    hasSegment(path, ["", ".", ".."])
  )

/**
 * Encodes each segment of a key once, for use in a URL path (`%` becomes
 * `%25`, so no segment can collapse). Throws on a `..` segment.
 */
export const encodeStorageKey = (key: string): string => {
  const segments = key.split("/")
  if (segments.includes("..")) {
    throw new Error("Invalid storage key")
  }
  return segments.map(encodeURIComponent).join("/")
}
