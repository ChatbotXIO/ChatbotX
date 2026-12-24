import type { WebhookDeliveryJobData } from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deliverWebhook: vi.fn(),
  resumeWebhookDeliveries: vi.fn(),
  drainWebhookDeliveries: vi.fn(),
  drainBusyWebhook: vi.fn(),
}))

vi.mock("../src/webhook-delivery/deliver", () => ({
  deliverWebhook: mocks.deliverWebhook,
}))
vi.mock("../src/webhook-delivery/resume", () => ({
  resumeWebhookDeliveries: mocks.resumeWebhookDeliveries,
  drainWebhookDeliveries: mocks.drainWebhookDeliveries,
}))
vi.mock("../src/webhook-delivery/busy", () => ({
  drainBusyWebhook: mocks.drainBusyWebhook,
}))

const { processWebhookDeliveryJob } = await import(
  "../src/webhook-delivery/process-job"
)

describe("processWebhookDeliveryJob", () => {
  test.each([
    ["deliver", mocks.deliverWebhook],
    ["resume", mocks.resumeWebhookDeliveries],
    ["drain", mocks.drainWebhookDeliveries],
    ["busyDrain", mocks.drainBusyWebhook],
  ])("routes a %s job to its handler", async (type, handler) => {
    const data = { webhookId: "w1" }

    await processWebhookDeliveryJob({
      data: { type, data },
    } as unknown as Job<WebhookDeliveryJobData>)

    expect(handler).toHaveBeenCalledWith(data)
  })
})
