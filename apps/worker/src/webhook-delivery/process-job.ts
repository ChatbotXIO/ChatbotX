import {
  WebhookDeliveryJobAction,
  type WebhookDeliveryJobData,
} from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { drainBusyWebhook } from "./busy"
import { deliverWebhook } from "./deliver"
import { drainWebhookDeliveries, resumeWebhookDeliveries } from "./resume"

/** Dispatches one job of the `webhookDelivery` queue by type. */
export async function processWebhookDeliveryJob(
  job: Job<WebhookDeliveryJobData>,
): Promise<void> {
  const jobData = job.data
  switch (jobData.type) {
    case WebhookDeliveryJobAction.deliver: {
      await deliverWebhook(jobData.data)
      return
    }
    case WebhookDeliveryJobAction.resume: {
      await resumeWebhookDeliveries(jobData.data)
      return
    }
    case WebhookDeliveryJobAction.drain: {
      await drainWebhookDeliveries(jobData.data)
      return
    }
    case WebhookDeliveryJobAction.busyDrain: {
      await drainBusyWebhook(jobData.data)
      return
    }
    default: {
      const _exhaustive: never = jobData
      throw new Error(
        `Unknown webhook delivery job: ${JSON.stringify(_exhaustive)}`,
      )
    }
  }
}
