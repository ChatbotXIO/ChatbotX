import {
  adsAttributionService,
  recountContactOrders,
  recountOrder,
} from "@chatbotx.io/business"
import {
  type AdsAttributionJobData,
  adsAttributionQueue,
  buildAdsAttributionContactOrdersJob,
  buildAdsAttributionRecountJob,
} from "@chatbotx.io/worker-config"

/**
 * Runs one ad attribution job. A recount handles one page and queues the next
 * one itself, so a long import is never one long transaction.
 */
export const processAdsAttributionJob = async (
  job: AdsAttributionJobData,
): Promise<void> => {
  switch (job.type) {
    case "message": {
      await adsAttributionService.processMessage(job.data)
      return
    }
    case "recount": {
      const cursor = await adsAttributionService.recount(job.data)
      if (cursor) {
        const next = buildAdsAttributionRecountJob({ ...job.data, cursor })
        await adsAttributionQueue.add(next.name, next.data)
      }
      return
    }
    case "order": {
      await recountOrder(job.data)
      return
    }
    case "contactOrders": {
      const cursor = await recountContactOrders(job.data)
      if (cursor) {
        const next = buildAdsAttributionContactOrdersJob({
          ...job.data,
          cursor,
        })
        await adsAttributionQueue.add(next.name, next.data)
      }
      return
    }
    default: {
      const unhandled: never = job
      throw new Error(
        `Unknown ads attribution job: ${JSON.stringify(unhandled)}`,
      )
    }
  }
}
