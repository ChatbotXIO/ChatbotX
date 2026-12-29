import {
  adsAttentionKinds,
  adsAttentionSummaryReasons,
  adsAttentionTransitions,
  advertisingNetworks,
  WEBHOOK_ATTENTION_SUMMARY_EVENT_TYPE,
  WEBHOOK_DELIVERY_EVENT_TYPE_BY_ATTENTION_TRANSITION,
} from "@chatbotx.io/database/partials"
import type {
  AdsAttentionEventModel,
  AdsAttentionWebhookSummaryModel,
} from "@chatbotx.io/database/types"
import { z } from "zod"

/**
 * The payloads of the ads attention webhook events: an allowlist built from
 * the outbox row (a transition) or the sealed window (a summary) only, never
 * from the item's current state, so a retry or resend sends the same bytes.
 * No names, provider messages, tokens or funding details: ids, codes and
 * times only. Revisions are decimal strings (they can pass 2^53).
 */

export const ADS_ATTENTION_WEBHOOK_SCHEMA_VERSION = 1

/** Most member event ids a summary carries; the rest are listed by `webhooks.listAttentionSummaryEvents`. */
export const ADS_ATTENTION_SUMMARY_SAMPLE_SIZE = 20

export const adsAttentionEventPayloadSchema = z.object({
  schema_version: z.literal(ADS_ATTENTION_WEBHOOK_SCHEMA_VERSION),
  event: z.enum(WEBHOOK_DELIVERY_EVENT_TYPE_BY_ATTENTION_TRANSITION),
  event_id: z
    .string()
    .describe(
      "`<event>-<transition id>`: the same for every endpoint, retry and resend; dedupe on it.",
    ),
  occurred_at: z.string(),
  workspace_id: z.string(),
  network: advertisingNetworks,
  ad_account_id: z.string(),
  attention: z.object({
    id: z.string().describe("The attention item (`ads.listAttention`)."),
    episode_id: z
      .string()
      .describe(
        "Changes each time a resolved item opens again; an opening and its resolution share it.",
      ),
    subject_key: z
      .string()
      .describe("`account`, or `<level>:<key>` (e.g. `ad:1234`)."),
    kind: adsAttentionKinds,
    reason_code: z.string().nullable(),
    item_revision: z
      .string()
      .describe(
        "Grows with every change of the item: of two events about one item, the higher revision is newer (arrival order is not guaranteed).",
      ),
  }),
})
export type AdsAttentionEventPayload = z.infer<
  typeof adsAttentionEventPayloadSchema
>

export const adsAttentionSummaryPayloadSchema = z.object({
  schema_version: z.literal(ADS_ATTENTION_WEBHOOK_SCHEMA_VERSION),
  event: z.literal(WEBHOOK_ATTENTION_SUMMARY_EVENT_TYPE),
  event_id: z.string(),
  occurred_at: z.string(),
  workspace_id: z.string(),
  network: advertisingNetworks,
  ad_account_id: z.string(),
  summary: z.object({
    id: z
      .string()
      .describe(
        "List every transition it carries with `webhooks.listAttentionSummaryEvents`.",
      ),
    window_start: z.string(),
    window_end: z.string(),
    member_count: z.number().int(),
    counts: z.array(
      z.object({
        kind: adsAttentionKinds,
        transition: adsAttentionTransitions,
        reason: adsAttentionSummaryReasons,
        count: z.number().int(),
      }),
    ),
    sample_event_ids: z.array(z.string()),
    truncated: z.boolean(),
  }),
})
export type AdsAttentionSummaryPayload = z.infer<
  typeof adsAttentionSummaryPayloadSchema
>

/** The event id of a transition: `<event type>-<outbox row id>`. */
export const buildAdsAttentionEventId = (
  event: Pick<AdsAttentionEventModel, "id" | "transition">,
): string =>
  `${WEBHOOK_DELIVERY_EVENT_TYPE_BY_ATTENTION_TRANSITION[event.transition]}-${event.id}`

export const buildAdsAttentionEventPayload = (
  event: Pick<
    AdsAttentionEventModel,
    | "id"
    | "transition"
    | "occurredAt"
    | "workspaceId"
    | "network"
    | "adAccountKey"
    | "attentionItemId"
    | "episodeId"
    | "subjectKey"
    | "kind"
    | "reasonCode"
    | "itemRevision"
  >,
): AdsAttentionEventPayload => ({
  schema_version: ADS_ATTENTION_WEBHOOK_SCHEMA_VERSION,
  event: WEBHOOK_DELIVERY_EVENT_TYPE_BY_ATTENTION_TRANSITION[event.transition],
  event_id: buildAdsAttentionEventId(event),
  occurred_at: event.occurredAt.toISOString(),
  workspace_id: event.workspaceId,
  network: event.network,
  ad_account_id: event.adAccountKey,
  attention: {
    id: event.attentionItemId,
    episode_id: event.episodeId,
    subject_key: event.subjectKey,
    kind: event.kind,
    reason_code: event.reasonCode,
    item_revision: String(event.itemRevision),
  },
})

const countKeySchema = z.tuple([
  adsAttentionKinds,
  adsAttentionTransitions,
  adsAttentionSummaryReasons,
])

/** `counts` of a window (`<kind>:<transition>:<reason>` -> count) as the payload's sorted list; an unknown key is skipped. */
const toSummaryCounts = (
  counts: Record<string, number>,
): AdsAttentionSummaryPayload["summary"]["counts"] =>
  Object.entries(counts)
    .flatMap(([key, count]) => {
      const parsed = countKeySchema.safeParse(key.split(":"))
      return parsed.success
        ? [
            {
              kind: parsed.data[0],
              transition: parsed.data[1],
              reason: parsed.data[2],
              count,
            },
          ]
        : []
    })
    .sort(
      (left, right) =>
        right.count - left.count ||
        `${left.kind}:${left.transition}:${left.reason}`.localeCompare(
          `${right.kind}:${right.transition}:${right.reason}`,
        ),
    )

export const buildAdsAttentionSummaryEventId = (summaryId: string): string =>
  `${WEBHOOK_ATTENTION_SUMMARY_EVENT_TYPE}-${summaryId}`

export const buildAdsAttentionSummaryPayload = (
  window: Pick<
    AdsAttentionWebhookSummaryModel,
    | "id"
    | "workspaceId"
    | "network"
    | "adAccountKey"
    | "windowStart"
    | "windowEnd"
    | "memberCount"
    | "counts"
  >,
  sampleEventIds: string[],
): AdsAttentionSummaryPayload => ({
  schema_version: ADS_ATTENTION_WEBHOOK_SCHEMA_VERSION,
  event: WEBHOOK_ATTENTION_SUMMARY_EVENT_TYPE,
  event_id: buildAdsAttentionSummaryEventId(window.id),
  occurred_at: window.windowEnd.toISOString(),
  workspace_id: window.workspaceId,
  network: window.network,
  ad_account_id: window.adAccountKey,
  summary: {
    id: window.id,
    window_start: window.windowStart.toISOString(),
    window_end: window.windowEnd.toISOString(),
    member_count: window.memberCount,
    counts: toSummaryCounts(window.counts),
    sample_event_ids: sampleEventIds,
    truncated: window.memberCount > sampleEventIds.length,
  },
})
