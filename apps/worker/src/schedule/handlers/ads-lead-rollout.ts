import {
  type LeadQueueConsumers,
  runAdsLeadRolloutController,
} from "@chatbotx.io/business/ads-lead/rollout"
import {
  adsLeadIntakeQueue,
  integrationQueue,
  scheduleQueue,
} from "@chatbotx.io/worker-config"

type QueueWithWorkers = {
  getWorkers: () => Promise<{ rawname?: string; name?: string }[]>
}

const consumerNames = async (queue: QueueWithWorkers): Promise<string[]> =>
  (await queue.getWorkers()).map(
    (worker) => worker.rawname ?? worker.name ?? "",
  )

/** One run of the rollout controller: reads who consumes the queues the new engine needs, then lets it decide. */
export const runAdsLeadRolloutControllerJob = () =>
  runAdsLeadRolloutController({
    discoverConsumers: async (): Promise<LeadQueueConsumers> => ({
      integration: await consumerNames(integrationQueue as QueueWithWorkers),
      schedule: await consumerNames(scheduleQueue as QueueWithWorkers),
      intake: await consumerNames(adsLeadIntakeQueue as QueueWithWorkers),
    }),
  })
