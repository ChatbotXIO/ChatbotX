import { conversionEventRepository } from "@chatbotx.io/database/repositories"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"
import { ConversionsRequestError } from "../conversions/errors"
import type {
  ParsedReportRangeInput,
  ReportInbox,
} from "./ad-performance-report-schema"
import { zonedDayEnd, zonedDayStart } from "./date-range"

/** The inboxes a report is narrowed to: one channel, and the integrations the funnel filters on. */
export type ReportInboxScope = {
  channel: AdsEligibleChannelType
  /** Sorted, so it is a stable part of a cache key. */
  integrationIds: string[]
  /** Echoed on the report, in the order of the request. */
  inboxes: ReportInbox[]
}

/**
 * Resolves a report's `inboxIds` to the integrations the funnel filters on.
 * Never widens: every id must be an inbox of the workspace with an integration
 * on an ads channel, all on one channel, and on `conversationChannel` when it
 * is given. Anything else is `invalidInboxIds` (400): an unknown, foreign or
 * mixed selection must not silently turn into "all inboxes".
 */
export async function resolveReportInboxScope(input: {
  workspaceId: string
  inboxIds: string[]
  conversationChannel?: AdsEligibleChannelType
}): Promise<ReportInboxScope> {
  const inboxIds = [...new Set(input.inboxIds)]
  const rows = await conversionEventRepository.findIntegrationsByInboxIds({
    workspaceId: input.workspaceId,
    inboxIds,
  })
  const integrationByInbox = new Map(rows.map((row) => [row.id, row]))
  const inboxes = inboxIds.flatMap((id): ReportInbox[] => {
    const row = integrationByInbox.get(id)
    return row ? [row] : []
  })
  const channels = new Set(inboxes.map((inbox) => inbox.channel))
  const [channel] = channels
  if (
    !channel ||
    inboxes.length !== inboxIds.length ||
    channels.size !== 1 ||
    (input.conversationChannel && input.conversationChannel !== channel)
  ) {
    throw new ConversionsRequestError("invalidInboxIds")
  }
  return {
    channel,
    integrationIds: inboxes.map((inbox) => inbox.integrationId).sort(),
    inboxes,
  }
}

/**
 * The integration of each given inbox of the workspace (the Inbox filter's
 * options carry it, so cards that count by integration need no report). An
 * inbox without an ads-channel integration is absent.
 */
export async function listInboxIntegrations(input: {
  workspaceId: string
  inboxIds: string[]
}): Promise<ReportInbox[]> {
  return await conversionEventRepository.findIntegrationsByInboxIds({
    workspaceId: input.workspaceId,
    inboxIds: [...new Set(input.inboxIds)],
  })
}

const integrationIdSchema = zodBigintIdAsString()

/**
 * The inbox of each given integration of one channel (workspace-scoped), for
 * old URLs that named an integration. An id that is malformed, not an
 * integration of this workspace on that channel, or whose inbox is gone is
 * dropped: the caller redirects, it never errors.
 */
export async function listInboxIdsOfIntegrations(input: {
  workspaceId: string
  channel: AdsEligibleChannelType
  integrationIds: readonly string[]
}): Promise<string[]> {
  const integrationIds = [
    ...new Set(
      input.integrationIds.filter(
        (id) => integrationIdSchema.safeParse(id).success,
      ),
    ),
  ]
  if (integrationIds.length === 0) {
    return []
  }
  const inboxByIntegration = await conversionEventRepository.findInboxIds({
    workspaceId: input.workspaceId,
    channel: input.channel,
    integrationIds,
  })
  return integrationIds.flatMap((id) => inboxByIntegration.get(id) ?? [])
}

/**
 * Which conversations a report counts: the selected inboxes' integrations, else
 * one channel, else every channel. Never an empty selection read as "all".
 */
export function funnelScopeOf(
  conversationChannel: AdsEligibleChannelType | undefined,
  inboxScope: ReportInboxScope | undefined,
):
  | { channel: AdsEligibleChannelType; integrationIds: string[] }
  | { channel: AdsEligibleChannelType }
  | { allChannels: true } {
  if (inboxScope) {
    return {
      channel: inboxScope.channel,
      integrationIds: inboxScope.integrationIds,
    }
  }
  return conversationChannel
    ? { channel: conversationChannel }
    : { allChannels: true }
}

/** The funnel reads' range: the report's days in `timezone`, narrowed to its channel and inboxes. */
export const funnelRangeOf = (
  input: Pick<
    ParsedReportRangeInput,
    "workspaceId" | "from" | "to" | "conversationChannel"
  >,
  timezone: string,
  inboxScope: ReportInboxScope | undefined,
) => ({
  workspaceId: input.workspaceId,
  since: zonedDayStart(input.from, timezone),
  until: zonedDayEnd(input.to, timezone),
  timezone,
  ...funnelScopeOf(input.conversationChannel, inboxScope),
})
