import { runAdsCreateRequest } from "@chatbotx.io/business/ads-create/run"
import type { AdsCreateJobData } from "@chatbotx.io/worker-config"
import { UnrecoverableError } from "bullmq"

/** Runs one create request. A refused send or an unresolved step is recorded on the request, never thrown: the ledger decides when to look again. */
export const processAdsCreateJob = async (
  job: AdsCreateJobData,
): Promise<void> => {
  switch (job.type) {
    case "run": {
      await runAdsCreateRequest({
        workspaceId: job.data.workspaceId,
        requestId: job.data.requestId,
        dispatchCount: job.data.dispatchCount,
      })
      return
    }
    default: {
      const unknownJob: never = job.type
      // A job type this build does not know never succeeds on a retry.
      throw new UnrecoverableError(
        `Unknown ads create job: ${JSON.stringify(unknownJob)}`,
      )
    }
  }
}
