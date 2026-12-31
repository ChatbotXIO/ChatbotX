import { Buffer } from "node:buffer"
import { hmacSha256Hex, timingSafeStringEqual } from "@chatbotx.io/utils/crypto"
import { getHostFromOrigin } from "./authorized-domain"

const TOKEN_TTL_SECONDS = 30 * 60

type WebchatAccessTokenPayload = {
  exp: number
  // Host only: the signed origin may be a full referer URL. Null when the page
  // was signed with no origin, as on a top-level open — see getHostFromOrigin.
  originHost: string | null
  webchatId: string
  workspaceId: string
}

type WebchatAccessTokenInput = {
  origin?: string | null
  webchatId: string
  workspaceId: string
}

type WebchatAccessTokenVerification = {
  authorized: boolean
}

const base64UrlEncode = (value: string) =>
  Buffer.from(value, "utf8").toString("base64url")

const base64UrlDecode = (value: string) =>
  Buffer.from(value, "base64url").toString("utf8")

const signPayload = (payload: string) => {
  const secret = process.env.BETTER_AUTH_SECRET
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is required")
  }
  return hmacSha256Hex(secret, payload)
}

export const createWebchatAccessToken = async ({
  workspaceId,
  webchatId,
  origin,
}: WebchatAccessTokenInput) => {
  const payload: WebchatAccessTokenPayload = {
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
    originHost: getHostFromOrigin(origin),
    webchatId,
    workspaceId,
  }
  const encodedPayload = base64UrlEncode(JSON.stringify(payload))
  const signature = await signPayload(encodedPayload)
  return `${encodedPayload}.${signature}`
}

export const verifyWebchatAccessToken = async ({
  token,
  workspaceId,
  webchatId,
  origin,
}: WebchatAccessTokenInput & {
  token?: string | null
}): Promise<WebchatAccessTokenVerification> => {
  const unauthorized: WebchatAccessTokenVerification = { authorized: false }

  if (!token) {
    return unauthorized
  }

  const [encodedPayload, signature] = token.split(".")
  if (!(encodedPayload && signature)) {
    return unauthorized
  }

  const expectedSignature = await signPayload(encodedPayload)
  if (!timingSafeStringEqual(signature, expectedSignature)) {
    return unauthorized
  }

  try {
    const payload = JSON.parse(
      base64UrlDecode(encodedPayload),
    ) as WebchatAccessTokenPayload
    // Bind-on-first-use: the token carries the host of the origin the page
    // signed (the referer, or for a first-party referer possibly a URL
    // parameter), and the caller's `origin` must have that same host, with or
    // without an authorizedDomains allowlist.
    //
    // Threat model: `origin` is client-supplied (a request body/query field),
    // and the widget just echoes what the page signed. The token payload is
    // readable, so anyone holding a leaked token can send the matching value
    // from anywhere: this does NOT stop replay. It only stops a caller from
    // presenting a different host than the signed one to the allowlist check.
    // The signed value is no proof either: a non-browser caller can forge or
    // omit the headers it comes from. Treat this and the allowlist as
    // defense-in-depth, not origin verification.
    //
    // The token is session-scoped only (workspace/webchat/origin/exp) and
    // is not bound to a specific guestConversationId: the iframe embed has
    // no way to round-trip the client's persisted id back to the server
    // (it lives in the iframe's own localStorage, unreachable from
    // plugin.js), so a returning visitor's page reload always mints a
    // fresh token while the client still presents its old persisted id.
    // Binding the token to an id would reject that legitimate case.
    const authorized =
      payload.workspaceId === workspaceId &&
      payload.webchatId === webchatId &&
      payload.originHost === getHostFromOrigin(origin) &&
      payload.exp >= Math.floor(Date.now() / 1000)

    return { authorized }
  } catch {
    return unauthorized
  }
}
