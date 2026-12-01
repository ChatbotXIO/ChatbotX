import { MetaBusinessAgentException } from "../exception"

const BAD_REQUEST_STATUS = 400
const DOT_SEGMENTS: ReadonlySet<string> = new Set(["", ".", ".."])

/**
 * An id placed into a request path. `encodeURIComponent` keeps dots, so `..`
 * would climb out of the resource collection; an empty, `.` or `..` id is
 * refused before any HTTP call.
 */
export const pathSegment = (id: string): string => {
  if (DOT_SEGMENTS.has(id)) {
    throw new MetaBusinessAgentException(
      { httpStatusCode: BAD_REQUEST_STATUS, detail: "Invalid resource id" },
      { code: "invalidRequest", outcomeUnknown: false },
    )
  }
  return encodeURIComponent(id)
}
