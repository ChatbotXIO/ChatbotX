import { createHmac } from "node:crypto"
import { json } from "./outbound-http"
import { CLIENT_SECRET, type Failure } from "./post-channel-case-types"

// ---------------------------------------------------------------------------
// Graph helpers
// ---------------------------------------------------------------------------

/**
 * Graph error body. VERIFIED format: message/type/code/error_subcode/
 * error_user_title, error_user_msg, fbtrace_id
 * https://developers.facebook.com/docs/graph-api/guides/error-handling
 * (the page has no `is_transient` and no code 100 / 80002 text).
 */
export const graphError =
  (
    status: number,
    error: {
      code: number
      error_subcode?: number
      message: string
      type: string
    },
  ): Failure["respond"] =>
  () =>
    json({ error: { ...error, fbtrace_id: "E2eTraceId" } }, status)

/**
 * code 2 "API Service: temporary outage, retry later" and code 4 "Too many API
 * calls: wait, retry" are VERIFIED rows of the error-handling table above.
 * The HTTP statuses (500 for 2, 400 for 4) and the `message` strings are
 * UNVERIFIED (not on the page); production reads only `code`/`error_subcode`/
 * `type` and the status.
 */
export const GRAPH_TRANSIENT: Failure[] = [
  {
    label: "Graph code 2 (HTTP 500)",
    respond: graphError(500, {
      code: 2,
      message:
        "An unexpected error has occurred. Please retry your request later.",
      type: "OAuthException",
    }),
  },
  {
    label: "Graph code 4 rate limit (HTTP 400)",
    respond: graphError(400, {
      code: 4,
      message: "(#4) Application request limit reached",
      type: "OAuthException",
    }),
  },
]

/**
 * code 100 + error_subcode 33 "Object does not exist, cannot be loaded due to
 * missing permissions". UNVERIFIED on the official page (it covers neither 100
 * nor 33); the wording is taken from the repo's classifier docs
 * (packages/utils/src/meta-graph-errors.ts, integrations/messenger error-mapper).
 */
export const GRAPH_UNREADABLE: Failure[] = [
  {
    label: "Graph code 100 subcode 33",
    respond: graphError(400, {
      code: 100,
      error_subcode: 33,
      message:
        "Unsupported get request. Object with ID does not exist, cannot be loaded due to missing permissions, or does not support this operation",
      type: "GraphMethodException",
    }),
  },
]

/** code 190 + subcode 463 "Session expired": VERIFIED rows of the same page. */
export const GRAPH_AUTH: Failure = {
  label: "Graph code 190 subcode 463",
  respond: graphError(400, {
    code: 190,
    error_subcode: 463,
    message: "Error validating access token: Session has expired",
    type: "OAuthException",
  }),
}

/** Graph returns only the requested fields (plus `id`); a field list may carry `edge(params)` and `edge{sub}`. */
const requestedFields = (fields: string): Set<string> => {
  const names: string[] = []
  let depth = 0
  let current = ""
  for (const char of fields) {
    if (char === "(" || char === "{") {
      depth += 1
    }
    if (char === ")" || char === "}") {
      depth -= 1
    }
    if (char === "," && depth === 0) {
      names.push(current)
      current = ""
    } else {
      current += char
    }
  }
  names.push(current)
  return new Set(names.map((name) => name.split(FIELD_NAME_END)[0] ?? name))
}

const FIELD_NAME_END = /[.({]/

export const pick = (
  node: Record<string, unknown>,
  request: Request,
  idKey = "id",
): Record<string, unknown> => {
  const wanted = requestedFields(
    new URL(request.url).searchParams.get("fields") ?? "",
  )
  return Object.fromEntries(
    Object.entries(node).filter(([key]) => key === idKey || wanted.has(key)),
  )
}

export const signedMetaRequest = (url: string, body: string): Request =>
  new Request(url, {
    body,
    headers: {
      "x-hub-signature-256": `sha256=${createHmac("sha256", CLIENT_SECRET).update(body).digest("hex")}`,
    },
    method: "POST",
  })

export const PUBLISHED_AT = "2026-11-20T10:15:30+0000"
