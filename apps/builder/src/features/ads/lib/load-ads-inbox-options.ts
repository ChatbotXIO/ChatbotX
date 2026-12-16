import "server-only"

import { adsAnalyticsService, inboxService } from "@chatbotx.io/business"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import type { AdsInboxOption } from "../hooks/use-ads-report-scope"

/**
 * The workspace's connected inboxes on ads-eligible channels that have an
 * integration, with it: the options of the Ads pages' Inbox filter. The
 * integration lets cards that count by integration (conversion delivery) follow
 * the selection without waiting for a report.
 */
export async function loadAdsInboxOptions(
  workspaceId: string,
): Promise<AdsInboxOption[]> {
  const options = (
    await inboxService.listAnalyticsFilterOptions(workspaceId)
  ).filter(
    (option) => adsEligibleChannelTypes.safeParse(option.channel).success,
  )
  const integrations = await adsAnalyticsService.listInboxIntegrations({
    workspaceId,
    inboxIds: options.map((option) => option.id),
  })
  const integrationByInbox = new Map(
    integrations.map((inbox) => [inbox.id, inbox.integrationId]),
  )
  return options.flatMap((option) => {
    const integrationId = integrationByInbox.get(option.id)
    return integrationId ? [{ ...option, integrationId }] : []
  })
}
