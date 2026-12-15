import ky, { isHTTPError } from "ky"
import { BUSINESS_API_URL } from "../constants"

/** TikTok Events API (`/event/track/`): reports web events to a pixel. */
const TRACK_URL = `${BUSINESS_API_URL}event/track/`

/** TikTok answers `code: 0` on success, with HTTP 200 for most refusals too. */
const OK_CODE = 0

/** TikTok's rate-limit and server-busy codes: worth sending again later. */
const RETRYABLE_CODES = new Set([40_016, 40_100, 50_000, 50_002])

const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504])

/**
 * TikTok's answers for a token it will not take for the pixel: no permission
 * (40001), expired (40102), missing (40104) or invalid (40105). A new token is
 * the only fix, so these are never retried.
 */
const TOKEN_REFUSED_CODES = new Set([40_001, 40_102, 40_104, 40_105])

/** True when TikTok refused the access token itself, not the event. */
export const isTiktokTokenRefused = (code: number | null): boolean =>
  code !== null && TOKEN_REFUSED_CODES.has(code)

export type TiktokTrackEventsInput = {
  accessToken: string
  pixelCode: string
  /** Events Manager → Test events: sends the events as test events. */
  testEventCode?: string | null
  /** Items of the request's `data` array, as TikTok takes them. */
  events: Record<string, unknown>[]
}

export type TiktokTrackEventsResult =
  | { ok: true; requestId: string | null }
  | { ok: false; retryable: boolean; code: number | null; message: string }

type TrackResponse = { code?: number; message?: string; request_id?: string }

const failureOf = (body: TrackResponse): TiktokTrackEventsResult => ({
  ok: false,
  retryable: RETRYABLE_CODES.has(body.code ?? -1),
  code: body.code ?? null,
  message: body.message ?? "TikTok refused the event",
})

/**
 * Sends events to a pixel with an Events Manager access token. Never throws for
 * an answer from TikTok: a refusal is `ok: false`, `retryable` when sending
 * again later may succeed (rate limit, server error, network failure).
 */
export const trackTiktokEvents = async (
  input: TiktokTrackEventsInput,
): Promise<TiktokTrackEventsResult> => {
  try {
    const body = await ky
      .post(TRACK_URL, {
        headers: { "Access-Token": input.accessToken },
        json: {
          event_source: "web",
          event_source_id: input.pixelCode,
          ...(input.testEventCode
            ? { test_event_code: input.testEventCode }
            : {}),
          data: input.events,
        },
        timeout: 15_000,
        retry: 0,
      })
      .json<TrackResponse>()
    return body.code === OK_CODE
      ? { ok: true, requestId: body.request_id ?? null }
      : failureOf(body)
  } catch (error) {
    if (isHTTPError(error)) {
      const body = (await error.response
        .clone()
        .json()
        .catch(() => ({}))) as TrackResponse
      return {
        ...failureOf(body),
        retryable: RETRYABLE_HTTP_STATUSES.has(error.response.status),
      } as TiktokTrackEventsResult
    }
    return {
      ok: false,
      retryable: true,
      code: null,
      message: error instanceof Error ? error.message : "Network error",
    }
  }
}

export type TiktokTokenCheck =
  | { status: "valid" }
  | { status: "refused"; code: number | null; message: string }
  | { status: "unverified"; message: string }

/**
 * Asks TikTok whether the token may send events to the pixel, with an empty
 * batch so no event is recorded. A token refusal (`isTiktokTokenRefused`) is
 * `refused`; a network error or a busy TikTok is `unverified`; any other
 * answer got past TikTok's token check (only the empty batch was turned away),
 * so it is `valid`.
 */
export const checkTiktokEventsToken = async (input: {
  accessToken: string
  pixelCode: string
}): Promise<TiktokTokenCheck> => {
  const result = await trackTiktokEvents({ ...input, events: [] })
  if (result.ok) {
    return { status: "valid" }
  }
  if (isTiktokTokenRefused(result.code)) {
    return { status: "refused", code: result.code, message: result.message }
  }
  if (result.retryable) {
    return { status: "unverified", message: result.message }
  }
  return { status: "valid" }
}
