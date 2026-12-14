import { tiktokEventsRepository } from "@chatbotx.io/database/repositories"
import { trackTiktokEvents } from "@chatbotx.io/integration-tiktok/apis/events"
import { logger } from "../logger"
import { recordTiktokTokenAnswer, tiktokAccessTokenOf } from "./service"

const isSamePixel = (current: string, recorded: string) =>
  current.trim().toUpperCase() === recorded.trim().toUpperCase()

/** Thrown to let the queue send the event again later (rate limit, TikTok down). */
export class TiktokEventRetryableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "TiktokEventRetryableError"
  }
}

/**
 * Sends one recorded event to the workspace's pixel and records the outcome:
 * `sent`, `skipped` (connection removed, or switched to another pixel, since),
 * or `failed` (TikTok refused
 * it, or the last retry failed). A refused token is never retried: the
 * connection is marked `tokenRefusedAt` ("Reconnect needed") until a member
 * pastes a new token. A retryable failure before the
 * last attempt throws `TiktokEventRetryableError` so the job is retried. A row
 * already `sent` or `skipped` is left alone, so a replayed job sends nothing.
 */
export const deliverTiktokConversionEvent = async (
  input: { tiktokConversionEventId: string; workspaceId: string },
  options: { attempt: number; isFinalAttempt: boolean },
): Promise<void> => {
  const ref = {
    id: input.tiktokConversionEventId,
    workspaceId: input.workspaceId,
  }
  const row = await tiktokEventsRepository.findEvent(ref)
  if (!row || row.status === "sent" || row.status === "skipped") {
    return
  }
  const connection = await tiktokEventsRepository.findConnection(
    input.workspaceId,
  )
  if (!connection) {
    await tiktokEventsRepository.setEventStatus({
      ...ref,
      status: "skipped",
      error: "notConnected",
    })
    return
  }
  // The event goes to the pixel it was recorded for. Once the workspace
  // switched pixels, the token is the new pixel's, and sending the event to
  // the new pixel would report it somewhere it was never meant for.
  if (!isSamePixel(connection.pixelCode, row.pixelCode)) {
    await tiktokEventsRepository.setEventStatus({
      ...ref,
      status: "skipped",
      error: "pixelChanged",
    })
    return
  }
  const result = await trackTiktokEvents({
    accessToken: await tiktokAccessTokenOf(connection),
    pixelCode: row.pixelCode,
    testEventCode: connection.testEventCode,
    events: [row.payload],
  })
  await recordTiktokTokenAnswer(connection, {
    ok: result.ok,
    code: result.ok ? null : result.code,
  })
  if (result.ok) {
    await tiktokEventsRepository.setEventStatus({
      ...ref,
      status: "sent",
      attempts: options.attempt,
    })
    return
  }
  const error =
    result.code === null ? result.message : `${result.code}: ${result.message}`
  if (result.retryable && !options.isFinalAttempt) {
    await tiktokEventsRepository.setEventStatus({
      ...ref,
      status: "pending",
      error,
      attempts: options.attempt,
    })
    throw new TiktokEventRetryableError(error)
  }
  logger.warn(
    { workspaceId: input.workspaceId, eventRowId: row.id, code: result.code },
    "[tiktok-events] TikTok refused the event",
  )
  await tiktokEventsRepository.setEventStatus({
    ...ref,
    status: "failed",
    error,
    attempts: options.attempt,
  })
}
