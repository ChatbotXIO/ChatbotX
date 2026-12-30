import { isBillingEnabled, userQuotaService } from "@chatbotx.io/business"
import { distributedLock } from "@chatbotx.io/redis"
import {
  ScheduleJobData,
  scheduleQueue,
  teardownExpiredTrialJobId,
} from "@chatbotx.io/worker-config"
import { getTrialTeardownCutoff } from "../trial-teardown-cutoff"

const SCAN_PAGE_SIZE = 500
const LOCK_TTL_SECONDS = 55

export async function unsubscribeExpiredTrials(cursor?: string): Promise<void> {
  // Trial teardown disconnects every channel of an owner, and without billing
  // there is no path to recover. Also guards against a shared Redis
  // re-enqueueing the job.
  if (!(await isBillingEnabled())) {
    return
  }

  await distributedLock.runExclusive({
    key: "schedule:unsubscribe-expired-trials",
    timeoutInSeconds: LOCK_TTL_SECONDS,
    fn: async () => {
      const { userIds, nextCursor } =
        await userQuotaService.listDueExpiredTrials({
          cutoff: getTrialTeardownCutoff(),
          cursor,
          limit: SCAN_PAGE_SIZE,
        })

      if (userIds.length === 0) {
        return
      }

      await scheduleQueue.addBulk(
        userIds.map((userId) => ({
          name: ScheduleJobData.teardownExpiredTrial,
          data: {
            type: ScheduleJobData.teardownExpiredTrial,
            data: { userId },
          },
          opts: {
            jobId: teardownExpiredTrialJobId(userId),
            removeOnComplete: { age: 3600 },
            removeOnFail: { age: 3600 },
          },
        })),
      )

      if (nextCursor) {
        await scheduleQueue.add(
          ScheduleJobData.unsubscribeExpiredTrials,
          {
            type: ScheduleJobData.unsubscribeExpiredTrials,
            data: { cursor: nextCursor },
          },
          {
            jobId: `unsubscribe-expired-trials-scan-${nextCursor}`,
            removeOnComplete: true,
            removeOnFail: true,
          },
        )
      }
    },
  })
}
