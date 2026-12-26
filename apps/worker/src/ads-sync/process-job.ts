import { adsSyncService } from "@chatbotx.io/business/ads-sync"
import type { AdsSyncJobData } from "@chatbotx.io/worker-config"
import { UnrecoverableError } from "bullmq"

/** Runs one ad sync job. A closed budget gate or a failed read is recorded on the sync state, never thrown: the scanner decides when to try again. */
export const processAdsSyncJob = async (job: AdsSyncJobData): Promise<void> => {
  switch (job.type) {
    case "discover": {
      await adsSyncService.discover({
        workspaceId: job.data.workspaceId,
        token: job.data.token,
      })
      return
    }
    case "inventory": {
      await adsSyncService.runInventory({
        workspaceId: job.data.workspaceId,
        advertisingAccountId: job.data.advertisingAccountId,
        queueToken: job.data.queueToken,
      })
      return
    }
    case "insights": {
      await adsSyncService.runInsights({
        workspaceId: job.data.workspaceId,
        advertisingAccountId: job.data.advertisingAccountId,
        kind: job.data.kind,
        queueToken: job.data.queueToken,
      })
      return
    }
    case "changes": {
      await adsSyncService.runChangePoll({
        workspaceId: job.data.workspaceId,
        advertisingAccountId: job.data.advertisingAccountId,
        queueToken: job.data.queueToken,
      })
      return
    }
    default: {
      const unknownJob: never = job
      // A job type this build does not know never succeeds on a retry.
      throw new UnrecoverableError(
        `Unknown ads sync job: ${JSON.stringify(unknownJob)}`,
      )
    }
  }
}
