import {
  userQuotaService,
  workspaceLifecycleService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import { getChildLogger } from "@chatbotx.io/logger"
import { runJobWithAuditContext } from "../../lib/run-job-with-audit-context"
import { allIntegrations } from "../../services/integrations"
import { getTrialTeardownCutoff } from "../trial-teardown-cutoff"

const log = getChildLogger("teardown-expired-trial")

export async function teardownExpiredTrial(userId: string): Promise<void> {
  await runJobWithAuditContext(
    { requestedUserId: userId, source: "schedule:teardownExpiredTrial" },
    async () => {
      try {
        // The owner may have paid between the scan and this job (or its retry).
        const isDue = await userQuotaService.isTrialTeardownDue({
          userId,
          cutoff: getTrialTeardownCutoff(),
        })
        if (!isDue) {
          log.info(
            { ownerId: userId },
            "teardownExpiredTrial: owner no longer due, skipped",
          )
          return
        }

        const tornDownWorkspaceIds =
          await workspaceLifecycleService.deactivateOwnerWorkspaces({
            ownerId: userId,
            reason: "trial_expired",
            integrations: allIntegrations,
            teardownLevel: "disconnect",
          })
        await userQuotaService.markChannelsTornDown(userId)

        await Promise.all(
          tornDownWorkspaceIds.map((workspaceId) =>
            auditService.record({
              action: "trial_torn_down",
              detail: "Trial expired — channels disconnected",
              userId,
              workspaceId,
              source: "schedule:teardownExpiredTrial",
            }),
          ),
        )
      } catch (err) {
        log.error(
          { err, ownerId: userId },
          "teardownExpiredTrial: owner teardown failed",
        )
        throw err
      }
    },
  )
}
