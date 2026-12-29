import { adsLeadExportService } from "@chatbotx.io/business/ads-lead/export"
import { runAdsLeadExports } from "@chatbotx.io/business/ads-lead/export-writer"
import { runAdsLeadRecovery } from "@chatbotx.io/business/ads-lead/recovery"
import { runAdsLeadRetention } from "@chatbotx.io/business/ads-lead/retention"
import { createLeadFormReader } from "@chatbotx.io/integration-messenger/apis/leadgen"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger/schema"
import { isBlockedWorkspace } from "../../lib/is-blocked-workspace"

const SECONDS_PER_MINUTE = 60
const MS_PER_SECOND = 1000
const BUDGET_MILLISECONDS = 4 * SECONDS_PER_MINUTE * MS_PER_SECOND

/** Writes the lead exports that wait. Runs whatever the emergency switch says: an export is a read. */
export const runAdsLeadExportJob = () =>
  runAdsLeadExports({ maxMilliseconds: BUDGET_MILLISECONDS })

/** The scheduled catch-up of missed leads, under each Page's current binding (stops with the emergency switch). */
export const runAdsLeadRecoveryJob = () =>
  runAdsLeadRecovery({
    budgetMilliseconds: BUDGET_MILLISECONDS,
    isWorkspaceBlocked: isBlockedWorkspace,
    createReader: ({ pageId, auth }) => {
      const messenger = auth as MessengerAuthValue
      return createLeadFormReader(
        pageId,
        messenger.tokens.accessToken,
        messenger.metadata.version,
      )
    },
  })

/** Mandatory maintenance in every mode: retention redaction and the cleanup of export files. */
export const runAdsLeadRetentionJob = async () => {
  await runAdsLeadRetention({ maxMilliseconds: BUDGET_MILLISECONDS })
  await adsLeadExportService.cleanup()
}
