/**
 * Zalo stores photos as JPEG XL (`…/jxl/….jxl`), which most browsers cannot
 * show. Its CDN serves the same photo as JPEG under `…/jpg/….jpg`; Zalo Web
 * swaps the link the same way (dropping its `jxlstatus` marker).
 */

const JXL_URL = /^https:\/\/[^/]+\/.*\/jxl\/.*\.jxl(\?|$)/
const JXL_MARKER = "jxlstatus"
const JXL_EXTENSION = /\.jxl$/

export const isJxlUrl = (url: string): boolean => JXL_URL.test(url)

/** The JPEG link of a JPEG XL photo; any other link unchanged. */
export const toJpgUrl = (url: string): string => {
  if (!isJxlUrl(url)) {
    return url
  }
  const parsed = new URL(url)
  parsed.searchParams.delete(JXL_MARKER)
  parsed.pathname = parsed.pathname
    .replace("/jxl/", "/jpg/")
    .replace(JXL_EXTENSION, ".jpg")
  return parsed.href
}
