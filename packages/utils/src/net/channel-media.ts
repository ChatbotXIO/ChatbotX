import { isUrlOnHosts } from "../live-media"
import { MediaEmptyBodyError, readBodyWithCap } from "../media-download"
import { type GuardedGetFail, guardedGet } from "./guarded-get"
import { isTrustedFileUrl } from "./own-storage-url"

/**
 * Node-only (undici, through `guarded-get`). Not re-exported from the package
 * index: import the `@chatbotx.io/utils/net/channel-media` subpath in
 * server-only code (AGENTS.md invariant 25). The one way a channel downloads a
 * URL that an outsider or a workspace member supplied.
 */

/** Per attempt, so a retry gets its own time. Long enough for a large video on a slow host. */
const CHANNEL_MEDIA_TIMEOUT_MS = 5 * 60 * 1000
const CHANNEL_MEDIA_MAX_BYTES = 100 * 1024 * 1024
/** As many as `fetch` follows. */
const CHANNEL_MEDIA_MAX_REDIRECTS = 20

type RequestChannelMediaInput = {
  fail: GuardedGetFail
  /** Evaluated for every hop, so a token stays on its own host. */
  headers: (url: string) => Record<string, string>
  isTrusted: (url: string) => boolean
  timeoutMs?: number
  url: string
}

/**
 * Requests `url` on a public address, checked again on every redirect. A host
 * that `isTrusted` is requested as it is: the check resolves through a public
 * DNS service, and a customer's file must not be lost when that service cannot
 * be reached. The caller reads the body, or cancels it.
 */
const requestChannelMedia = async ({
  fail,
  headers,
  isTrusted,
  timeoutMs = CHANNEL_MEDIA_TIMEOUT_MS,
  url,
}: RequestChannelMediaInput): Promise<Response> => {
  const { response } = await guardedGet({
    fail,
    headers,
    isTrusted,
    maxRedirects: CHANNEL_MEDIA_MAX_REDIRECTS,
    reuseAddresses: true,
    signal: AbortSignal.timeout(timeoutMs),
    start: url,
  })
  return response
}

/**
 * A file the provider serves from its own `hosts`. Those hosts are trusted and
 * are the only ones that get the bearer token, on every hop; any other host is
 * still downloaded, through the checked path and without the token.
 */
export const requestProviderMedia = ({
  accessToken,
  fail,
  hosts,
  timeoutMs,
  url,
  userAgent = "node",
}: {
  accessToken?: string
  fail: GuardedGetFail
  hosts: readonly string[]
  timeoutMs?: number
  url: string
  userAgent?: string
}): Promise<Response> => {
  const isProviderHost = (hopUrl: string): boolean =>
    isUrlOnHosts(hopUrl, hosts)
  return requestChannelMedia({
    fail,
    headers: (hopUrl) => ({
      ...(accessToken && isProviderHost(hopUrl)
        ? { Authorization: `Bearer ${accessToken}` }
        : {}),
      "User-Agent": userAgent,
    }),
    isTrusted: isProviderHost,
    timeoutMs,
    url,
  })
}

/** The body, at most `maxBytes`; a response without a body counts as an empty one. */
export const readChannelMediaBytes = async (
  response: Response,
  maxBytes: number = CHANNEL_MEDIA_MAX_BYTES,
): Promise<ArrayBuffer> => {
  try {
    return await readBodyWithCap(response, { label: "File", maxBytes })
  } catch (error) {
    if (error instanceof MediaEmptyBodyError) {
      return new ArrayBuffer(0)
    }
    throw error
  }
}

type OutgoingFile =
  | { bytes: ArrayBuffer; contentType: string | null; ok: true }
  | { ok: false; status: number }

/**
 * Downloads a file the workspace sends out (a message attachment, an image to
 * upload to the channel). Own storage is trusted, so it also works on a
 * localhost deployment; any other URL takes the checked path.
 */
export const downloadOutgoingFile = async ({
  fail,
  url,
}: {
  fail: GuardedGetFail
  url: string
}): Promise<OutgoingFile> => {
  const response = await requestChannelMedia({
    fail,
    // What Node's own fetch sends.
    headers: () => ({ "User-Agent": "node" }),
    isTrusted: isTrustedFileUrl,
    url,
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return { ok: false, status: response.status }
  }
  return {
    bytes: await readChannelMediaBytes(response),
    contentType: response.headers.get("content-type"),
    ok: true,
  }
}
