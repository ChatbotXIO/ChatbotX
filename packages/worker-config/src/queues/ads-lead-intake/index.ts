import { Queue } from "bullmq"
import {
  defaultJobOptions,
  fakeQueue,
  getQueueConnection,
  isNoRedisEnv,
} from "../../lib/connection"
import { queueNames } from "../../lib/types"

export const AdsLeadIntakeJobAction = {
  processReceipt: "processReceipt",
} as const

/**
 * A lead receipt that is stored and waits to be processed. The stored row is the durable copy
 * (the receipt scanner finds it without this job); the job only starts the work at once.
 */
export type AdsLeadIntakeJobData = {
  type: typeof AdsLeadIntakeJobAction.processReceipt
  data: {
    /** `FacebookLeadAdsLead.id` of the receipt. */
    receiptId: string
    workspaceId: string
  }
}

const HOUR_SECONDS = 60 * 60

/** One job per receipt: a redelivered webhook, a conversion and a recovery add the same job. */
export const adsLeadIntakeJobId = (receiptId: string): string =>
  `ads-lead-intake-${receiptId}`

export const adsLeadIntakeQueue = isNoRedisEnv()
  ? fakeQueue
  : new Queue<AdsLeadIntakeJobData>(queueNames.enum.adsLeadIntake, {
      connection: getQueueConnection(queueNames.enum.adsLeadIntake),
      defaultJobOptions: {
        ...defaultJobOptions,
        attempts: 3,
        backoff: { type: "exponential", delay: 5000 },
        removeOnComplete: { age: HOUR_SECONDS },
        removeOnFail: { age: 24 * HOUR_SECONDS },
      },
    })

/**
 * Hands a stored receipt to the intake queue. A retained completed or failed job with the same
 * id is removed first, or the add would be dropped as a duplicate and a receipt that came back
 * (a retry, a recovery) would wait for the scanner.
 */
export const enqueueAdsLeadIntake = async (
  data: AdsLeadIntakeJobData["data"],
): Promise<void> => {
  const jobId = adsLeadIntakeJobId(data.receiptId)
  const retained = await adsLeadIntakeQueue.getJob(jobId)
  if (retained && ["completed", "failed"].includes(await retained.getState())) {
    await retained.remove().catch(() => undefined)
  }
  await adsLeadIntakeQueue.add(
    AdsLeadIntakeJobAction.processReceipt,
    { type: AdsLeadIntakeJobAction.processReceipt, data },
    { jobId },
  )
}
