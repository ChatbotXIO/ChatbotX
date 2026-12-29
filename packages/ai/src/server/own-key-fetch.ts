import {
  announceRejectedAiKey,
  isOwnKeyRejected,
} from "@chatbotx.io/business/ai-platform/runtime"
import { pinnedGet } from "@chatbotx.io/business/net/pinned-fetch"
import { checkSsrfSafety } from "@chatbotx.io/business/net/ssrf-guard"
import { logger } from "../logger"

/** The workspace's own key a model runs on; see `announceRejectedAiKey`. */
type OwnAiKey = Parameters<typeof announceRejectedAiKey>[0]

/** Only these need the body: every other status already says yes or no. */
const STATUSES_JUDGED_BY_BODY = new Set([400, 429])

/** An error body is a few hundred bytes; a longer one is not judged. */
const MAX_ERROR_BODY_BYTES = 64 * 1024
const ERROR_BODY_TIMEOUT_MS = 5000

/**
 * The copy's text, or what arrived of it before the size or time limit (cut
 * JSON does not parse, so it is not judged). Giving up cancels the copy: while
 * it is open, everything the SDK reads is also buffered for it, and the SDK's
 * own cancel does not settle. That cancel settles only once the SDK is done
 * too, so it is not awaited.
 */
const readErrorBody = async (copy: Response): Promise<string> => {
  const reader = copy.body?.getReader()
  if (!reader) {
    return ""
  }
  const giveUp = () => {
    reader.cancel().catch(() => undefined)
  }
  // A pending `read()` then answers `done`.
  const timer = setTimeout(giveUp, ERROR_BODY_TIMEOUT_MS)
  const decoder = new TextDecoder()
  let text = ""
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        return text + decoder.decode()
      }
      bytes += value.byteLength
      if (bytes > MAX_ERROR_BODY_BYTES) {
        giveUp()
        return text
      }
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    clearTimeout(timer)
  }
}

const reportIfRejected = async (
  key: OwnAiKey,
  url: string,
  status: number,
  copy: Response | null,
): Promise<void> => {
  const body = copy ? await readErrorBody(copy) : ""
  if (isOwnKeyRejected({ body, status, url })) {
    announceRejectedAiKey(key)
  }
}

/**
 * The SDK downloads a picture the provider answered with as a URL (Muse) with
 * `redirect: "manual"`, and leaves the connect-time address check to a custom
 * `fetch`. Its own check only runs when no `fetch` is passed, so it is done here.
 */
const downloadProviderFile = async (
  url: string,
  init: RequestInit,
): Promise<Response> => {
  const safety = await checkSsrfSafety(url)
  const address = safety.unsafe ? undefined : safety.resolvedIps[0]
  if (!address) {
    // The host only: the rest of the address may carry a signature.
    const { hostname } = new URL(url)
    throw new Error(
      safety.unsafe && safety.reason === "lookupFailed"
        ? `AI provider file host could not be resolved: ${hostname}`
        : `AI provider file host is not allowed: ${hostname}`,
    )
  }
  const headers: Record<string, string> = {}
  new Headers(init.headers).forEach((value, name) => {
    headers[name] = value
  })
  return await pinnedGet({
    address,
    headers,
    signal: init.signal ?? undefined,
    url,
  })
}

/**
 * The `fetch` of a model running on the workspace's own key: tells the
 * workspace owner when the provider rejects that key. The provider's answer is
 * returned untouched and never waits for the report. Never give it to a model
 * running on the platform's or a reseller's key.
 */
export const createOwnKeyFetch =
  (key: OwnAiKey, baseFetch?: typeof fetch): typeof fetch =>
  async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (init?.redirect === "manual") {
      return await downloadProviderFile(url, init)
    }
    const response = await (baseFetch ?? globalThis.fetch)(input, init)
    if (!response.ok) {
      const { status } = response
      // Copied before the SDK reads the body.
      const copy = STATUSES_JUDGED_BY_BODY.has(status) ? response.clone() : null
      reportIfRejected(key, url, status, copy).catch((err: unknown) => {
        logger.warn(
          { err, keyId: key.keyId, status, workspaceId: key.workspaceId },
          "ai: could not check whether an own AI key was rejected",
        )
      })
    }
    return response
  }
