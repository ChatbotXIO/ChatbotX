import { describe, expect, test } from "vitest"
import {
  buildAdsAttributionMessageJob,
  buildAdsAttributionRecountJob,
} from "../src/queues/ads-attribution"

describe("ads attribution jobs", () => {
  test("a message job is keyed by its message, so a redelivered event is dropped", () => {
    const job = buildAdsAttributionMessageJob({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      messageId: "123",
      messageCreatedAt: "2026-12-01T00:00:00.000Z",
      conversationCandidate: true,
      phone: false,
    })

    expect(job.opts.jobId).toBe("msg-123")
  })

  test("a recount job has no id, so a later chunk or touch is never suppressed", () => {
    const job = buildAdsAttributionRecountJob({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-08T00:00:00.000Z",
    })

    expect(job).not.toHaveProperty("opts")
    expect(job.data.type).toBe("recount")
  })
})
