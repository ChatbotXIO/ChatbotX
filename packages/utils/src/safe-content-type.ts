/** `type/subtype` made only of HTTP token characters (RFC 9110, no `*`). */
const TOKEN_PAIR = /^[!#$%&'+.^_`|~0-9a-z-]+\/[!#$%&'+.^_`|~0-9a-z-]+$/
/** Families no browser opens as a page, except their XML types (SVG, XUL). */
const SAFE_FAMILIES = /^(?:(?:image|video|audio|font)\/|application\/vnd\.)/
const SAFE_TYPES = new Set([
  "application/csv",
  "application/epub+zip",
  "application/gzip",
  "application/json",
  "application/msword",
  "application/octet-stream",
  "application/ogg",
  "application/pdf",
  "application/postscript",
  "application/rtf",
  "application/x-7z-compressed",
  "application/x-bzip2",
  "application/x-gzip",
  "application/x-rar-compressed",
  "application/x-tar",
  "application/x-zip-compressed",
  "application/zip",
  "binary/octet-stream",
  "message/rfc822",
  "text/calendar",
  "text/css",
  "text/csv",
  "text/markdown",
  "text/plain",
  "text/rtf",
  "text/tab-separated-values",
  "text/vcard",
  "text/vtt",
  "text/x-csv",
  "text/x-java-properties",
  "text/x-markdown",
  "text/x-vcard",
])
const SVG_TYPE = "image/svg+xml"
const PARAMETER_OR_LIST = /[;,]/

/** Row fields of an SVG: it is stored as a download, which `<img>` cannot show. */
export const PLAIN_FILE_FIELDS = {
  mimeType: "application/octet-stream",
  fileType: "file",
} as const

// A repeated header value (`image/svg+xml, image/svg+xml`) is judged by what it
// starts with.
const baseType = (contentType: string): string =>
  (contentType.split(PARAMETER_OR_LIST)[0] ?? "").trim().toLowerCase()

export function isSvgContentType(contentType: string): boolean {
  return baseType(contentType) === SVG_TYPE
}

/**
 * Whether a file can be served with this type: no browser opens it as a page
 * that can run script, or guesses the type from the bytes. Anything not listed
 * is not safe.
 *
 * Browsers read `image/png,text/html` as the later type, so a later part with a
 * `/` is not safe; the comma in `codecs=vp8,opus` is.
 */
export function isSafeContentType(contentType: string): boolean {
  const base = baseType(contentType)
  const laterParts = contentType.split(",").slice(1)
  return (
    TOKEN_PAIR.test(base) &&
    !base.endsWith("xml") &&
    (SAFE_FAMILIES.test(base) || SAFE_TYPES.has(base)) &&
    !laterParts.some((part) => part.includes("/"))
  )
}

const pageExtension = (
  contentType: string,
): "html" | "svg" | "xml" | undefined => {
  const base = baseType(contentType)
  if (base === "text/html" || base === "application/xhtml+xml") {
    return "html"
  }
  if (base === SVG_TYPE) {
    return "svg"
  }
  return base.endsWith("xml") ? "xml" : undefined
}

/**
 * Adds `.html`, `.svg` or `.xml` to the key of such a file, so its download has
 * an extension, unless the last path segment already has one.
 */
export function withPageExtension(key: string, contentType: string): string {
  const extension = pageExtension(contentType)
  const lastSegment = key.slice(key.lastIndexOf("/") + 1)
  return extension && !lastSegment.includes(".") ? `${key}.${extension}` : key
}
