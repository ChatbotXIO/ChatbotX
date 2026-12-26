import {
  type AdsAttentionSummaryReason,
  WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX,
} from "@chatbotx.io/database/partials"
import { adsAttentionWebhookRepository } from "@chatbotx.io/database/repositories"
import {
  type AdsAttentionEventPayload,
  adsAttentionEventPayloadSchema,
} from "../ads-attention/webhook-payload"
import { notFoundException } from "../errors"
import { WebhookRequestError } from "./errors"

const MEMBER_CURSOR_PATTERN = /^\d{1,20}$/

export type AdsAttentionSummaryEventsPage = {
  items: {
    id: string
    reason: AdsAttentionSummaryReason
    parentEpisodeId: string | null
    /** The envelope the transition would have been sent with alone (immutable). */
    event: AdsAttentionEventPayload
  }[]
  /** Pass it back as `cursor` for the next page; `null` on the last page. */
  nextCursor: string | null
}

/**
 * The transitions an `attention_summary` carried, in order, with the
 * envelope each would have been sent with alone and why it was summarized.
 * Kept 30 days after it was sealed; not found when the summary is not this
 * webhook's (or is gone).
 */
export async function listAttentionSummaryEvents(input: {
  workspaceId: string
  webhookId: string
  summaryId: string
  cursor?: string
  limit: number
}): Promise<AdsAttentionSummaryEventsPage> {
  if (input.cursor !== undefined && !MEMBER_CURSOR_PATTERN.test(input.cursor)) {
    throw new WebhookRequestError("invalidCursor")
  }
  const summary = await adsAttentionWebhookRepository.findSummary(input)
  if (!summary) {
    throw notFoundException("Summary not found")
  }
  const limit = Math.max(
    1,
    Math.min(Math.trunc(input.limit), WEBHOOK_DELIVERY_HISTORY_PAGE_SIZE_MAX),
  )
  const rows = await adsAttentionWebhookRepository.listSummaryMembers({
    summaryId: summary.id,
    afterId: input.cursor ?? null,
    limit: limit + 1,
  })
  const items = rows.slice(0, limit).map((row) => ({
    id: row.id,
    reason: row.reason,
    parentEpisodeId: row.parentEpisodeId,
    // Written by the dispatcher from this schema; parsing keeps the contract honest.
    event: adsAttentionEventPayloadSchema.parse(row.payload),
  }))
  return {
    items,
    nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
  }
}
